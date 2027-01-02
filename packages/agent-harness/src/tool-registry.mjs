import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { calculateTypeScale, routeScenes, runProjectQA, validateProject } from '../../core/src/index.mjs';
import { analyzeReferenceVideo } from '../../creative-pipeline/src/reference-analyzer.mjs';
import { buildDesignComponent } from '../../hyperframes-adapter/src/components.mjs';
import { listEffectCatalog, renderEffectCraftScene } from '../../effectcraft-adapter/src/index.mjs';
import { generateGradientImage, generateMusicBed, generateSfx, generateVideoClip, searchCustomWeb, searchStockImages, searchStockVideos } from '../../asset-providers/src/index.mjs';
import { buildDeliveryPackage, compareDeliveryPackages, discoverEngineProjects } from '../../delivery-manager/src/index.mjs';
import { audioInputsFromProject } from '../../delivery-manager/src/audio-inputs.mjs';
import { createEditorialAssembly } from '../../editorial-assembly/src/index.mjs';
import { exportEditorialInterchange } from '../../editorial-interchange/src/index.mjs';
import { renderHyperFramesProject } from '../../render-manager/src/index.mjs';
import { renderMixedProject } from '../../render-manager/src/mixed-render.mjs';
import { runRepairLoop } from '../../repair-executor/src/index.mjs';
import { listFishAudioVoices } from '../../speech-adapter/src/fish-audio.mjs';
import {
  applyLayeredPronunciation,
  checkVoiceContinuity,
  createDefaultVoiceSystem,
  detectSegmentLanguage,
  runAudioQaChecks,
  upsertCharacterVoiceProfile
} from '../../speech-adapter/src/voice-system.mjs';
import { generateProjectNarration } from '../../speech-adapter/src/narration.mjs';
import { splitAudioCue, trimAudioCue } from '../../ffmpeg/src/audio-chain.mjs';
import { probeComputeHardware } from '../../orchestrator/src/scheduler.mjs';
import { listModels } from '../../orchestrator/src/model-catalog.mjs';
import { callMcpServerTool, getCachedMcpToolInfo, listMcpServers, probeMcpServer } from '../../orchestrator/src/mcp-hub.mjs';
import { generateProductionFromIdea } from '../../orchestrator/src/generate-production.mjs';
import { selectSpecialistRoles } from '../../orchestrator/src/agent-supervisor.mjs';
import { getProviderSummary, resolveProviderSlotRuntime } from '../../orchestrator/src/provider-config.mjs';
import { runProductionPipeline } from '../../orchestrator/src/produce.mjs';
import { createSecretStore } from '../../orchestrator/src/secret-store.mjs';
import { classifyMcpToolRisk } from './permissions.mjs';
import { buildUnifiedToolCatalog, filterCatalogForAgent } from './tool-catalog.mjs';
import { getSkill, listSkills } from './skills-manager.mjs';

// First-party Motion Studio tool registry for the built-in agent harness.
// Every tool declares an explicit risk level ('read', 'write', 'render',
// 'external-paid', 'mcp-write') enforced at runtime by permissions.mjs.
// Zero shell execution; all project paths stay strictly contained inside
// projectsRoot.

const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

function safeProject(projectsRoot, projectId) {
  if (typeof projectId !== 'string' || !PROJECT_ID_PATTERN.test(projectId)) {
    throw new Error('projectId must match /^[a-zA-Z0-9_-]{1,80}$/.');
  }
  const root = path.resolve(projectsRoot, projectId);
  const rel = path.relative(path.resolve(projectsRoot), root);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Project path escaped the projects directory.');
  }
  return { root, projectFile: path.join(root, 'project.json'), renders: path.join(root, 'renders'), deliverables: path.join(root, 'deliverables') };
}

async function readContainedProject(projectsRoot, projectId) {
  const info = safeProject(projectsRoot, projectId);
  const realRoot = await realpath(projectsRoot);
  const realFile = await realpath(info.projectFile);
  const rel = path.relative(realRoot, realFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Resolved project escaped projects directory.');
  return { ...info, project: JSON.parse(await readFile(realFile, 'utf8')) };
}

// Writes via a sibling temp file + rename so an interrupted save can never truncate project.json.
async function writeFileAtomic(target, content, options = {}) {
  const tmp = target + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(tmp, content, { encoding: 'utf8', flag: 'wx', ...options });
    await rename(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

export function createMotionStudioTools({
  projectsRoot = path.resolve(process.cwd(), 'projects'),
  skillsRoot = path.resolve(projectsRoot, '..', 'skills'),
  repoRoot = path.resolve(projectsRoot, '..'),
  configDir,
  modelsDir,
  env = process.env,
  secretStore = null,
  approvalPublicKey = null,
  consumedApprovals = null,
  doctorRunner = null,
  externalTools = []
} = {}) {
  const store = secretStore || createSecretStore(configDir ? { vaultDir: configDir, env } : { env });
  const providerOpts = { ...(configDir ? { configDir } : {}), env, secretStore: store };
  const modelOpts = { ...(configDir ? { configDir } : {}), ...(modelsDir ? { modelsDir } : {}) };

  const tools = [
    {
      name: 'list_projects',
      risk: 'read',
      description: 'List local Motion Studio projects under projects/ with id, name, scene count, and duration.',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const entries = await readdir(projectsRoot, { withFileTypes: true }).catch(() => []);
        const out = [];
        for (const entry of entries) {
          if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) continue;
          try {
            const proj = JSON.parse(await readFile(path.join(projectsRoot, entry.name, 'project.json'), 'utf8'));
            out.push({ id: entry.name, name: proj?.project?.name || entry.name, scenes: Array.isArray(proj?.scenes) ? proj.scenes.length : 0, totalDurationFrames: proj?.project?.totalDurationFrames ?? null });
          } catch {}
        }
        return { projects: out };
      }
    },
    {
      name: 'list_project_artifacts',
      risk: 'read',
      description: 'List renders, deliverables, FCPXML files, and receipts inside projects/<projectId>/.',
      parameters: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' } } },
      execute: async ({ projectId }) => {
        const info = safeProject(projectsRoot, projectId);
        const listDir = async (sub, depth = 0) => {
          const dir = path.join(info.root, sub);
          const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
          const files = [];
          for (const entry of entries) {
            const rel = path.posix.join(sub.split(path.sep).join('/'), entry.name);
            if (entry.isDirectory() && depth < 2) files.push(...(await listDir(rel, depth + 1)));
            else if (entry.isFile()) files.push(rel);
          }
          return files;
        };
        return { projectId, renders: await listDir('renders'), deliverables: await listDir('deliverables') };
      }
    },
    ...(doctorRunner ? [{
      name: 'run_doctor',
      risk: 'read',
      description: 'Inspect installed local engines (Node, FFmpeg, FFprobe, HyperFrames, EffectCraft, FilmCraft, Blender) and missing requirements.',
      parameters: { type: 'object', properties: {} },
      execute: async () => doctorRunner()
    }] : []),
    {
      name: 'read_project',
      risk: 'read',
      description: 'Read a stored Canonical Video IR project.json by projectId.',
      parameters: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' } } },
      execute: async ({ projectId }) => (await readContainedProject(projectsRoot, projectId)).project
    },
    {
      name: 'validate_project',
      risk: 'read',
      description: 'Validate a Canonical Video IR project (pass project object or projectId).',
      parameters: { type: 'object', properties: { projectId: { type: 'string' }, project: { type: 'object' } } },
      execute: async ({ projectId, project }) => validateProject(project || (await readContainedProject(projectsRoot, projectId)).project)
    },
    {
      name: 'route_scenes',
      risk: 'read',
      description: 'Compute engine routing plans (HyperFrames, EffectCraft, Blender, Three.js, FFmpeg) for a project.',
      parameters: { type: 'object', properties: { projectId: { type: 'string' }, project: { type: 'object' } } },
      execute: async ({ projectId, project }) => routeScenes(project || (await readContainedProject(projectsRoot, projectId)).project)
    },
    {
      name: 'run_project_qa',
      risk: 'read',
      description: 'Run deterministic IR-level QA checks and routing defect detection.',
      parameters: { type: 'object', properties: { projectId: { type: 'string' }, project: { type: 'object' } } },
      execute: async ({ projectId, project }) => {
        const target = project || (await readContainedProject(projectsRoot, projectId)).project;
        return runProjectQA(target, routeScenes(target));
      }
    },
    {
      name: 'calculate_type_scale',
      risk: 'read',
      description: 'Calculate a responsive typography scale for a canvas size.',
      parameters: { type: 'object', required: ['width', 'height'], properties: { width: { type: 'number' }, height: { type: 'number' } } },
      execute: async ({ width, height }) => calculateTypeScale({ width, height })
    },
    {
      name: 'list_providers',
      risk: 'read',
      description: 'Inspect configured provider slots (never returns secret values).',
      parameters: { type: 'object', properties: {} },
      execute: async () => getProviderSummary(providerOpts)
    },
    {
      name: 'list_models',
      risk: 'read',
      description: 'List optional downloadable music, SFX, and voice models and their install status.',
      parameters: { type: 'object', properties: {} },
      execute: async () => listModels(modelOpts)
    },
    {
      name: 'list_effectcraft_effects',
      risk: 'read',
      description: 'List EffectCraft built-in effects (live query via exec effect.list --json) with optional query/category filter.',
      parameters: { type: 'object', properties: { query: { type: 'string' }, category: { type: 'string' }, gpuOnly: { type: 'boolean' } } },
      execute: async ({ query, category, gpuOnly }) => {
        const fx = await listEffectCatalog({ query, category, gpuOnly });
        return { total: fx.length, effects: fx.slice(0, 50).map(e => ({ id: e.id, name: e.name, category: e.category, gpu: e.gpu })) };
      }
    },
    {
      name: 'analyze_reference_video',
      risk: 'read',
      description: 'Probe a local reference video for pacing, shot cuts, aspect ratio, and luma stats (untrusted metadata ignored).',
      parameters: { type: 'object', required: ['videoPath'], properties: { videoPath: { type: 'string' }, sourceRoot: { type: 'string' } } },
      execute: async ({ videoPath, sourceRoot }) => analyzeReferenceVideo(videoPath, { sourceRoot })
    },
    {
      name: 'build_design_component',
      risk: 'read',
      description: 'Build a parameterized composite IR component (title-card, lower-third, cta-banner, stat-callout, quote-card).',
      parameters: { type: 'object', required: ['component', 'props'], properties: { component: { type: 'string' }, props: { type: 'object' } } },
      execute: async ({ component, props }) => buildDesignComponent(component, props)
    },
    {
      name: 'compare_delivery_packages',
      risk: 'read',
      description: 'Verify integrity and compare deterministic artifacts across two delivery packages.',
      parameters: { type: 'object', required: ['packageDirA', 'packageDirB'], properties: { packageDirA: { type: 'string' }, packageDirB: { type: 'string' } } },
      execute: async ({ packageDirA, packageDirB }) => compareDeliveryPackages(packageDirA, packageDirB)
    },
    {
      name: 'save_project',
      risk: 'write',
      description: 'Validate and atomically save a Canonical Video IR project.json inside projects/<projectId>/ (bumps project.revision; optional expectedRevision enables compare-and-swap).',
      parameters: {
        type: 'object', required: ['projectId', 'project'],
        properties: { projectId: { type: 'string' }, project: { type: 'object' }, expectedRevision: { type: 'integer', minimum: 0 } }
      },
      execute: async ({ projectId, project, expectedRevision = null } = {}) => {
        if (!project || typeof project !== 'object' || Array.isArray(project)) {
          return { saved: false, projectId, error: 'A Canonical Video IR project object is required.' };
        }
        if (expectedRevision !== null && (!Number.isInteger(expectedRevision) || expectedRevision < 0)) {
          return { saved: false, projectId, error: 'expectedRevision must be a non-negative integer.' };
        }
        const info = safeProject(projectsRoot, projectId);
        let existingRevision = null;
        try {
          const parsed = JSON.parse(await readFile(info.projectFile, 'utf8'));
          if (Number.isInteger(parsed?.project?.revision)) existingRevision = parsed.project.revision;
        } catch {
          // Missing (new project) or corrupt on-disk project: only explicitly persisted revisions count.
        }
        if (expectedRevision !== null && (existingRevision ?? 0) !== expectedRevision) {
          return {
            saved: false, projectId, conflict: true,
            error: 'Revision conflict: project.json changed on disk since it was read.',
            currentRevision: existingRevision, expectedRevision
          };
        }
        const next = structuredClone(project);
        next.project = next.project && typeof next.project === 'object' && !Array.isArray(next.project) ? next.project : {};
        if (next.project.id !== undefined && next.project.id !== projectId) {
          return { saved: false, projectId, error: 'project.project.id must match projectId "' + projectId + '".' };
        }
        const incomingRevision = Number.isInteger(next.project.revision) ? next.project.revision : null;
        const nextRevision = existingRevision !== null
          ? Math.max(existingRevision, incomingRevision ?? 0) + 1
          : Math.max(1, incomingRevision ?? 1);
        next.project.revision = nextRevision;
        const validation = validateProject(next);
        if (!validation.valid) return { saved: false, validation, currentRevision: existingRevision };
        await mkdir(info.root, { recursive: true });
        await writeFileAtomic(info.projectFile, JSON.stringify(next, null, 2) + '\n');
        return { saved: true, projectId, projectFile: info.projectFile, revision: nextRevision, validation };
      }
    },
    {
      name: 'generate_sfx',
      risk: 'write',
      description: 'Synthesize a local deterministic SFX WAV asset (whoosh, shimmer, pop, riser, impact, thud).',
      parameters: { type: 'object', required: ['projectId', 'kind', 'outputName'], properties: { projectId: { type: 'string' }, kind: { type: 'string' }, outputName: { type: 'string' }, durationSeconds: { type: 'number' } } },
      execute: async ({ projectId, kind, outputName, durationSeconds }) => {
        const info = safeProject(projectsRoot, projectId);
        return generateSfx({ kind, durationSeconds, projectRoot: info.root, outputPath: path.join(info.root, 'assets', path.basename(outputName)) });
      }
    },
    {
      name: 'generate_music_bed',
      risk: 'write',
      description: 'Synthesize a local deterministic music bed WAV asset.',
      parameters: { type: 'object', required: ['projectId', 'outputName', 'durationSeconds'], properties: { projectId: { type: 'string' }, outputName: { type: 'string' }, durationSeconds: { type: 'number' }, key: { type: 'string' }, bpm: { type: 'number' }, mood: { type: 'string' } } },
      execute: async ({ projectId, outputName, durationSeconds, key, bpm, mood }) => {
        const info = safeProject(projectsRoot, projectId);
        return generateMusicBed({ durationSeconds, key, bpm, mood, projectRoot: info.root, outputPath: path.join(info.root, 'assets', path.basename(outputName)) });
      }
    },
    {
      name: 'generate_gradient_image',
      risk: 'write',
      description: 'Generate a local deterministic gradient PNG image.',
      parameters: { type: 'object', required: ['projectId', 'outputName', 'width', 'height'], properties: { projectId: { type: 'string' }, outputName: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' }, palette: { type: 'array' } } },
      execute: async ({ projectId, outputName, width = 1920, height = 1080, palette }) => {
        const info = safeProject(projectsRoot, projectId);
        return generateGradientImage({ width, height, palette, projectRoot: info.root, outputPath: path.join(info.root, 'assets', path.basename(outputName)) });
      }
    },
    {
      name: 'generate_video_clip',
      risk: 'write',
      description: 'Generate a local deterministic animated-gradient MP4/WebM video clip (FFprobe-verified).',
      parameters: { type: 'object', required: ['projectId', 'outputName'], properties: { projectId: { type: 'string' }, outputName: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' }, durationFrames: { type: 'number' } } },
      execute: async ({ projectId, outputName, width, height, durationFrames }) => {
        const info = safeProject(projectsRoot, projectId);
        return generateVideoClip({ projectRoot: info.root, outputPath: path.join(info.root, 'assets', path.basename(outputName)), width, height, durationFrames });
      }
    },
    {
      name: 'voice_search',
      risk: 'read',
      description: 'Search the unified provider-independent Voice Library across Fish Audio, Gemini TTS, Kokoro-82M, Qwen3-TTS, and OS local voices.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          language: { type: 'string' },
          gender: { type: 'string' },
          style: { type: 'string' },
          providerId: { type: 'string' },
          onlyOffline: { type: 'boolean' },
          self: { type: 'boolean' },
          pageSize: { type: 'number' }
        }
      },
      execute: async (args = {}) => {
        const { registry } = createDefaultVoiceSystem({ env, hardwareProbe: probeComputeHardware });
        return registry.search({ ...args, ctx: { env, secretStore: store } });
      }
    },
    {
      name: 'voice_assign',
      risk: 'write',
      description: 'Create or update a persistent character voice profile in Canonical Video IR (audio.voiceProfiles). Locked identity changes require explicit digest-bound approval.',
      parameters: {
        type: 'object',
        required: ['projectId', 'profile'],
        properties: {
          projectId: { type: 'string' },
          profile: { type: 'object' },
          approval: { type: 'object' }
        }
      },
      execute: async ({ projectId, profile, approval = null }) => {
        const { projectFile, project } = await readContainedProject(projectsRoot, projectId);
        const updated = upsertCharacterVoiceProfile(project, profile, { approval });
        await writeFileAtomic(projectFile, JSON.stringify(updated.project, null, 2) + '\n');
        return { ok: true, profile: updated.profile, projectFile };
      }
    },
    {
      name: 'pronunciation_manage',
      risk: 'write',
      description: 'Inspect, update, or preview layered project/character pronunciation dictionaries without mutating original script text.',
      parameters: {
        type: 'object',
        required: ['projectId', 'action'],
        properties: {
          projectId: { type: 'string' },
          action: { type: 'string', enum: ['list', 'upsert', 'preview'] },
          entry: { type: 'object' },
          text: { type: 'string' },
          characterId: { type: 'string' },
          supportsIpa: { type: 'boolean' }
        }
      },
      execute: async ({ projectId, action, entry, text, characterId, supportsIpa = false }) => {
        const { projectFile, project } = await readContainedProject(projectsRoot, projectId);
        const projDict = Array.isArray(project.audio?.pronunciationDictionary) ? project.audio.pronunciationDictionary : [];
        const profile = characterId ? (project.audio?.voiceProfiles || []).find(p => p.characterId === characterId) : null;
        const charDict = Array.isArray(profile?.pronunciationOverrides) ? profile.pronunciationOverrides : [];
        if (action === 'list') return { projectDictionary: projDict, characterOverrides: charDict };
        if (action === 'preview') {
          return {
            language: detectSegmentLanguage(text || ''),
            ...applyLayeredPronunciation(text || '', { projectEntries: projDict, characterEntries: charDict, supportsIpa })
          };
        }
        if (!entry?.term) throw new Error('entry.term is required for upsert.');
        const nextDict = [...projDict.filter(e => String(e.term).toLowerCase() !== String(entry.term).toLowerCase()), entry];
        const nextProj = { ...project, audio: { ...(project.audio || {}), pronunciationDictionary: nextDict } };
        await writeFileAtomic(projectFile, JSON.stringify(nextProj, null, 2) + '\n');
        return { ok: true, count: nextDict.length, projectDictionary: nextDict };
      }
    },
    {
      name: 'audio_route_select',
      risk: 'read',
      description: 'Evaluate eligible speech providers by language, emotion, offline mode, paid policy, health, and circuit-breaker state.',
      parameters: {
        type: 'object',
        properties: {
          preferredProviderId: { type: 'string' },
          lockedProviderId: { type: 'string' },
          language: { type: 'string' },
          requireEmotion: { type: 'boolean' },
          offlineOnly: { type: 'boolean' },
          allowPaidCloud: { type: 'boolean' }
        }
      },
      execute: async (args = {}) => {
        const { router } = createDefaultVoiceSystem({ env, hardwareProbe: probeComputeHardware });
        const { eligible, rejected } = await router.selectCandidates({ ...args, ctx: { env, secretStore: store } });
        return {
          eligible: eligible.map(c => ({ providerId: c.adapter.id, kind: c.adapter.kind, score: c.score, model: c.health?.model || null })),
          rejected
        };
      }
    },
    {
      name: 'local_tts_status',
      risk: 'read',
      description: 'Probe local CPU/RAM/GPU VRAM hardware and check opt-in Kokoro-82M availability.',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const hardware = await probeComputeHardware();
        const { registry } = createDefaultVoiceSystem({ env, hardwareProbe: async () => hardware });
        const kokoro = await registry.get('kokoro-local').checkHealth();
        return { hardware, engines: { kokoro }, autoStartOnBoot: false };
      }
    },
    {
      name: 'local_model_control',
      risk: 'write',
      resolveRisk: args => args?.action === 'status' ? 'read' : 'write',
      description: 'Check, start (load on demand), or stop (unload / abort) local models such as kokoro-local or Ollama so they run ONLY when needed and shut down right after work.',
      parameters: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['status', 'start', 'stop'] },
          target: { type: 'string', enum: ['all', 'kokoro-local', 'ollama', 'lm-studio'] },
          model: { type: 'string' },
          reason: { type: 'string' }
        }
      },
      execute: async ({ action, target = 'all', model = null, reason } = {}) => {
        const { createLocalModelLifecycle } = await import('../../orchestrator/src/local-model-lifecycle.mjs');
        const lifecycle = deps.localModelLifecycle || createLocalModelLifecycle();
        if (action === 'status') return lifecycle.status({ target });
        if (action === 'start') return lifecycle.start({ target: target === 'all' ? 'kokoro-local' : target, model });
        if (action === 'stop') return lifecycle.stop({ target, model, reason });
        throw new Error(`Unsupported local_model_control action: ${action}`);
      }
    },
    {
      name: 'audio_timeline_edit',
      risk: 'write',
      description: 'Non-destructively trim, split, or update volume/fades/ducking on an audio cue in Canonical Video IR.',
      parameters: {
        type: 'object',
        required: ['projectId', 'cueIndex', 'operation'],
        properties: {
          projectId: { type: 'string' },
          cueIndex: { type: 'number' },
          operation: { type: 'string', enum: ['trim', 'split', 'update'] },
          splitFrame: { type: 'number' },
          trimStartFrames: { type: 'number' },
          trimEndFrames: { type: 'number' },
          patch: { type: 'object' }
        }
      },
      execute: async ({ projectId, cueIndex, operation, splitFrame, trimStartFrames, trimEndFrames, patch = {} }) => {
        const { projectFile, project } = await readContainedProject(projectsRoot, projectId);
        const tracks = Array.isArray(project.audio?.tracks) ? [...project.audio.tracks] : [];
        const idx = Math.floor(Number(cueIndex));
        if (!tracks[idx]) throw new Error(`audio.tracks[${idx}] does not exist.`);
        if (operation === 'split') {
          const [a, b] = splitAudioCue(tracks[idx], Math.round(Number(splitFrame)));
          tracks.splice(idx, 1, a, b);
        } else if (operation === 'trim') {
          tracks[idx] = trimAudioCue(tracks[idx], { trimStartFrames, trimEndFrames });
        } else {
          tracks[idx] = { ...tracks[idx], ...patch };
        }
        const nextProj = { ...project, audio: { ...(project.audio || {}), tracks } };
        const val = validateProject(nextProj);
        if (!val.valid) return { ok: false, issues: val.issues };
        await writeFileAtomic(projectFile, JSON.stringify(nextProj, null, 2) + '\n');
        return { ok: true, trackCount: tracks.length, updatedCue: tracks[idx] };
      }
    },
    {
      name: 'audio_qa_check',
      risk: 'read',
      description: 'Check loudness (LUFS), true peak, clipping, silence gaps, WPM pace, truncation, and character voice continuity.',
      parameters: {
        type: 'object',
        required: ['projectId'],
        properties: {
          projectId: { type: 'string' },
          audioRelPath: { type: 'string' },
          transcript: { type: 'string' }
        }
      },
      execute: async ({ projectId, audioRelPath, transcript = '' }) => {
        const { root, project } = await readContainedProject(projectsRoot, projectId);
        if (!audioRelPath) return { ok: checkVoiceContinuity(project).ok, continuity: checkVoiceContinuity(project) };
        const abs = path.resolve(root, audioRelPath);
        const rel = path.relative(root, abs);
        if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('audioRelPath escapes project workspace.');
        return runAudioQaChecks({ audioPath: abs, transcript, project });
      }
    },
    {
      name: 'list_voices',
      risk: 'read',
      description: 'Search and list Fish Audio voice library models (GET /model) so you can choose a natural reference_id (voiceId) for narration or custom cloned voices (self: true).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          language: { type: 'string' },
          self: { type: 'boolean' },
          sortBy: { type: 'string', enum: ['score', 'task_count', 'created_at'] },
          pageSize: { type: 'number' },
          pageNumber: { type: 'number' }
        }
      },
      execute: async ({ query, language, self, sortBy, pageSize, pageNumber } = {}) => {
        const audioCfg = await resolveProviderSlotRuntime('audio', providerOpts);
        if (audioCfg.provider === 'local') {
          return { provider: 'local', voices: [], note: 'Local offline TTS uses the OS default voice; switch audio slot to fish-audio to search library voices.' };
        }
        return listFishAudioVoices({
          query,
          language,
          self,
          sortBy,
          pageSize,
          pageNumber,
          authMode: audioCfg.authMode,
          baseUrl: audioCfg.baseUrl || undefined,
          env,
          secretStore: store
        });
      }
    },
    {
      name: 'generate_narration',
      risk: 'write',
      description: 'Generate narration audio, cues, and captions using the configured audio slot (defaults to Fish Audio S3 Pro Free direct or local offline TTS). Supports voiceId (from list_voices), model (s3-pro-free, s3-pro, drama-3, s2.1-pro), speed, volume (dB), emotion tag (e.g. "excited", "warm", "whisper"), temperature, topP, locale, and pronunciation.',
      parameters: {
        type: 'object',
        required: ['projectId'],
        properties: {
          projectId: { type: 'string' },
          provider: { type: 'string' },
          model: { type: 'string' },
          voiceId: { type: 'string' },
          speed: { type: 'number' },
          volume: { type: 'number' },
          emotion: { type: 'string' },
          temperature: { type: 'number' },
          topP: { type: 'number' },
          locale: { type: 'string' },
          pronunciation: { type: 'array', items: { type: 'string' } }
        }
      },
      execute: async ({ projectId, provider, model, voiceId, speed, volume, emotion, temperature, topP, locale, pronunciation }) => {
        const { root, projectFile, project } = await readContainedProject(projectsRoot, projectId);
        const audioCfg = await resolveProviderSlotRuntime('audio', providerOpts);
        const useProvider = provider || (audioCfg.provider === 'local' ? 'local' : 'fish-audio');
        const generated = await generateProjectNarration(project, {
          projectRoot: root,
          speechProvider: useProvider,
          transport: audioCfg.transport,
          baseUrl: audioCfg.baseUrl || undefined,
          mcpUrl: audioCfg.mcpUrl || undefined,
          mcpTool: audioCfg.mcpTool || undefined,
          authMode: audioCfg.authMode,
          model: model || audioCfg.model || undefined,
          voiceId: voiceId ?? (audioCfg.voiceId || undefined),
          speed,
          volume,
          emotion,
          temperature,
          topP,
          locale,
          pronunciation,
          env,
          secretStore: store
        });
        await writeFileAtomic(projectFile, JSON.stringify(generated.project, null, 2) + '\n');
        const { project: _ignored, ...summary } = generated;
        return { ...summary, projectFile };
      }
    },
    {
      name: 'render_hyperframes',
      risk: 'render',
      description: 'Render a stored project via HyperFrames + GSAP with FFprobe verification.',
      parameters: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' }, quality: { type: 'string' } } },
      execute: async ({ projectId, quality = 'draft' }) => {
        const { root, renders, project } = await readContainedProject(projectsRoot, projectId);
        return renderHyperFramesProject(project, { projectRoot: root, outputRoot: renders, quality, workers: 1 });
      }
    },
    {
      name: 'render_mixed',
      risk: 'render',
      description: 'Render a multi-engine project (HyperFrames, Blender, Three.js, EffectCraft) and assemble a verified master.',
      parameters: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' }, quality: { type: 'string' }, threads: { type: 'number' }, allowGaps: { type: 'boolean' } } },
      execute: async ({ projectId, quality = 'draft', threads = 2, allowGaps = false }) => {
        const { root, renders, projectFile, project } = await readContainedProject(projectsRoot, projectId);
        return renderMixedProject(project, { projectRoot: root, outputRoot: renders, quality, threads, allowGaps, audioInputs: await audioInputsFromProject(project, projectFile), throwOnQaFailure: false });
      }
    },
    {
      name: 'render_effectcraft_scene',
      risk: 'render',
      description: 'Build and render one scene via EffectCraft with FFprobe verification.',
      parameters: { type: 'object', required: ['projectId', 'sceneId'], properties: { projectId: { type: 'string' }, sceneId: { type: 'string' }, quality: { type: 'string' } } },
      execute: async ({ projectId, sceneId, quality = 'draft' }) => {
        const { root, renders, project } = await readContainedProject(projectsRoot, projectId);
        return renderEffectCraftScene(project, sceneId, { projectRoot: root, outputRoot: renders, quality });
      }
    },
    {
      name: 'run_repair_loop',
      risk: 'render',
      description: 'Run the bounded defect-to-patch-to-rerender repair loop on a stored project.',
      parameters: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' }, quality: { type: 'string' }, maxCycles: { type: 'number' }, dryRun: { type: 'boolean' } } },
      execute: async ({ projectId, quality = 'draft', maxCycles = 2, dryRun = false }) => {
        const info = safeProject(projectsRoot, projectId);
        return runRepairLoop({ projectFile: info.projectFile, projectRoot: info.root, quality, maxCyclesOverride: maxCycles, dryRun });
      }
    },
    {
      name: 'package_delivery',
      risk: 'render',
      description: 'Package and integrity-verify delivery artifacts for a rendered project.',
      parameters: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' }, quality: { type: 'string' }, exportStems: { type: 'boolean' } } },
      execute: async ({ projectId, quality = 'draft', exportStems }) => {
        const { root, renders, deliverables, projectFile, project } = await readContainedProject(projectsRoot, projectId);
        const sourceVideo = path.join(renders, (project.project.id || projectId) + '-' + quality + '.mp4');
        let renderManifest = null;
        try { renderManifest = JSON.parse(await readFile(sourceVideo + '.render.json', 'utf8')); } catch {}
        return buildDeliveryPackage({
          project, projectFile, sourceVideo, projectRoot: root, outputRoot: deliverables,
          renderManifest, editorialAssembly: createEditorialAssembly(project),
          operationHistory: project.qa?.repairHistory || [],
          audioInputs: await audioInputsFromProject(project, projectFile),
          exportStems, engineProjects: await discoverEngineProjects({ projectRoot: root })
        });
      }
    },
    {
      name: 'produce_project',
      risk: 'render',
      description: 'Run the one-shot end-to-end production pipeline from an existing projectId OR a blank-workspace natural-language idea (brief -> plan -> IR -> route -> render -> repair -> editorial -> delivery).',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string' },
          idea: { type: 'string' },
          durationSeconds: { type: 'number' },
          aspectRatio: { type: 'string' },
          quality: { type: 'string' },
          autoRepair: { type: 'boolean' },
          exportStems: { type: 'boolean' }
        }
      },
      execute: async ({ projectId, idea, durationSeconds, aspectRatio, quality = 'draft', autoRepair = true, exportStems = false }) => {
        if (projectId) {
          const { root, projectFile, project } = await readContainedProject(projectsRoot, projectId);
          return runProductionPipeline({
            project, projectFile, projectRoot: root, quality, autoRepair, exportStems,
            deps: {
              renderHyperFrames: renderHyperFramesProject,
              renderMixed: renderMixedProject,
              runRepair: ({ projectFile: pf, projectRoot: pr, quality: q }) => runRepairLoop({ projectFile: pf, projectRoot: pr, quality: q }),
              createEditorialAssembly,
              exportEditorialInterchange,
              buildDeliveryPackage,
              audioInputsFromProject,
              discoverEngineProjects
            }
          });
        }
        if (!idea || !String(idea).trim()) {
          throw new Error('Provide either projectId (existing project) or idea (blank-workspace natural-language production).');
        }
        const generated = await generateProductionFromIdea(idea, {
          projectsRoot,
          ...(durationSeconds ? { durationSeconds } : {}),
          ...(aspectRatio ? { aspectRatio } : {})
        });
        return runProductionPipeline({
          project: generated.project,
          projectFile: generated.projectFile,
          projectRoot: generated.projectRoot,
          quality, autoRepair, exportStems,
          deps: {
            generateProduction: async (rawIdea, opts) => generateProductionFromIdea(rawIdea, { projectsRoot, ...opts }),
            renderHyperFrames: renderHyperFramesProject,
            renderMixed: renderMixedProject,
            runRepair: ({ projectFile: pf, projectRoot: pr, quality: q }) => runRepairLoop({ projectFile: pf, projectRoot: pr, quality: q }),
            createEditorialAssembly,
            exportEditorialInterchange,
            buildDeliveryPackage,
            audioInputsFromProject,
            discoverEngineProjects
          }
        });
      }
    },
    {
      name: 'plan_production_from_idea',
      risk: 'write',
      description: 'Create a validated brief, creative workflow, planning artifacts, Canonical Video IR project.json, execution graph, and specialist role selection from a raw idea in a blank workspace.',
      parameters: {
        type: 'object',
        required: ['idea'],
        properties: {
          idea: { type: 'string' },
          projectId: { type: 'string' },
          durationSeconds: { type: 'number' },
          aspectRatio: { type: 'string' },
          language: { type: 'string' }
        }
      },
      execute: async ({ idea, projectId, durationSeconds, aspectRatio, language }) => {
        const result = await generateProductionFromIdea(idea, { projectsRoot, projectId, durationSeconds, aspectRatio, language });
        return {
          ...result,
          recommendedSpecialists: selectSpecialistRoles(idea)
        };
      }
    },
    {
      name: 'search_stock_images',
      risk: 'external-paid',
      description: 'Search stock images via the configured image-search slot (opt-in).',
      parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string' }, perPage: { type: 'number' } } },
      execute: async ({ query, perPage = 5 }) => {
        const cfg = await resolveProviderSlotRuntime('image-search', providerOpts);
        if (!cfg.enabled) throw new Error('image-search is disabled. Enable it in Settings -> Providers & Keys.');
        return searchStockImages(query, { provider: cfg.provider, baseUrl: cfg.baseUrl || undefined, authMode: cfg.authMode, apiKey: cfg.apiKey, authToken: cfg.authToken, perPage, env });
      }
    },
    {
      name: 'search_stock_videos',
      risk: 'external-paid',
      description: 'Search stock videos via the configured video-search slot (opt-in).',
      parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string' }, perPage: { type: 'number' } } },
      execute: async ({ query, perPage = 5 }) => {
        const cfg = await resolveProviderSlotRuntime('video-search', providerOpts);
        if (!cfg.enabled) throw new Error('video-search is disabled. Enable it in Settings -> Providers & Keys.');
        return searchStockVideos(query, { provider: cfg.provider === 'pexels' ? 'pexels' : cfg.provider, apiKey: cfg.apiKey, perPage, env: { ...env, MOTION_STUDIO_ENABLE_STOCK_SEARCH: 'true' } });
      }
    },
    {
      name: 'search_web',
      risk: 'external-paid',
      description: 'Search the web using the configured custom web-search slot (opt-in).',
      parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string' }, maxResults: { type: 'number' } } },
      execute: async ({ query, maxResults = 5 }) => {
        const cfg = await resolveProviderSlotRuntime('web-search', providerOpts);
        if (!cfg.enabled) throw new Error('web-search is disabled. Enable it in Settings -> Providers & Keys.');
        return searchCustomWeb(query, { baseUrl: cfg.baseUrl, authMode: cfg.authMode, apiKey: cfg.apiKey, authToken: cfg.authToken, maxResults, env });
      }
    },
    {
      name: 'list_skills',
      risk: 'read',
      description: 'List Motion Studio skills with descriptions.',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ skills: await listSkills({ skillsRoot }) })
    },
    {
      name: 'get_skill',
      risk: 'read',
      description: 'Read one Motion Studio skill SKILL.md.',
      parameters: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      execute: async ({ id }) => getSkill(id, { skillsRoot })
    },
    {
      name: 'list_mcp_servers',
      risk: 'read',
      description: 'List connected MCP servers (EffectCraft, FilmCraft, and custom external software servers).',
      parameters: { type: 'object', properties: {} },
      execute: async () => listMcpServers({ configDir, repoRoot, env, secretStore: store })
    },
    {
      name: 'list_mcp_tools',
      risk: 'read',
      description: 'Connect to one configured MCP server and list its live tools.',
      parameters: { type: 'object', required: ['serverId'], properties: { serverId: { type: 'string' } } },
      execute: async ({ serverId }) => probeMcpServer(serverId, { configDir, repoRoot, projectsRoot, env, secretStore: store })
    },
    {
      name: 'list_mcp_catalog',
      risk: 'read',
      description: 'Return the unified tool catalog across native Motion Studio tools and connected MCP servers with exact JSON schemas, risk classes, and server health.',
      parameters: { type: 'object', properties: { query: { type: 'string' }, forceRefresh: { type: 'boolean' } } },
      execute: async ({ query = '', forceRefresh = false } = {}) => {
        const { servers = [] } = await listMcpServers({ configDir, repoRoot, env, secretStore: store });
        const probedServers = {};
        for (const srv of servers) {
          if (!srv.enabled) continue;
          try { probedServers[srv.id] = await probeMcpServer(srv.id, { configDir, repoRoot, projectsRoot, env, secretStore: store, forceRefresh }); }
          catch (err) { probedServers[srv.id] = { error: err?.message || String(err) }; }
        }
        const catalog = buildUnifiedToolCatalog({ nativeTools: tools, mcpServers: servers, probedServers });
        return {
          catalogVersion: catalog.catalogVersion,
          serverHealth: catalog.serverHealth,
          entries: filterCatalogForAgent(catalog, { query })
        };
      }
    },
    {
      name: 'call_mcp_tool',
      risk: 'mcp-write',
      resolveRisk: args => {
        const cached = getCachedMcpToolInfo(args?.serverId, args?.toolName);
        return cached?.risk || classifyMcpToolRisk({
          serverId: args?.serverId,
          toolName: args?.toolName,
          annotations: cached?.annotations || {}
        });
      },
      description: 'Call a tool on any enabled MCP server (EffectCraft, FilmCraft, or external software). Risk is resolved per tool; mutations, destructive, publish, and paid actions stay strictly approval-gated.',
      parameters: { type: 'object', required: ['serverId', 'toolName'], properties: { serverId: { type: 'string' }, toolName: { type: 'string' }, arguments: { type: 'object' } } },
      execute: async ({ serverId, toolName, arguments: toolArgs = {} }, ctx = {}) => {
        const projectId = ctx?.session?.projectId || (typeof toolArgs?.projectId === 'string' ? toolArgs.projectId : null);
        const runId = ctx?.runId || ctx?.session?.id || (typeof toolArgs?.runId === 'string' ? toolArgs.runId : null);
        const signedApproval = typeof ctx?.signToolApproval === 'function'
          ? ctx.signToolApproval({ projectId, runId, app: serverId, toolName, args: toolArgs })
          : (ctx?.approval ?? null);
        return callMcpServerTool(serverId, toolName, toolArgs, {
          configDir, repoRoot, projectsRoot, env, secretStore: store,
          approval: signedApproval,
          projectId,
          runId,
          approvalPublicKey,
          consumedApprovals: consumedApprovals ?? undefined,
          forwardApproval: true
        });
      }
    }
  ];

  // Attach any external MCP-bridged tools under the same runtime permission boundary.
  for (const ext of externalTools) {
    if (!ext?.name || typeof ext.execute !== 'function') continue;
    tools.push({
      name: ext.name,
      risk: ext.risk || 'mcp-write',
      description: ext.description || ('External MCP tool: ' + ext.name),
      parameters: ext.parameters || { type: 'object', properties: {} },
      execute: ext.execute
    });
  }
  return tools;
}
