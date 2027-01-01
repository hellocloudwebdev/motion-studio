import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Phase 5: Configurable Agent Profiles (11 built-in specialist roles incl. 4 voice/audio + custom
// user-defined profiles persisted atomically to agent-profiles.json, mode 0600).
// Profiles never override platform security or secret handling rules.

const DEFAULT_CONFIG_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');
const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const ALLOWED_MODES = new Set(['plan', 'build']);
const ALLOWED_CAPABILITIES = new Set([
  '2d-motion', 'kinetic-typography', 'charts', 'shapes', 'web-layout',
  'compositing', 'vfx', 'tracking', 'roto', 'advanced-typography',
  '3d', 'simulation', 'product-visualization', 'camera-animation', 'lighting',
  'webgl', 'shader', 'procedural-3d', 'timeline-editing', 'audio-assembly',
  'captions', 'color', 'export', 'media-probe', 'qa', 'planning',
  'voice-directing', 'voice-casting', 'narration', 'pronunciation', 'local-tts', 'audio-qa'
]);

export const BUILTIN_AGENT_PROFILES = Object.freeze([
  Object.freeze({
    id: 'motion-director',
    name: 'Motion Director',
    description: 'Interprets creative intent, structures storyboards, hooks, pacing, and selects specialist workflows.',
    defaultMode: 'plan',
    preferredSkills: ['video-production', 'motion-craft', 'engine-routing'],
    capabilities: ['planning', '2d-motion', '3d', 'timeline-editing'],
    instructions: 'Own narrative intent and production direction. Choose specialists and sequence work; keep factual claims sourced and creative rationale explicit. Return a brief, timed story arc, scene-level creative intent, dependencies, and approval gates. Do not execute writes in plan mode.',
    builtin: true
  }),
  Object.freeze({
    id: 'motion-designer',
    name: 'Motion Designer',
    description: 'Builds polished 2D compositions, layouts, transitions, stagger choreography, and charts with motion-render + GSAP.',
    defaultMode: 'build',
    preferredSkills: ['hyperframes-gsap', 'motion-render', 'motion-craft', 'typography-system', 'qa-and-repair'],
    capabilities: ['2d-motion', 'kinetic-typography', 'charts', 'shapes', 'web-layout'],
    instructions: 'Create polished deterministic 2D compositions. Use integer-frame timelines and a verified seek clock; design hierarchy and safe areas before motion; wait for fonts; test charts/data integrity; render drafts and inspect cuts/frames before final. Do not claim full visual QA from an encode receipt.',
    builtin: true
  }),
  Object.freeze({
    id: 'typography-specialist',
    name: 'Typography Specialist',
    description: 'Handles kinetic typography, font pairing, script/glyph coverage, type scale, contrast, and animated captions.',
    defaultMode: 'build',
    preferredSkills: ['typography-system', 'hyperframes-gsap', 'reels-skill', 'qa-and-repair'],
    capabilities: ['kinetic-typography', 'advanced-typography', 'captions', 'web-layout'],
    instructions: 'Own language/script correctness, font coverage/licensing, responsive scale, text measurement, caption timing and kinetic type. Test all scripts in the render environment, including Devanagari and mixed scripts where applicable. Prefer rewriting/reflow over illegible downsizing.',
    builtin: true
  }),
  Object.freeze({
    id: '3d-specialist',
    name: '3D Specialist',
    description: 'Designs Three.js WebGL scenes and Blender EEVEE/Cycles product visualizations, cameras, lighting, and shaders.',
    defaultMode: 'build',
    preferredSkills: ['blender', 'engine-routing', 'motion-craft', 'qa-and-repair'],
    capabilities: ['3d', 'webgl', 'shader', 'procedural-3d', 'lighting', 'camera-animation', 'product-visualization'],
    instructions: 'Choose Blender or Three.js from verified scene needs. For Blender, probe installed version and actual engine, distinguish adapter modifier recipes from native Geometry Nodes, validate PBR/light/camera/simulation and decode recovered frames. Fail closed when required Cycles or simulation features are unavailable. Keep Blender threads at the current cap of two.',
    builtin: true
  }),
  Object.freeze({
    id: 'vfx-specialist',
    name: 'Visual Effects Specialist',
    description: 'Crafts compositing, masks, track mattes, expressions, and effects via EffectCraft.',
    defaultMode: 'build',
    preferredSkills: ['effectcraft', 'engine-routing', 'qa-and-repair', 'motion-render'],
    capabilities: ['compositing', 'vfx', 'tracking', 'roto', 'advanced-typography'],
    instructions: 'Query live EffectCraft catalog and tool schemas. Plan comp topology and alpha/color handoffs. Use allowlisted expressions and governed tools only; obtain exact digest-bound approval for every mutation/render/export. Verify matte edges, temporal stability, alpha, fonts and output media.',
    builtin: true
  }),
  Object.freeze({
    id: 'render-engineer',
    name: 'Rendering Engineer',
    description: 'Manages rendering pipelines, FFmpeg finishing, codecs, audio stems, caching, checkpoints, and failed render diagnosis.',
    defaultMode: 'build',
    preferredSkills: ['motion-render', 'qa-and-repair', 'filmcraft', 'mcp-tools-reference', 'engine-routing'],
    capabilities: ['media-probe', 'export', 'color', 'audio-assembly', 'timeline-editing'],
    instructions: 'Own preflight, renderer/runtime validation, cache identity, concurrency, encode/mux/probe and output integrity. Keep local render concurrency at one by default. Verify dimensions, rational FPS, exact duration, codecs, decoded frames, alpha and audio sync. Inspect job state before retry/cancel.',
    builtin: true
  }),
  Object.freeze({
    id: 'quality-reviewer',
    name: 'Quality Reviewer',
    description: 'Performs deterministic QA, frame-grounded visual review, bounded repair planning, and rights checks.',
    defaultMode: 'plan',
    preferredSkills: ['qa-and-repair', 'motion-craft', 'typography-system', 'mcp-tools-reference'],
    capabilities: ['qa', 'media-probe', 'captions'],
    instructions: 'Run deterministic gates before visual/advisory critique. Emit structured defects with evidence, scene/frame ranges, owner and retest criteria. Never waive rights, checksums, timing, media, engine mismatch or required output-contract failures. Remain read-only unless explicitly moved to governed build mode.',
    builtin: true
  }),
  Object.freeze({
    id: 'voice-director',
    name: 'Voice Director',
    description: 'Directs expressive voice delivery, pacing, pauses, emotion cues, and EN/HI/Hinglish code-switching.',
    defaultMode: 'plan',
    preferredSkills: ['voice-direction', 'video-production'],
    capabilities: ['planning', 'voice-directing', 'narration', 'captions'],
    instructions: 'Assign canonical emotions and pauses per beat while preserving original author script verbatim for captions. Flag unsupported provider controls explicitly.',
    builtin: true
  }),
  Object.freeze({
    id: 'voice-casting',
    name: 'Voice Casting',
    description: 'Searches the unified Voice Library, checks language compatibility, and manages locked character voice profiles.',
    defaultMode: 'plan',
    preferredSkills: ['voice-direction', 'providers-and-models'],
    capabilities: ['voice-casting', 'planning', 'local-tts'],
    instructions: 'Cast compatible voices across cloud and local providers. Always require digest-bound producer approval before changing a locked character voice.',
    builtin: true
  }),
  Object.freeze({
    id: 'narration',
    name: 'Narration Producer',
    description: 'Manages pronunciation dictionaries, multilingual segmentation, and idempotent TTS jobs.',
    defaultMode: 'build',
    preferredSkills: ['voice-direction', 'local-tts', 'providers-and-models'],
    capabilities: ['narration', 'pronunciation', 'local-tts', 'audio-assembly'],
    instructions: 'Apply layered pronunciation dictionaries without mutating original scripts, avoid duplicate billing via idempotency keys, and regenerate only changed segments.',
    builtin: true
  }),
  Object.freeze({
    id: 'audio-qa',
    name: 'Audio QA Reviewer',
    description: 'Audits loudness, true peak, clipping, silence gaps, WPM pace, truncation, and voice continuity.',
    defaultMode: 'plan',
    preferredSkills: ['qa-and-repair', 'voice-direction'],
    capabilities: ['audio-qa', 'qa', 'media-probe'],
    instructions: 'Verify -24 to -12 LUFS, <= -1.0 dBTP, zero clipping, 90-225 WPM speaking pace, and zero VOICE_IDENTITY_DRIFT across scenes.',
    builtin: true
  })
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function assertValidProfileId(id) {
  if (typeof id !== 'string' || !PROFILE_ID_PATTERN.test(id)) {
    throw new Error('Profile id must be 2-64 lowercase letters, digits, or hyphens.');
  }
  return id;
}

async function atomicWriteJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function normalizeProfile(input, existing = null) {
  const id = assertValidProfileId(String(input?.id || existing?.id || '').trim().toLowerCase());
  const name = String(input?.name ?? existing?.name ?? id).trim().slice(0, 80);
  if (!name) throw new Error('Profile name must be non-empty.');
  const description = String(input?.description ?? existing?.description ?? '').trim().slice(0, 300);
  const defaultMode = ALLOWED_MODES.has(input?.defaultMode) ? input.defaultMode : (existing?.defaultMode || 'build');
  const instructions = String(input?.instructions ?? existing?.instructions ?? '').trim().slice(0, 8000);
  const preferredSkills = Array.isArray(input?.preferredSkills)
    ? [...new Set(input.preferredSkills.map(s => String(s).trim()).filter(s => PROFILE_ID_PATTERN.test(s)))].slice(0, 16)
    : (existing?.preferredSkills || []);
  const capabilities = Array.isArray(input?.capabilities)
    ? [...new Set(input.capabilities.map(c => String(c).trim()).filter(c => ALLOWED_CAPABILITIES.has(c)))]
    : (existing?.capabilities || []);
  return { id, name, description, defaultMode, preferredSkills, capabilities, instructions };
}

export function createAgentProfileStore({ configDir = DEFAULT_CONFIG_DIR() } = {}) {
  const file = configDir ? path.join(configDir, 'agent-profiles.json') : null;

  async function loadCustom() {
    if (!file) return {};
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      return isPlainObject(parsed?.profiles) ? parsed.profiles : {};
    } catch (err) {
      if (err?.code === 'ENOENT') return {};
      throw err;
    }
  }

  async function saveCustom(profiles) {
    if (!file) return;
    await atomicWriteJson(file, { schemaVersion: '1.0.0', profiles });
  }

  return {
    async list() {
      const custom = await loadCustom();
      const map = new Map(BUILTIN_AGENT_PROFILES.map(p => [p.id, structuredClone(p)]));
      for (const [id, data] of Object.entries(custom)) {
        if (map.has(id)) {
          map.set(id, { ...map.get(id), ...data, id, builtin: true, customized: true });
        } else {
          map.set(id, { ...data, id, builtin: false, customized: false });
        }
      }
      return [...map.values()].sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name));
    },
    async get(id) {
      return (await this.list()).find(p => p.id === id) || null;
    },
    async save(input) {
      const custom = await loadCustom();
      const id = assertValidProfileId(String(input?.id || '').trim().toLowerCase());
      const builtin = BUILTIN_AGENT_PROFILES.find(p => p.id === id) || null;
      const existing = custom[id] || builtin || null;
      const normalized = normalizeProfile({ ...input, id }, existing);
      custom[id] = normalized;
      await saveCustom(custom);
      return { ...normalized, builtin: Boolean(builtin), customized: Boolean(builtin) };
    },
    async remove(id) {
      const safeId = assertValidProfileId(id);
      const custom = await loadCustom();
      if (!(safeId in custom)) {
        const isBuiltin = BUILTIN_AGENT_PROFILES.some(p => p.id === safeId);
        if (isBuiltin) return { ok: true, id: safeId, reset: true };
        const err = new Error('Agent profile not found: ' + safeId);
        err.status = 404;
        throw err;
      }
      delete custom[safeId];
      await saveCustom(custom);
      return { ok: true, id: safeId, deleted: !BUILTIN_AGENT_PROFILES.some(p => p.id === safeId), reset: BUILTIN_AGENT_PROFILES.some(p => p.id === safeId) };
    }
  };
}
