import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProject, routeScenes, runProjectQA, calculateTypeScale } from '../../../packages/core/src/index.mjs';
import { buildExecutionGraph, validateExecutionGraph } from '../../../packages/orchestrator/src/index.mjs';
import { evaluateHostReadiness, authorizeProductionStage } from '../../../packages/orchestrator/src/host-readiness.mjs';
import { createSecretStore } from '../../../packages/orchestrator/src/secret-store.mjs';
import { runProductionPipeline } from '../../../packages/orchestrator/src/produce.mjs';
import { callMcpServerTool, listMcpServers, probeMcpServer } from '../../../packages/orchestrator/src/mcp-hub.mjs';
import {
  buildMcpInstructions,
  buildMcpOverviewMarkdown,
  buildMcpToolsGuideMarkdown,
  filterExposedSkills,
  listSkillsSync,
  loadMcpExposureSync
} from '../../../packages/orchestrator/src/mcp-exposure.mjs';
import { MCP_PROMPT_TEMPLATES, listMcpResources, readMcpResource, renderMcpPrompt } from '../../../packages/orchestrator/src/mcp-governance.mjs';
import { resolveApprovalPublicKey, validateSignedToolApproval } from '../../../packages/craft-mcp-client/src/index.mjs';
import { createSkill, deleteSkill, getSkill, listSkills, updateSkill } from '../../../packages/agent-harness/src/skills-manager.mjs';
import { generateProjectNarration } from '../../../packages/speech-adapter/src/narration.mjs';
import { renderHyperFramesProject } from '../../../packages/render-manager/src/index.mjs';
import { renderMixedProject } from '../../../packages/render-manager/src/mixed-render.mjs';
import { buildDeliveryPackage, compareDeliveryPackages, discoverEngineProjects } from '../../../packages/delivery-manager/src/index.mjs';
import { audioInputsFromProject } from '../../../packages/delivery-manager/src/audio-inputs.mjs';
import { renderBlenderScene } from '../../../packages/blender-adapter/src/index.mjs';
import { renderThreeJsScene } from '../../../packages/threejs-adapter/src/index.mjs';
import { renderEffectCraftScene, listEffectCatalog } from '../../../packages/effectcraft-adapter/src/index.mjs';
import { runRepairLoop } from '../../../packages/repair-executor/src/index.mjs';
import { generateVideoClip, generateSfx, generateMusicBed, generateGradientImage } from '../../../packages/asset-providers/src/index.mjs';
import { analyzeReferenceVideo } from '../../../packages/creative-pipeline/src/reference-analyzer.mjs';
import { buildDesignComponent } from '../../../packages/hyperframes-adapter/src/components.mjs';
import { captureProductionLearning } from '../../../packages/learning/src/index.mjs';
import { listTemplates, getTemplate } from '../../../packages/template-registry/src/index.mjs';
import { scanAssetDirectory, verifyAssetRegistry, approveAssetRights, attachAssetRegistry, probeAsset } from '../../../packages/asset-registry/src/index.mjs';
import { generateMediaDerivatives } from '../../../packages/media-derivatives/src/index.mjs';
import { createEditorialAssembly, validateEditorialAssembly } from '../../../packages/editorial-assembly/src/index.mjs';
import { exportEditorialInterchange } from '../../../packages/editorial-interchange/src/index.mjs';
import { createProductionBrief, buildCreativeWorkflow, validateProductionBrief, validatePlanningArtifacts, compilePlanningArtifacts } from '../../../packages/production-planning/src/index.mjs';
import { registerRenderTools } from './register-render-tools.mjs';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const projectSchema = z.record(z.string(), z.unknown()).describe('Canonical Video IR v1.0.0 object: { schemaVersion: "1.0.0", project: { id, name, objective, frameRate: { numerator, denominator }, canvas: { width, height, pixelAspectRatio, safeAreaPercent }, totalDurationFrames, colorSpace, revision }, creative: { concept, audience, message }, assets: [], scenes: [{ id, name, startFrame, durationFrames, intent, layers: [{ id, kind, startFrame, durationFrames, transform: { x, y, width, height }, style: { backgroundColor, color, ... }, typography: { family, sizePx, weight }, content: { text } }] }], script?: [{ narration }], audio?: { tracks: [] }, captions?: [], delivery: { primaryTargetId, targets: [...] } }.');
const intakeSchema = z.record(z.string(), z.unknown()).describe('Production brief intake object: { idea: string (required), platform?, durationSeconds?, aspectRatio?, audience?, tone?, constraints? }.');
const componentPropsSchema = z.record(z.string(), z.unknown()).describe('Component props. title-card: { headline (required), subheadline?, eyebrow?, accentColor?, width?, height?, durationFrames? }. lower-third: { name/headline, role/subheadline }. cta-banner: { headline, cta/buttonLabel }. stat-callout: { value, label }. quote-card: { quote, author }.');
const registrySchema = z.record(z.string(), z.unknown()).describe('Asset registry JSON returned by video.scan_asset_directory: { schemaVersion, rootPath, assets: [{ id, kind, uri, sha256, byteSize, rightsStatus }] }.');
const assemblySchema = z.record(z.string(), z.unknown()).describe('Editorial assembly manifest returned by video.plan_editorial_assembly.');
const approvalSchema = z.record(z.string(), z.unknown()).describe('Digest-bound Ed25519 human approval issued by Motion Studio UI.');
const engineList = z.array(z.enum(['hyperframes', 'effectcraft', 'blender', 'threejs', 'ffmpeg'])).optional().describe('Optional allowlist of available rendering engines.');

function rationalFrameRate(fps) {
  for (const [decimal, numerator, denominator] of [[23.976, 24000, 1001], [29.97, 30000, 1001], [59.94, 60000, 1001]]) if (Math.abs(fps - decimal) < 0.001) return { numerator, denominator };
  if ([24, 25, 30, 50, 60].includes(fps)) return { numerator: fps, denominator: 1 };
  throw new Error('fps must be one of 23.976, 24, 25, 29.97, 30, 50, 59.94 or 60 so it can be represented as an approved rational rate.');
}

async function writeFileAtomic(target, content) {
  const tmp = target + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try { await writeFile(tmp, content, { encoding: 'utf8', flag: 'wx' }); await rename(tmp, target); }
  catch (err) { await rm(tmp, { force: true }).catch(() => {}); throw err; }
}

/**
 * Create a Motion Studio McpServer instance with all 56 video.* tools and
 * 7 async render.* tools registered (63 total).
 * Shared by both stdio (`servers/mcp-server/src/index.mjs`) and stateless Streamable HTTP (`/mcp`).
 */
export function createMotionStudioMcpServer(options = {}) {
  const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
  const projectsRoot = path.resolve(options.projectsRoot || process.env.MOTION_STUDIO_PROJECTS_DIR || path.join(repoRoot, 'projects'));
  const skillsRoot = path.resolve(options.skillsRoot || process.env.MOTION_STUDIO_SKILLS_DIR || path.join(repoRoot, 'skills'));
  const configDir = options.configDir || process.env.MOTION_STUDIO_CONFIG_DIR || undefined;
  const approvalPublicKey = resolveApprovalPublicKey(options.approvalPublicKey ?? null);
  const consumedApprovals = options.consumedApprovals ?? new Set();
  const exposure = options.mcpExposure || loadMcpExposureSync({ configDir });
  const getCurrentExposure = () => options.mcpExposure || loadMcpExposureSync({ configDir });
  const engineDisabledResponse = engine => ({
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, code: 'ENGINE_DISABLED_BY_USER', engine, error: `Engine "${engine}" is disabled for external MCP agents in Settings → Skills & MCP.` }, null, 2) }]
  });
  const installedSkills = listSkillsSync(skillsRoot);
  const exposedSkills = filterExposedSkills(installedSkills, exposure);
  const instructions = buildMcpInstructions({ settings: exposure, skills: installedSkills });
  const server = new McpServer(
    { name: 'motion-studio', version: '1.0.0-alpha.1' },
    instructions ? { instructions } : undefined
  );

  function projectPaths(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('projectId must contain only letters, numbers, underscores or hyphens.');
    const root = path.resolve(projectsRoot, id);
    const relative = path.relative(projectsRoot, root);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Project path escaped the projects directory.');
    return { root, source: path.join(root, 'project.json'), engine: path.join(root, 'engines', 'hyperframes'), renders: path.join(root, 'renders'), delivery: path.join(root, 'deliverables') };
  }

  function runDoctorJson() {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(repoRoot, 'scripts/doctor.mjs')], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = '', err = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('doctor timed out')); }, 30_000);
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { err += c; });
      child.on('error', e => { clearTimeout(timer); reject(e); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0 && !out.trim()) return reject(new Error(err.trim() || ('doctor exited ' + code)));
        try { resolve(JSON.parse(out)); } catch (e) { reject(e); }
      });
    });
  }

  server.tool('video.create_project_template', 'Return a starter Canonical Video IR project. Fill the creative brief and assets before production.', {
    name: z.string().min(1).max(160), width: z.number().int().min(240).max(7680).default(1920), height: z.number().int().min(240).max(7680).default(1080), fps: z.number().positive().max(60).default(30), durationSeconds: z.number().int().min(1).max(180).default(30)
  }, async ({ name, width, height, fps, durationSeconds }) => {
    const frameRate = rationalFrameRate(fps);
    const frames = Math.round(durationSeconds * frameRate.numerator / frameRate.denominator);
    const project = { schemaVersion: '1.0.0', project: { id: 'project-' + randomUUID(), name, objective: 'Define the audience outcome.', frameRate, canvas: { width, height, pixelAspectRatio: 1, safeAreaPercent: 5 }, totalDurationFrames: frames, colorSpace: 'Rec.709', revision: 1 }, creative: { concept: 'Replace with the central concept.', audience: 'Define the audience.', message: 'Define the key message.' }, assets: [], scenes: [{ id: 'scene-001', name: 'Opening', durationFrames: frames, intent: 'Introduce the message.', layers: [] }], delivery: { primaryTargetId: 'master', targets: [{ id: 'master', format: 'mp4', width, height, frameRate, videoCodec: 'libx264', audioCodec: 'aac', colorSpace: 'Rec.709', alpha: false }] } };
    return { content: [{ type: 'text', text: JSON.stringify(project, null, 2) }] };
  });
  server.tool('video.create_production_brief', 'Normalize and validate a natural-language video idea as a provider-neutral production brief. Pass intake.idea (non-empty string). Unknown requirements remain explicit.', {
    intake: intakeSchema
  }, async ({ intake }) => {
    const brief = createProductionBrief(intake);
    return { content: [{ type: 'text', text: JSON.stringify({ brief, workflow: buildCreativeWorkflow(brief) }, null, 2) }] };
  });
  server.tool('video.validate_production_brief', 'Validate a previously created production brief.', {
    brief: projectSchema
  }, async ({ brief }) => ({ content: [{ type: 'text', text: JSON.stringify(validateProductionBrief(brief), null, 2) }] }));
  server.tool('video.plan_creative_workflow', 'Return the provider-neutral creative stage dependency graph. It does not claim that AI agents have executed.', {
    brief: projectSchema
  }, async ({ brief }) => ({ content: [{ type: 'text', text: JSON.stringify(buildCreativeWorkflow(brief), null, 2) }] }));
  server.tool('video.validate_planning_artifacts', 'Validate research evidence, creative direction, script, storyboard and design-system artifacts before IR compilation.', {
    planning: projectSchema
  }, async ({ planning }) => ({ content: [{ type: 'text', text: JSON.stringify(validatePlanningArtifacts(planning), null, 2) }] }));
  server.tool('video.compile_planning_artifacts', 'Compile approved planning artifacts into Canonical Video IR and run the project validator. Does not render or approve a production.', {
    planning: projectSchema
  }, async ({ planning }) => {
    const result = compilePlanningArtifacts(planning);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  });
  server.tool('video.validate_project', 'Validate Canonical Video IR structure.', { project: projectSchema }, async ({ project }) => ({ content: [{ type: 'text', text: JSON.stringify(validateProject(project), null, 2) }] }));
  server.tool('video.route_scenes', 'Plan engine tasks for each scene layer. This plans work; it does not render.', { project: projectSchema, availableEngines: engineList }, async ({ project, availableEngines }) => {
    const eng = getCurrentExposure().enabledEngines || {};
    const allowedDefault = ['hyperframes', 'effectcraft', 'blender', 'threejs', 'ffmpeg'].filter(name => {
      if (name === 'hyperframes' && eng.motionStudio === false) return false;
      if (name === 'effectcraft' && eng.effectcraft === false) return false;
      if (name === 'blender' && eng.blender === false) return false;
      return true;
    });
    return { content: [{ type: 'text', text: JSON.stringify(routeScenes(project, { availableEngines: availableEngines || allowedDefault }), null, 2) }] };
  });
  server.tool('video.run_project_qa', 'Run deterministic IR-level QA and attach routing defects.', { project: projectSchema, availableEngines: engineList }, async ({ project, availableEngines }) => {
    const validation = validateProject(project), routing = routeScenes(project, { availableEngines }), qa = runProjectQA(project, routing);
    return { content: [{ type: 'text', text: JSON.stringify({ validation, routing, qa }, null, 2) }] };
  });
  server.tool('video.build_execution_graph', 'Build the scene-render, FilmCraft editorial assembly and FFmpeg delivery dependency graph.', { project: projectSchema, availableEngines: engineList }, async ({ project, availableEngines }) => {
    const routing = routeScenes(project, { availableEngines }), graph = buildExecutionGraph(routing);
    return { content: [{ type: 'text', text: JSON.stringify({ routing, graph, graphValidation: validateExecutionGraph(graph) }, null, 2) }] };
  });
  server.tool('video.evaluate_host_readiness', 'Fail-closed preflight: require verified host evidence for every routed engine plus FilmCraft and FFmpeg delivery.', {
    routePlan: projectSchema, hostChecks: z.record(z.string(), z.unknown())
  }, async ({ routePlan, hostChecks }) => ({ content: [{ type: 'text', text: JSON.stringify(evaluateHostReadiness(routePlan, hostChecks), null, 2) }] }));
  server.tool('video.authorize_production_stage', 'Validate a time-bounded, project/run/stage-scoped approval after host readiness has passed. This records governance intent; it is not a cryptographic identity system.', {
    projectId: z.string().min(1), runId: z.string().min(1),
    stage: z.enum(['effectcraft-comp', 'filmcraft-assembly', 'final-export']),
    hostReadiness: projectSchema, approval: z.record(z.string(), z.unknown()), now: z.number().optional()
  }, async ({ projectId, runId, stage, hostReadiness, approval, now }) => ({
    content: [{ type: 'text', text: JSON.stringify(authorizeProductionStage({ projectId, runId, stage, hostReadiness, approval, now }), null, 2) }]
  }));
  server.tool('video.scan_asset_directory', 'Scan a local media directory into a deterministic asset registry. Scanning is read-only; new assets require rights review.', {
    rootPath: z.string().min(1), recursive: z.boolean().optional(), includeHidden: z.boolean().optional(), maxFiles: z.number().int().positive().max(100000).optional()
  }, async ({ rootPath, recursive, includeHidden, maxFiles }) => ({
    content: [{ type: 'text', text: JSON.stringify(await scanAssetDirectory(rootPath, { recursive, includeHidden, maxFiles }), null, 2) }]
  }));
  server.tool('video.verify_asset_registry', 'Verify indexed asset files still exist and match their recorded SHA-256 checksums.', {
    registry: registrySchema, rootPath: z.string().optional()
  }, async ({ registry, rootPath }) => ({
    content: [{ type: 'text', text: JSON.stringify(await verifyAssetRegistry(registry, { rootPath }), null, 2) }]
  }));
  server.tool('video.attach_asset_registry', 'Attach an asset registry to a Canonical Video IR project as a new, non-mutating project object.', {
    project: projectSchema, registry: registrySchema
  }, async ({ project, registry }) => ({
    content: [{ type: 'text', text: JSON.stringify(attachAssetRegistry(project, registry), null, 2) }]
  }));
  server.tool('video.approve_asset_rights', 'Record a producer-provided rights review for one asset. This is audit metadata, not legal clearance.', {
    registry: registrySchema, assetId: z.string().min(1), actor: z.string().min(1), license: z.string().min(1), usageScope: z.string().min(1), attribution: z.string().nullable().optional(), expiresAt: z.string().nullable().optional(), note: z.string().optional()
  }, async ({ registry, assetId, actor, license, usageScope, attribution, expiresAt, note }) => ({
    content: [{ type: 'text', text: JSON.stringify(approveAssetRights(registry, { assetId, actor, license, usageScope, attribution, expiresAt, note }), null, 2) }]
  }));
  server.tool('video.probe_asset', 'Inspect local media streams and container metadata with FFprobe.', {
    filePath: z.string().min(1), timeoutMs: z.number().int().positive().max(120000).optional()
  }, async ({ filePath, timeoutMs }) => ({
    content: [{ type: 'text', text: JSON.stringify(await probeAsset(filePath, { timeoutMs }), null, 2) }]
  }));
  server.tool('video.plan_editorial_assembly', 'Build a deterministic frame-accurate sequence manifest from Canonical Video IR. This is planning only; it does not modify any editorial engine or source files.', {
    project: projectSchema,
    sequenceName: z.string().min(1).optional()
  }, async ({ project, sequenceName }) => ({
    content: [{ type: 'text', text: JSON.stringify(createEditorialAssembly(project, { sequenceName }), null, 2) }]
  }));
  server.tool('video.validate_editorial_assembly', 'Validate a previously generated editorial assembly manifest.', {
    assembly: assemblySchema
  }, async ({ assembly }) => ({
    content: [{ type: 'text', text: JSON.stringify(validateEditorialAssembly(assembly), null, 2) }]
  }));
  server.tool('video.export_editorial_interchange', 'Export a validated editorial assembly to FCPXML (FilmCraft-importable) plus a provenance sidecar. This does not launch or modify any editorial engine.', {
    assembly: assemblySchema,
    assetRoot: z.string().optional(),
    sequenceName: z.string().min(1).optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    allowUnsupportedClips: z.boolean().default(false)
  }, async ({ assembly, ...options }) => ({
    content: [{ type: 'text', text: JSON.stringify(await exportEditorialInterchange(assembly, options), null, 2) }]
  }));
  server.tool('video.generate_media_derivatives', 'Generate local video proxies, thumbnails, audio waveforms or raster-image previews. Source files are never modified; outputs are hashed and are not delivery masters.', {
    sourcePath: z.string().min(1), outputDirectory: z.string().min(1),
    profile: z.enum(['all', 'proxy', 'preview']).optional(),
    thumbnailAtSeconds: z.number().min(0).max(86400).optional(),
    ffmpegPath: z.string().optional(), ffprobePath: z.string().optional(),
    timeoutMs: z.number().int().min(1000).max(600000).optional(), overwrite: z.boolean().optional()
  }, async ({ sourcePath, outputDirectory, ...options }) => ({
    content: [{ type: 'text', text: JSON.stringify(await generateMediaDerivatives(sourcePath, outputDirectory, options), null, 2) }]
  }));
  server.tool('video.render_project', 'Persist a validated Canonical Video IR inside the local projects directory, then compile, check, render, auto-mux project audio tracks, and verify it with motion-render (motion-render@1.0.0, zero-dependency Chromium CDP + FFmpeg). No hard render timeout — emits MCP progress notifications while running. One worker is fixed by policy.', {
    project: projectSchema, quality: z.enum(['draft', 'standard', 'high']).default('draft')
  }, async ({ project, quality }, extra) => {
    if (getCurrentExposure().enabledEngines?.motionStudio === false) return engineDisabledResponse('motionStudio');
    const validation = validateProject(project);
    if (!validation.valid) return { isError: true, content: [{ type: 'text', text: JSON.stringify(validation, null, 2) }] };
    const paths = projectPaths(project.project.id);
    await mkdir(paths.root, { recursive: true });
    try {
      const existing = JSON.parse(await readFile(paths.source, 'utf8'));
      if (JSON.stringify(existing) !== JSON.stringify(project)) {
        const existingRev = Number.isInteger(existing?.project?.revision) ? existing.project.revision : 0;
        const incomingRev = Number.isInteger(project?.project?.revision) ? project.project.revision : 0;
        if (incomingRev > existingRev) {
          await writeFileAtomic(paths.source, JSON.stringify(project, null, 2) + '\n');
        } else {
          throw new Error('A different project with id "' + project.project.id + '" already exists at revision ' + existingRev + '. Call video.get_project first, or bump project.revision above ' + existingRev + ' via video.save_project before rendering.');
        }
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await writeFile(paths.source, JSON.stringify(project, null, 2) + '\n', { flag: 'wx' }).catch(async error => { if (error.code !== 'EEXIST') throw error; });
    const hasAudio = Boolean(project?.audio?.tracks?.length || project?.scenes?.some(s => s?.audioCues?.length));
    const audioInputs = hasAudio ? await audioInputsFromProject(project, paths.source) : [];
    const progressToken = extra?._meta?.progressToken;
    let progressTick = 0;
    const sendProgress = (progress, message) => {
      if (progressToken === undefined || typeof extra?.sendNotification !== 'function') return;
      void extra.sendNotification({
        method: 'notifications/progress',
        params: { progressToken, progress, total: 100, message }
      }).catch(() => {});
    };
    const heartbeat = setInterval(() => {
      progressTick = Math.min(92, progressTick + 5);
      sendProgress(progressTick, 'Rendering in progress (unlimited timeout; checking health)...');
    }, 10_000);
    heartbeat.unref?.();
    try {
      const result = await renderHyperFramesProject(project, {
        projectRoot: paths.root,
        engineRoot: paths.engine,
        outputRoot: paths.renders,
        installRoot: repoRoot,
        sourceRoot: paths.root,
        quality,
        workers: 1,
        audioInputs,
        onProgress: info => {
          const pct = typeof info?.progress === 'number' ? info.progress : progressTick;
          progressTick = Math.max(progressTick, Math.min(99, pct));
          sendProgress(progressTick, info?.stage || 'rendering');
        }
      });
      sendProgress(100, result.verified ? 'Render verified' : 'Render finished with QA warnings');
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: !result.verified };
    } finally {
      clearInterval(heartbeat);
    }
  });
  server.tool('video.render_blender_scene', 'Render an explicitly authored Blender scene from stored Canonical Video IR into a verified frame sequence.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), sceneId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
  }, async ({ projectId, sceneId }) => {
    if (getCurrentExposure().enabledEngines?.blender === false) return engineDisabledResponse('blender');
    const paths = projectPaths(projectId), project = JSON.parse(await readFile(paths.source, 'utf8'));
    const validation = validateProject(project);
    if (!validation.valid) return { isError: true, content: [{ type: 'text', text: JSON.stringify(validation, null, 2) }] };
    const scene = project.scenes.find(item => item.id === sceneId);
    if (!scene) throw new Error('Unknown scene id: ' + sceneId);
    const result = await renderBlenderScene(project, scene, { projectRoot: paths.root });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: !result.verified };
  });
  server.tool('video.render_threejs_scene', 'Render an explicitly authored Three.js scene from stored Canonical Video IR. Unsupported layer types and model assets fail closed.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), sceneId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), quality: z.enum(['draft', 'standard', 'high']).default('draft')
  }, async ({ projectId, sceneId, quality }) => {
    const paths = projectPaths(projectId), project = JSON.parse(await readFile(paths.source, 'utf8'));
    const validation = validateProject(project);
    if (!validation.valid) return { isError: true, content: [{ type: 'text', text: JSON.stringify(validation, null, 2) }] };
    const result = await renderThreeJsScene(project, sceneId, { projectRoot: paths.root, outputRoot: paths.renders, installRoot: repoRoot, quality, timeoutMs: 0 });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: !result.verified };
  });
  server.tool('video.package_delivery', 'Create and independently verify delivery variants for a rendered local project.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), quality: z.enum(['draft', 'standard', 'high']).default('draft'),
    exportStems: z.boolean().optional(), burnSubtitles: z.boolean().optional(),
    subtitleLanguage: z.string().optional(), colorGrade: z.record(z.string(), z.unknown()).optional(),
    includeEngineProjects: z.boolean().default(true)
  }, async ({ projectId, quality, exportStems, burnSubtitles, subtitleLanguage, colorGrade, includeEngineProjects }) => {
    const paths = projectPaths(projectId), project = JSON.parse(await readFile(paths.source, 'utf8'));
    const renderFile = path.join(paths.renders, (project.project.id || projectId) + '-' + quality + '.mp4');
    let renderManifest = null;
    try { renderManifest = JSON.parse(await readFile(renderFile + '.render.json', 'utf8')); } catch {}
    const subtitleOptions = {
      ...(burnSubtitles !== undefined ? { burnSubtitles } : {}),
      ...(subtitleLanguage !== undefined ? { language: subtitleLanguage } : {})
    };
    const receipt = await buildDeliveryPackage({
      project, projectFile: paths.source, sourceVideo: renderFile, projectRoot: paths.root, outputRoot: paths.delivery,
      renderManifest, editorialAssembly: createEditorialAssembly(project), operationHistory: project.qa?.repairHistory || [],
      audioInputs: await audioInputsFromProject(project, paths.source), exportStems, colorGrade,
      subtitleOptions, engineProjects: includeEngineProjects ? await discoverEngineProjects({ projectRoot: paths.root }) : []
    });
    return { content: [{ type: 'text', text: JSON.stringify(receipt, null, 2) }], isError: !receipt.acceptance.passed };
  });
  server.tool('video.render_mixed', 'Render a multi-engine Canonical Video IR project (motion-render, Blender, Three.js, EffectCraft, single-scene alpha composites) and assemble a verified master.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), quality: z.enum(['draft', 'standard', 'high']).default('draft'),
    threads: z.number().int().min(1).max(8).default(2), allowGaps: z.boolean().default(false)
  }, async ({ projectId, quality, threads, allowGaps }) => {
    const paths = projectPaths(projectId), project = JSON.parse(await readFile(paths.source, 'utf8'));
    const manifest = await renderMixedProject(project, { projectRoot: paths.root, outputRoot: paths.renders, quality, threads, allowGaps, audioInputs: await audioInputsFromProject(project, paths.source), throwOnQaFailure: false });
    return { content: [{ type: 'text', text: JSON.stringify(manifest, null, 2) }], isError: !manifest.verified };
  });
  server.tool('video.render_effectcraft_scene', 'Build and render an EffectCraft scene from stored Canonical Video IR with independent FFprobe verification.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), sceneId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), quality: z.enum(['draft', 'standard', 'high']).default('draft')
  }, async ({ projectId, sceneId, quality }) => {
    if (getCurrentExposure().enabledEngines?.effectcraft === false) return engineDisabledResponse('effectcraft');
    const paths = projectPaths(projectId), project = JSON.parse(await readFile(paths.source, 'utf8'));
    const receipt = await renderEffectCraftScene(project, sceneId, { projectRoot: paths.root, outputRoot: paths.renders, quality });
    return { content: [{ type: 'text', text: JSON.stringify(receipt, null, 2) }], isError: !receipt.verified };
  });
  server.tool('video.list_effectcraft_effects', 'Dynamically query the installed effectcraft-cli effect catalog (supports optional query, category, and gpuOnly filters).', {
    query: z.string().min(1).optional(),
    category: z.string().min(1).optional(),
    gpuOnly: z.boolean().optional()
  }, async ({ query, category, gpuOnly } = {}) => {
    if (getCurrentExposure().enabledEngines?.effectcraft === false) return engineDisabledResponse('effectcraft');
    return { content: [{ type: 'text', text: JSON.stringify(await listEffectCatalog({ query, category, gpuOnly }), null, 2) }] };
  });
  server.tool('video.run_repair_loop', 'Run the bounded defect-to-patch-to-rerender repair loop on a stored project.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), quality: z.enum(['draft', 'standard', 'high']).default('draft'),
    maxCycles: z.number().int().min(1).max(3).default(2), dryRun: z.boolean().default(false)
  }, async ({ projectId, quality, maxCycles, dryRun }) => {
    const paths = projectPaths(projectId);
    const result = await runRepairLoop({ projectFile: paths.source, projectRoot: paths.root, quality, maxCyclesOverride: maxCycles, dryRun });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: result.exitCode !== 0 };
  });
  server.tool('video.generate_narration', 'Generate narration audio assets, cues, and captions from a stored project. Defaults to Fish Audio direct API (https://api.fish.audio); supports custom baseUrl, api or mcp transport, and env/secretStore-only api-key, bearer, or local-only none auth (never pass secrets in tool arguments).', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    provider: z.enum(['fish-audio', 'local']).default('fish-audio'),
    transport: z.enum(['api', 'mcp']).optional(),
    baseUrl: z.string().min(1).max(500).optional(),
    mcpUrl: z.string().min(1).max(500).optional(),
    mcpTool: z.string().min(1).max(100).optional(),
    authMode: z.enum(['auto', 'api-key', 'bearer', 'none']).optional(),
    model: z.string().min(1).max(120).optional(),
    voiceId: z.string().min(1).max(120).optional(),
    speed: z.number().min(0.5).max(2).optional(),
    locale: z.string().min(2).max(32).optional(),
    pronunciation: z.array(z.string()).optional(),
    gain: z.number().min(0).max(4).default(1),
    timeoutMs: z.number().int().min(1000).max(300000).default(120000)
  }, async ({ projectId, provider, transport, baseUrl, mcpUrl, mcpTool, authMode, model, voiceId, speed, locale, pronunciation, gain, timeoutMs }) => {
    const paths = projectPaths(projectId), project = JSON.parse(await readFile(paths.source, 'utf8'));
    const needsSecretStore = provider === 'fish-audio' && String(authMode ?? process.env.FISH_AUDIO_AUTH_MODE ?? 'auto').trim().toLowerCase() !== 'none' && !process.env.FISH_AUDIO_API_KEY && !process.env.FISH_API_KEY && !process.env.FISH_AUDIO_AUTH_TOKEN;
    const secretStore = needsSecretStore ? createSecretStore(configDir ? { vaultDir: configDir } : undefined) : null;
    const generated = await generateProjectNarration(project, {
      projectRoot: paths.root, speechProvider: provider, transport, baseUrl, mcpUrl, mcpTool, authMode,
      model, voiceId, speed, locale, pronunciation, gain, timeoutMs, env: process.env, secretStore
    });
    const validation = validateProject(generated.project);
    if (!validation.valid) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ validation }, null, 2) }] };
    await writeFileAtomic(paths.source, JSON.stringify(generated.project, null, 2) + '\n');
    const { project: _updated, ...summary } = generated;
    return { content: [{ type: 'text', text: JSON.stringify({ ...summary, projectFile: paths.source, projectId, validation }, null, 2) }] };
  });
  server.tool('video.generate_video_clip', 'Generate a local deterministic motion-gradient video clip (FFprobe-verified, rightsStatus: generated).', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), outputName: z.string().min(1).max(100),
    width: z.number().int().min(160).max(3840).default(1280), height: z.number().int().min(160).max(3840).default(720),
    durationFrames: z.number().int().min(1).max(3600).default(90), fps: z.number().positive().max(60).default(30),
    palette: z.array(z.string()).min(2).max(8).optional(), seed: z.number().int().min(0).optional()
  }, async ({ projectId, outputName, width, height, durationFrames, fps, palette, seed }) => {
    const paths = projectPaths(projectId);
    const receipt = await generateVideoClip({ projectRoot: paths.root, outputPath: path.join(paths.root, 'assets', path.basename(outputName)), width, height, durationFrames, fps: rationalFrameRate(fps), palette, seed });
    return { content: [{ type: 'text', text: JSON.stringify(receipt, null, 2) }] };
  });
  server.tool('video.generate_sfx', 'Synthesize a local deterministic SFX WAV asset (13 built-in FFmpeg lavfi presets).', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), kind: z.enum(['whoosh', 'shimmer', 'pop', 'riser', 'impact', 'thud', 'ding', 'boing', 'record_scratch', 'clock_tick', 'keyboard', 'party_horn', 'camera_click']),
    outputName: z.string().min(1).max(100), durationSeconds: z.number().positive().max(10).optional()
  }, async ({ projectId, kind, outputName, durationSeconds }) => {
    const paths = projectPaths(projectId);
    return { content: [{ type: 'text', text: JSON.stringify(await generateSfx({ kind, durationSeconds, projectRoot: paths.root, outputPath: path.join(paths.root, 'assets', path.basename(outputName)) }), null, 2) }] };
  });
  server.tool('video.generate_music_bed', 'Synthesize a local deterministic music bed WAV asset.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), outputName: z.string().min(1).max(100),
    durationSeconds: z.number().positive().max(300), key: z.string().default('C'), bpm: z.number().int().min(40).max(220).default(100), mood: z.enum(['uplift', 'calm', 'warm', 'tense']).default('calm')
  }, async ({ projectId, outputName, durationSeconds, key, bpm, mood }) => {
    const paths = projectPaths(projectId);
    return { content: [{ type: 'text', text: JSON.stringify(await generateMusicBed({ durationSeconds, key, bpm, mood, projectRoot: paths.root, outputPath: path.join(paths.root, 'assets', path.basename(outputName)) }), null, 2) }] };
  });
  server.tool('video.generate_gradient_image', 'Synthesize a local deterministic gradient PNG image.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), outputName: z.string().min(1).max(100),
    width: z.number().int().min(1).max(8192).default(1920), height: z.number().int().min(1).max(8192).default(1080),
    palette: z.array(z.string()).min(2).max(8).optional(), seed: z.number().int().min(0).optional()
  }, async ({ projectId, outputName, width, height, palette, seed }) => {
    const paths = projectPaths(projectId);
    return { content: [{ type: 'text', text: JSON.stringify(await generateGradientImage({ width, height, palette, seed, projectRoot: paths.root, outputPath: path.join(paths.root, 'assets', path.basename(outputName)) }), null, 2) }] };
  });
  server.tool('video.analyze_reference_video', 'Probe a reference video for pacing, shot cuts, aspect ratio, and visual brightness/contrast (untrusted metadata ignored).', {
    videoPath: z.string().min(1), sourceRoot: z.string().optional(), sceneThreshold: z.number().min(0.1).max(0.95).default(0.35)
  }, async ({ videoPath, sourceRoot, sceneThreshold }) => ({
    content: [{ type: 'text', text: JSON.stringify(await analyzeReferenceVideo(videoPath, { sourceRoot, sceneThreshold }), null, 2) }]
  }));
  server.tool('video.build_design_component', 'Generate a parameterized composite IR design component (title-card, lower-third, cta-banner, stat-callout, quote-card). See props schema description for required fields.', {
    component: z.enum(['title-card', 'lower-third', 'cta-banner', 'stat-callout', 'quote-card']), props: componentPropsSchema
  }, async ({ component, props }) => ({
    content: [{ type: 'text', text: JSON.stringify(buildDesignComponent(component, props), null, 2) }]
  }));
  server.tool('video.capture_learning', 'Capture strictly separated project memory, user preferences, and reusable pattern candidates from a completed project.', {
    project: projectSchema
  }, async ({ project }) => ({
    content: [{ type: 'text', text: JSON.stringify(captureProductionLearning({ project }), null, 2) }]
  }));
  server.tool('video.list_templates', 'List shipped starter templates (when registryPath is omitted) or templates in a versioned Motion Studio template registry.', {
    registryPath: z.string().min(1).optional(), status: z.enum(['draft', 'approved', 'retired']).optional()
  }, async ({ registryPath, status }) => {
    if (registryPath) {
      return { content: [{ type: 'text', text: JSON.stringify(await listTemplates({ registryPath, status }), null, 2) }] };
    }
    const templatesRoot = path.join(repoRoot, 'templates');
    const items = [];
    async function scanTemplatesDir(dir, prefix = '', depth = 0) {
      if (depth > 2) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const relId = prefix ? `${prefix}/${entry.name}` : entry.name;
        const childDir = path.join(dir, entry.name);
        const pFile = path.join(childDir, 'project.json');
        try {
          const resolvedFile = await realpath(pFile);
          const rel = path.relative(templatesRoot, resolvedFile);
          if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
          const proj = JSON.parse(await readFile(resolvedFile, 'utf8'));
          const fps = proj?.project?.frameRate;
          const frames = Number(proj?.project?.totalDurationFrames) || 0;
          const canvas = proj?.project?.canvas || {};
          items.push({
            id: relId,
            name: proj?.project?.name || relId,
            status: 'approved',
            width: canvas.width || 1920,
            height: canvas.height || 1080,
            sceneCount: Array.isArray(proj?.scenes) ? proj.scenes.length : 0,
            totalDurationFrames: frames,
            durationSeconds: fps?.numerator > 0 && fps?.denominator > 0 ? frames * fps.denominator / fps.numerator : null
          });
        } catch {
          await scanTemplatesDir(childDir, relId, depth + 1);
        }
      }
    }
    await scanTemplatesDir(templatesRoot);
    items.sort((a, b) => a.id.localeCompare(b.id));
    const filtered = status ? items.filter(item => item.status === status) : items;
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          source: 'shipped-templates',
          count: filtered.length,
          templates: filtered,
          note: 'Pass registryPath to query a versioned governance template registry.'
        }, null, 2)
      }]
    };
  });
  server.tool('video.get_template', 'Resolve one template from a versioned registry with compatibility verification.', {
    registryPath: z.string().min(1), name: z.string().min(1), version: z.string().optional(), runningVersion: z.string().default('1.0.0')
  }, async ({ registryPath, name, version, runningVersion }) => ({
    content: [{ type: 'text', text: JSON.stringify(await getTemplate({ registryPath, name, version, runningVersion }), null, 2) }]
  }));
  server.tool('video.compare_delivery_packages', 'Verify integrity of two delivery packages and compare deterministic artifacts and variant metadata for reproducibility.', {
    packageDirA: z.string().min(1), packageDirB: z.string().min(1)
  }, async ({ packageDirA, packageDirB }) => {
    const result = await compareDeliveryPackages(packageDirA, packageDirB);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: !result.reproducible };
  });
  server.tool('video.calculate_type_scale', 'Calculate a responsive starting typography scale for a canvas.', { width: z.number().int().positive(), height: z.number().int().positive() }, async ({ width, height }) => ({ content: [{ type: 'text', text: JSON.stringify(calculateTypeScale({ width, height }), null, 2) }] }));

  // ---- Project management, doctor, one-shot produce, skills CRUD, and MCP Hub bridge ----
  server.tool('video.doctor', 'Inspect installed local engines (Node, FFmpeg, FFprobe, HyperFrames, EffectCraft, FilmCraft, Blender) and missing requirements.', {}, async () => ({
    content: [{ type: 'text', text: JSON.stringify(await runDoctorJson(), null, 2) }]
  }));
  server.tool('video.list_projects', 'List local Motion Studio projects under the configured projects root.', {}, async () => {
    const entries = await readdir(projectsRoot, { withFileTypes: true }).catch(() => []);
    const projects = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-zA-Z0-9_-]{1,80}$/.test(entry.name)) continue;
      try {
        const proj = JSON.parse(await readFile(path.join(projectsRoot, entry.name, 'project.json'), 'utf8'));
        projects.push({ id: entry.name, name: proj?.project?.name || entry.name, revision: proj?.project?.revision ?? null, scenes: Array.isArray(proj?.scenes) ? proj.scenes.length : 0, totalDurationFrames: proj?.project?.totalDurationFrames ?? null });
      } catch {}
    }
    return { content: [{ type: 'text', text: JSON.stringify({ projects }, null, 2) }] };
  });
  server.tool('video.get_project', 'Read one stored Canonical Video IR project.json.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
  }, async ({ projectId }) => {
    const paths = projectPaths(projectId);
    return { content: [{ type: 'text', text: await readFile(paths.source, 'utf8') }] };
  });
  server.tool('video.save_project', 'Validate and atomically save a Canonical Video IR project.json (monotonic revision bump + optional expectedRevision CAS).', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), project: projectSchema, expectedRevision: z.number().int().min(0).optional()
  }, async ({ projectId, project, expectedRevision }) => {
    const paths = projectPaths(projectId);
    let currentRev = null;
    try {
      const existing = JSON.parse(await readFile(paths.source, 'utf8'));
      if (Number.isInteger(existing?.project?.revision)) currentRev = existing.project.revision;
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (expectedRevision !== undefined && (currentRev ?? 0) !== expectedRevision) {
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ saved: false, conflict: true, currentRevision: currentRev, expectedRevision }, null, 2) }] };
    }
    const next = structuredClone(project);
    next.project = next.project && typeof next.project === 'object' ? next.project : {};
    if (next.project.id !== undefined && next.project.id !== projectId) throw new Error('project.project.id must match projectId.');
    next.project.id = projectId;
    const incoming = Number.isInteger(next.project.revision) ? next.project.revision : null;
    next.project.revision = currentRev !== null ? (incoming !== null && incoming > currentRev ? incoming : currentRev + 1) : Math.max(1, incoming ?? 1);
    const validation = validateProject(next);
    if (!validation.valid) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ saved: false, validation }, null, 2) }] };
    await mkdir(paths.root, { recursive: true });
    await writeFileAtomic(paths.source, JSON.stringify(next, null, 2) + '\n');
    return { content: [{ type: 'text', text: JSON.stringify({ saved: true, projectId, revision: next.project.revision, validation }, null, 2) }] };
  });
  server.tool('video.rename_project', 'Rename or update metadata (name, objective) on a stored project atomically.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), name: z.string().min(1).max(160).optional(), objective: z.string().max(1000).optional()
  }, async ({ projectId, name, objective }) => {
    const paths = projectPaths(projectId);
    const proj = JSON.parse(await readFile(paths.source, 'utf8'));
    proj.project = proj.project && typeof proj.project === 'object' ? proj.project : { id: projectId };
    if (name !== undefined) proj.project.name = name.trim();
    if (objective !== undefined) proj.project.objective = objective.trim();
    proj.project.revision = (Number.isInteger(proj.project.revision) ? proj.project.revision : 0) + 1;
    const validation = validateProject(proj);
    if (!validation.valid) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ saved: false, validation }, null, 2) }] };
    await writeFileAtomic(paths.source, JSON.stringify(proj, null, 2) + '\n');
    return { content: [{ type: 'text', text: JSON.stringify({ saved: true, projectId, name: proj.project.name, revision: proj.project.revision }, null, 2) }] };
  });
  server.tool('video.delete_project', 'Delete a stored project folder inside the configured projects root. Requires a human-signed approval.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    runId: z.string().min(1).optional(),
    approval: approvalSchema.optional()
  }, async ({ projectId, runId, approval }) => {
    const check = validateSignedToolApproval({
      approval,
      projectId,
      runId: runId ?? null,
      app: 'motion-studio',
      toolName: 'video.delete_project',
      args: { projectId, ...(runId !== undefined ? { runId } : {}) },
      publicKey: approvalPublicKey,
      consumedApprovals,
      consume: true
    });
    if (!check.valid) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, governanceGate: 'motion-studio', toolName: 'video.delete_project', reason: check.reason, guidance: 'Human-signed approval is required in the Motion Studio UI.' }, null, 2) }]
      };
    }
    const paths = projectPaths(projectId);
    const realRoot = await realpath(projectsRoot);
    const realTarget = await realpath(paths.root);
    const rel = path.relative(realRoot, realTarget);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Resolved project path escaped projects root.');
    await rm(realTarget, { recursive: true, force: true });
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, projectId, deleted: true, approvedBy: check.approvedBy }, null, 2) }] };
  });
  server.tool('video.list_project_artifacts', 'List renders and deliverables inside one stored project.', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
  }, async ({ projectId }) => {
    const paths = projectPaths(projectId);
    const walk = async (sub, depth = 0) => {
      const entries = await readdir(path.join(paths.root, sub), { withFileTypes: true }).catch(() => []);
      const out = [];
      for (const e of entries) {
        const rel = path.posix.join(sub, e.name);
        if (e.isDirectory() && depth < 2) out.push(...(await walk(rel, depth + 1)));
        else if (e.isFile()) out.push(rel);
      }
      return out;
    };
    return { content: [{ type: 'text', text: JSON.stringify({ projectId, renders: await walk('renders'), deliverables: await walk('deliverables') }, null, 2) }] };
  });
  server.tool('video.produce', 'Run the one-shot end-to-end production pipeline (validate/route/QA -> render -> optional repair -> editorial FCPXML -> delivery).', {
    projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), quality: z.enum(['draft', 'standard', 'high']).default('draft'),
    autoRepair: z.boolean().default(true), exportStems: z.boolean().default(false)
  }, async ({ projectId, quality, autoRepair, exportStems }) => {
    const paths = projectPaths(projectId), project = JSON.parse(await readFile(paths.source, 'utf8'));
    const result = await runProductionPipeline({
      project, projectFile: paths.source, projectRoot: paths.root, quality, autoRepair, exportStems,
      deps: {
        renderHyperFrames: renderHyperFramesProject, renderMixed: renderMixedProject,
        runRepair: ({ projectFile: pf, projectRoot: pr, quality: q }) => runRepairLoop({ projectFile: pf, projectRoot: pr, quality: q }),
        createEditorialAssembly, exportEditorialInterchange, buildDeliveryPackage, audioInputsFromProject, discoverEngineProjects
      }
    });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: !result.ok };
  });
  server.tool('video.list_skills', 'List all Motion Studio agent skills stored in skills/.', {}, async () => ({
    content: [{ type: 'text', text: JSON.stringify({ skills: await listSkills({ skillsRoot }) }, null, 2) }]
  }));
  server.tool('video.get_skill', 'Read one Motion Studio skill SKILL.md.', {
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/)
  }, async ({ id }) => ({
    content: [{ type: 'text', text: JSON.stringify(await getSkill(id, { skillsRoot }), null, 2) }]
  }));
  server.tool('video.save_skill', 'Create or update a Motion Studio skill SKILL.md.', {
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/), name: z.string().max(120).optional(), description: z.string().max(500).optional(), body: z.string().max(100_000)
  }, async ({ id, name, description, body }) => {
    let saved;
    try { saved = await updateSkill(id, { name, description, body }, { skillsRoot }); }
    catch (e) { if (e.code === 'ENOENT') saved = await createSkill({ id, name, description, body }, { skillsRoot }); else throw e; }
    return { content: [{ type: 'text', text: JSON.stringify(saved, null, 2) }] };
  });
  server.tool('video.delete_skill', 'Delete a Motion Studio skill folder.', {
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/)
  }, async ({ id }) => ({
    content: [{ type: 'text', text: JSON.stringify(await deleteSkill(id, { skillsRoot }), null, 2) }]
  }));
  server.tool('video.list_mcp_servers', 'List connected external software/engine MCP servers configured in Motion Studio (EffectCraft, FilmCraft, and custom servers).', {}, async () => ({
    content: [{ type: 'text', text: JSON.stringify(await listMcpServers({ configDir, repoRoot }), null, 2) }]
  }));
  server.tool('video.list_mcp_tools', 'Connect to one configured MCP server (e.g. effectcraft, filmcraft, or a custom server) and list its live tools.', {
    serverId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/)
  }, async ({ serverId }) => ({
    content: [{ type: 'text', text: JSON.stringify(await probeMcpServer(serverId, { configDir, repoRoot, projectsRoot }), null, 2) }]
  }));
  server.tool('video.call_mcp_tool', 'Invoke a tool on any enabled MCP server registered in Motion Studio (EffectCraft, FilmCraft, or external software). Routed through the deny-by-default approval policy engine.', {
    serverId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/),
    toolName: z.string().min(1).max(160),
    arguments: z.record(z.string(), z.unknown()).default({}),
    projectId: z.string().min(1).optional(),
    runId: z.string().min(1).optional(),
    approval: projectSchema.optional()
  }, async ({ serverId, toolName, arguments: toolArgs, projectId, runId, approval }) => {
    const eng = getCurrentExposure().enabledEngines || {};
    const sid = String(serverId || '').toLowerCase();
    if (eng.effectcraft === false && sid.includes('effectcraft')) return engineDisabledResponse('effectcraft');
    if (eng.filmcraft === false && sid.includes('filmcraft')) return engineDisabledResponse('filmcraft');
    if (eng.blender === false && sid.includes('blender')) return engineDisabledResponse('blender');
    const result = await callMcpServerTool(serverId, toolName, toolArgs, {
      configDir,
      repoRoot,
      projectsRoot,
      projectId: projectId ?? null,
      runId: runId ?? null,
      approval: approval ?? null,
      approvalPublicKey,
      consumedApprovals,
      forwardApproval: true
    });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: Boolean(result?.isError) };
  });

  registerRenderTools(server, {
    projectsRoot,
    renderJobQueue: options.renderJobQueue ?? null,
    renderSupportedEngines: options.renderSupportedEngines ?? null,
    runtimeUrl: options.runtimeUrl ?? process.env.MOTION_STUDIO_RUNTIME_URL ?? null,
    runtimeToken: options.runtimeToken ?? process.env.MOTION_STUDIO_MCP_TOKEN ?? process.env.MOTION_STUDIO_TOKEN ?? null,
    fetchImpl: options.fetchImpl ?? globalThis.fetch
  });

  // ---- Native MCP Resources: Guides, Shared Skills & Live Project State ----
  if (exposure.shareOverviewGuide) {
    server.registerResource(
      'motion-studio-overview',
      'motion://guide/overview',
      { title: 'Motion Studio Overview Guide', description: 'Craft-only stack, Canonical Video IR rules, and workflow order.', mimeType: 'text/markdown' },
      async uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: buildMcpOverviewMarkdown({ settings: exposure, skills: installedSkills }) }] })
    );
  }
  if (exposure.shareToolsCatalog) {
    server.registerResource(
      'motion-studio-tools-guide',
      'motion://guide/tools',
      { title: 'Motion Studio Tool Workflow Guide', description: 'All Motion Studio tools grouped by scope and workflow stage.', mimeType: 'text/markdown' },
      async uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: buildMcpToolsGuideMarkdown() }] })
    );
  }
  for (const sk of exposedSkills) {
    server.registerResource(
      `skill-${sk.id}`,
      `motion://skills/${sk.id}`,
      { title: `Skill: ${sk.name}`, description: sk.description || `Motion Studio workflow skill: ${sk.id}`, mimeType: 'text/markdown' },
      async uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: sk.body || `# ${sk.name}\n\n${sk.description}` }] })
    );
  }
  server.registerResource(
    'motion-studio-project-data',
    new ResourceTemplate('motion://project/{projectId}/{kind}', {
      list: async () => {
        const items = await listMcpResources(projectsRoot);
        return { resources: items };
      }
    }),
    { title: 'Motion Studio Project Data', description: 'Read Canonical Video IR (ir), scenes summary (scenes), or QA status (qa).', mimeType: 'application/json' },
    async (uri) => {
      const resource = await readMcpResource(uri.href, { projectsRoot });
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(resource.data, null, 2) }] };
    }
  );

  // ---- Native MCP Prompts: Production Workflows & Shared Skills ----
  for (const tpl of MCP_PROMPT_TEMPLATES) {
    const argsSchema = Object.fromEntries((tpl.arguments || []).map(argName => [argName, z.string().optional()]));
    server.registerPrompt(
      tpl.name,
      { title: tpl.name, description: tpl.description, argsSchema },
      async args => {
        const rendered = renderMcpPrompt(tpl.name, args || {});
        return { description: rendered.description, messages: [{ role: 'user', content: { type: 'text', text: rendered.text } }] };
      }
    );
  }
  for (const sk of exposedSkills) {
    server.registerPrompt(
      `skill-${sk.id}`,
      {
        title: `Skill: ${sk.name}`,
        description: sk.description || `Load Motion Studio skill "${sk.id}"`,
        argsSchema: { task: z.string().optional() }
      },
      async ({ task } = {}) => ({
        description: sk.description || sk.name,
        messages: [{
          role: 'user',
          content: {
            type: 'text',
            text: `Apply Motion Studio skill "${sk.name}" (${sk.id}):\n\n${sk.body || sk.description}` + (task ? `\n\nTask: ${task}` : '')
          }
        }]
      })
    );
  }

  return server;
}
