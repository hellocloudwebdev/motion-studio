import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveScopedConfig, validateSkillManifest } from '../../core/src/contracts.mjs';
import { assertValidSkillId, getSkill, listSkills } from './skills-manager.mjs';

// Phase 4: Dynamic Skills Management System.
// Builds on file-backed SKILL.md CRUD (skills-manager.mjs) while keeping
// skills strictly independent of adapters, supporting global < project < thread
// inheritance, custom instruction overrides, dependency expansion, context
// budget packing, and transparent selection explanations.

const DEFAULT_CONFIG_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');

export const BUILTIN_SKILL_METADATA = Object.freeze({
  blender: {
    version: '2.0.0', adapterId: 'motion.blender',
    triggers: ['blender', 'bpy', 'cycles', 'eevee', 'geometry nodes', 'geometrynode', 'rigid body', 'physics bake', 'particle system', 'grease pencil', 'pbr material', 'blender render', 'blend file', '3d product render'],
    requiredCapabilities: ['3d', 'simulation', 'product-visualization', 'camera-animation', 'lighting'], defaultEnabled: true, deprecated: false
  },
  effectcraft: {
    version: '2.0.0', adapterId: 'motion.effectcraft',
    triggers: ['effectcraft', 'ectemplate', '.ecproj', 'compositing', 'track matte', 'rotoscope', 'roto', 'mask', 'vfx effect', 'effect catalog', 'expressions'],
    requiredCapabilities: ['compositing', 'vfx', 'tracking', 'roto'], defaultEnabled: true, deprecated: false
  },
  'engine-routing': {
    version: '2.0.0', adapterId: null,
    triggers: ['route', 'routing', 'engine', 'which renderer', 'multi-engine', 'mixed'],
    requiredCapabilities: [], defaultEnabled: true, deprecated: false
  },
  filmcraft: {
    version: '2.0.0', adapterId: 'motion.filmcraft',
    triggers: ['filmcraft', 'editorial', 'timeline', 'fcpxml', 'color grade', 'loudness', 'ducking', 'captions', 'assemble'],
    requiredCapabilities: ['timeline-editing', 'audio-assembly', 'color', 'export'], defaultEnabled: true, deprecated: false
  },
  'hyperframes-gsap': {
    version: '2.0.0', adapterId: 'motion.hyperframes',
    triggers: ['hyperframes', 'gsap', '2d', 'motion graphics', 'chart', 'bar chart', 'donut', 'lower third', 'title card', 'stagger', 'keyframe', 'transition'],
    requiredCapabilities: ['2d-motion'], defaultEnabled: true, deprecated: false
  },
  'local-tts': {
    version: '2.0.0', adapterId: null,
    triggers: ['local tts', 'offline tts', 'kokoro', 'qwen3-tts', 'qwen3', 'kokoro-onnx', 'local voice', 'local speech', 'hardware probe'],
    requiredCapabilities: ['local-tts', 'narration'], defaultEnabled: true, deprecated: false
  },
  'mcp-tools-reference': {
    version: '2.0.0', adapterId: null,
    triggers: ['mcp', 'tools', 'render.check_health', 'parameters', 'watchdog', 'craft settings'],
    requiredCapabilities: [], defaultEnabled: true, deprecated: false
  },
  'motion-craft': {
    version: '2.0.0', adapterId: null,
    triggers: ['craft', 'bans', 'slop', 'palette', 'wada', 'color', 'physics', 'easing', 'weight', 'composition', 'sound design', 'taste'],
    requiredCapabilities: [], defaultEnabled: true, deprecated: false
  },
  'motion-render': {
    version: '2.0.0', adapterId: 'motion.hyperframes',
    triggers: ['motion-render', 'cdp', 'chromium', 'mp4', 'render', 'alpha png', 'seek bridge', 'headless browser', 'onion', 'slice', 'motion blur', 'claims', 'scopes'],
    requiredCapabilities: ['2d-motion'], defaultEnabled: true, deprecated: false
  },
  'reels-skill': {
    version: '2.0.0', adapterId: null,
    triggers: ['reel', 'reels', 'shorts', 'tiktok', 'vertical', '9:16', 'remotion', 'dynamic captions', 'safe zone'],
    requiredCapabilities: [], defaultEnabled: true, deprecated: false
  },
  sculta: {
    version: '2.0.0', adapterId: null,
    triggers: ['sculta', 'cad', 'step', '3mf', 'stl', 'flange', 'bracket', 'enclosure', 'parametric', 'hard-surface', 'product prop', '3d prop'],
    requiredCapabilities: [], defaultEnabled: true, deprecated: false
  },
  'providers-and-models': {
    version: '2.0.0', adapterId: null,
    triggers: ['provider config', 'api key', 'model provider', 'fish audio', 'text to speech', 'tts voice', 'voice model', 'local model download', 'openrouter', 'ollama', 'custom endpoint'],
    requiredCapabilities: ['planning'], defaultEnabled: true, deprecated: false
  },
  'qa-and-repair': {
    version: '2.0.0', adapterId: 'motion.ffmpeg',
    triggers: ['qa', 'quality', 'repair', 'defect', 'patch', 'review', 'ffprobe', 'silence', 'black frame', 'loudness', 'verify'],
    requiredCapabilities: ['media-probe'], defaultEnabled: true, deprecated: false
  },
  setup: {
    version: '2.0.0', adapterId: null,
    triggers: ['setup', 'install', 'doctor', 'mcp server', 'configure', 'environment'],
    requiredCapabilities: [], defaultEnabled: true, deprecated: false
  },
  'skill-evolution': {
    version: '2.0.0', adapterId: null,
    triggers: ['skill evolution', 'proposal', 'template registry', 'learning', 'promote'],
    requiredCapabilities: [], defaultEnabled: true, deprecated: false
  },
  'typography-system': {
    version: '2.0.0', adapterId: 'motion.hyperframes',
    triggers: ['typography', 'font', 'kinetic', 'subtitle', 'caption', 'headline', 'type scale', 'glyph', 'safe area'],
    requiredCapabilities: ['kinetic-typography'], defaultEnabled: true, deprecated: false
  },
  'video-production': {
    version: '2.0.0', adapterId: null,
    triggers: ['video production', 'produce video', 'explainer', 'product launch video', 'advertisement', 'storytime animation', 'video campaign', 'narration', 'storyboard', 'full production'],
    requiredCapabilities: ['planning', '2d-motion', '3d', 'timeline-editing', 'audio-assembly', 'captions', 'qa'], defaultEnabled: true, deprecated: false
  },
  'voice-direction': {
    version: '2.0.0', adapterId: null,
    triggers: ['voice direction', 'voice casting', 'narration', 'hinglish', 'hindi voice', 'pronunciation', 'emotion tag', 'voice continuity', 'fish audio', 'gemini tts', 'audio qa'],
    requiredCapabilities: ['voice-directing', 'voice-casting', 'narration', 'pronunciation'], defaultEnabled: true, deprecated: false
  }
});

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function emptySettings() {
  return {
    schemaVersion: '1.0.0',
    global: {},
    projects: {},
    threads: {},
    customInstructions: { global: {}, projects: {}, threads: {} }
  };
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

export function extractFrontmatterExtras(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  const out = {};
  if (!fm) return out;
  for (const line of fm[1].split('\n')) {
    const m = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const val = m[2].trim();
    if (key === 'version' || key === 'adapterId') out[key] = val.replace(/^["']|["']$/g, '') || null;
    if (key === 'defaultEnabled' || key === 'deprecated') out[key] = val === 'true';
    if (key === 'triggers' || key === 'dependencies' || key === 'requiredCapabilities' || key === 'requiredTools' || key === 'permissions') {
      try {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed)) out[key] = parsed.map(String);
      } catch {
        out[key] = val.split(',').map(s => s.trim()).filter(Boolean);
      }
    }
  }
  return out;
}

export function createSkillsRegistry({
  skillsRoot,
  extraSkillDirs = [],
  configDir = null,
  maxLogEntries = 100
} = {}) {
  if (!skillsRoot) throw new Error('skillsRoot is required for createSkillsRegistry.');
  const settingsFile = configDir ? path.join(configDir, 'skills.json') : null;
  let settings = emptySettings();
  const executionLog = [];

  function pushLog(entry) {
    executionLog.push({ at: new Date().toISOString(), ...entry });
    if (executionLog.length > maxLogEntries) executionLog.splice(0, executionLog.length - maxLogEntries);
  }

  async function loadSettings() {
    if (!settingsFile) return settings;
    try {
      const parsed = JSON.parse(await readFile(settingsFile, 'utf8'));
      if (isPlainObject(parsed)) {
        const ci = isPlainObject(parsed.customInstructions) ? parsed.customInstructions : {};
        settings = {
          schemaVersion: '1.0.0',
          global: isPlainObject(parsed.global) ? parsed.global : {},
          projects: isPlainObject(parsed.projects) ? parsed.projects : {},
          threads: isPlainObject(parsed.threads) ? parsed.threads : {},
          customInstructions: {
            global: isPlainObject(ci.global) ? ci.global : {},
            projects: isPlainObject(ci.projects) ? ci.projects : {},
            threads: isPlainObject(ci.threads) ? ci.threads : {}
          }
        };
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      settings = emptySettings();
    }
    return settings;
  }

  async function saveSettings() {
    if (!settingsFile) return;
    await atomicWriteJson(settingsFile, settings);
  }

  async function discoverRaw() {
    const roots = [skillsRoot, ...extraSkillDirs.filter(Boolean)];
    const byId = new Map();
    for (const root of roots) {
      const items = await listSkills({ skillsRoot: root });
      for (const item of items) {
        const full = await getSkill(item.id, { skillsRoot: root });
        const extras = extractFrontmatterExtras(full.content);
        const builtin = BUILTIN_SKILL_METADATA[item.id] || {};
        const manifest = {
          id: item.id,
          name: full.name || item.id,
          description: full.description || '',
          version: extras.version || builtin.version || '1.0.0',
          adapterId: extras.adapterId !== undefined ? extras.adapterId : (builtin.adapterId ?? null),
          triggers: extras.triggers || builtin.triggers || [],
          requiredCapabilities: extras.requiredCapabilities || builtin.requiredCapabilities || [],
          requiredTools: extras.requiredTools || builtin.requiredTools || [],
          dependencies: extras.dependencies || builtin.dependencies || [],
          permissions: extras.permissions || builtin.permissions || [],
          defaultEnabled: extras.defaultEnabled !== undefined ? extras.defaultEnabled : (builtin.defaultEnabled !== false),
          deprecated: extras.deprecated !== undefined ? extras.deprecated : Boolean(builtin.deprecated)
        };
        const validation = validateSkillManifest(manifest);
        byId.set(item.id, {
          ...manifest,
          body: full.body,
          bytes: full.bytes,
          updatedAt: full.updatedAt,
          hasReferences: full.hasReferences,
          root,
          valid: validation.valid,
          issues: validation.issues
        });
      }
    }
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  function resolveEnabled(allSkills, { projectId = null, threadId = null } = {}) {
    const defaults = {};
    for (const skill of allSkills) defaults[skill.id] = skill.defaultEnabled !== false && !skill.deprecated;
    return resolveScopedConfig({
      global: { ...defaults, ...(settings.global || {}) },
      project: projectId && isPlainObject(settings.projects?.[projectId]) ? settings.projects[projectId] : {},
      thread: threadId && isPlainObject(settings.threads?.[threadId]) ? settings.threads[threadId] : {}
    });
  }

  function resolveInstructions(id, { projectId = null, threadId = null } = {}) {
    const ci = settings.customInstructions || { global: {}, projects: {}, threads: {} };
    const { resolved, sources } = resolveScopedConfig({
      global: ci.global?.[id] ? { text: ci.global[id] } : {},
      project: projectId && ci.projects?.[projectId]?.[id] ? { text: ci.projects[projectId][id] } : {},
      thread: threadId && ci.threads?.[threadId]?.[id] ? { text: ci.threads[threadId][id] } : {}
    });
    return { text: resolved.text || '', source: sources.text || null };
  }

  return {
    loadSettings,
    saveSettings,
    getExecutionLog: () => structuredClone(executionLog),
    async list({ projectId = null, threadId = null, includeBody = false, adapterId = null } = {}) {
      const all = await discoverRaw();
      const enabledMap = resolveEnabled(all, { projectId, threadId });
      let out = all.map(skill => {
        const custom = resolveInstructions(skill.id, { projectId, threadId });
        const item = {
          id: skill.id,
          name: skill.name,
          description: skill.description,
          version: skill.version,
          adapterId: skill.adapterId,
          triggers: skill.triggers,
          requiredCapabilities: skill.requiredCapabilities,
          requiredTools: skill.requiredTools,
          dependencies: skill.dependencies,
          permissions: skill.permissions,
          defaultEnabled: skill.defaultEnabled,
          deprecated: skill.deprecated,
          enabled: enabledMap.resolved[skill.id] !== false,
          enabledSource: enabledMap.sources[skill.id] || 'global',
          customInstructions: custom.text,
          customInstructionsSource: custom.source,
          bytes: skill.bytes,
          updatedAt: skill.updatedAt,
          hasReferences: skill.hasReferences,
          valid: skill.valid,
          issues: skill.issues
        };
        if (includeBody) item.body = skill.body;
        return item;
      });
      if (adapterId !== null) out = out.filter(s => s.adapterId === adapterId);
      return out;
    },
    async setEnabled(id, enabled, { scope = 'global', scopeId = null, persist = true } = {}) {
      assertValidSkillId(id);
      if (typeof enabled !== 'boolean') throw new Error('enabled must be boolean.');
      if (scope === 'global') settings.global[id] = enabled;
      else if (scope === 'project') {
        if (!scopeId) throw new Error('scopeId is required for project scope.');
        settings.projects[scopeId] = { ...(settings.projects[scopeId] || {}), [id]: enabled };
      } else if (scope === 'thread') {
        if (!scopeId) throw new Error('scopeId is required for thread scope.');
        settings.threads[scopeId] = { ...(settings.threads[scopeId] || {}), [id]: enabled };
      } else throw new Error(`Invalid scope "${scope}".`);
      if (persist) await saveSettings();
      return (await this.list({ projectId: scope === 'project' ? scopeId : null, threadId: scope === 'thread' ? scopeId : null })).find(s => s.id === id) || null;
    },
    async clearOverride(id, { scope, scopeId, persist = true } = {}) {
      assertValidSkillId(id);
      const bucket = scope === 'project' ? settings.projects[scopeId] : scope === 'thread' ? settings.threads[scopeId] : settings.global;
      if (bucket && id in bucket) {
        delete bucket[id];
        if (persist) await saveSettings();
      }
      return (await this.list({ projectId: scope === 'project' ? scopeId : null, threadId: scope === 'thread' ? scopeId : null })).find(s => s.id === id) || null;
    },
    async setCustomInstructions(id, text, { scope = 'global', scopeId = null, persist = true } = {}) {
      assertValidSkillId(id);
      const clean = String(text ?? '').trim().slice(0, 8000);
      if (scope === 'global') {
        if (clean) settings.customInstructions.global[id] = clean;
        else delete settings.customInstructions.global[id];
      } else if (scope === 'project') {
        if (!scopeId) throw new Error('scopeId is required for project scope.');
        const bucket = { ...(settings.customInstructions.projects[scopeId] || {}) };
        if (clean) bucket[id] = clean;
        else delete bucket[id];
        settings.customInstructions.projects[scopeId] = bucket;
      } else if (scope === 'thread') {
        if (!scopeId) throw new Error('scopeId is required for thread scope.');
        const bucket = { ...(settings.customInstructions.threads[scopeId] || {}) };
        if (clean) bucket[id] = clean;
        else delete bucket[id];
        settings.customInstructions.threads[scopeId] = bucket;
      } else throw new Error(`Invalid scope "${scope}".`);
      if (persist) await saveSettings();
      return resolveInstructions(id, { projectId: scope === 'project' ? scopeId : null, threadId: scope === 'thread' ? scopeId : null });
    },
    // Dynamic skill packing: selects ONLY relevant, enabled, compatible skills
    // within context byte & count budgets and explains every decision.
    async selectSkillsForTask({
      task = '',
      projectId = null,
      threadId = null,
      explicitSkills = [],
      excludedSkills = [],
      enabledAdapters = null,
      requiredCapabilities = [],
      maxSkills = 5,
      maxContextBytes = 24_000
    } = {}) {
      const all = await this.list({ projectId, threadId, includeBody: true });
      const byId = new Map(all.map(s => [s.id, s]));
      const explicitSet = new Set(Array.isArray(explicitSkills) ? explicitSkills : []);
      const excludedSet = new Set(Array.isArray(excludedSkills) ? excludedSkills : []);
      const adapterSet = Array.isArray(enabledAdapters) ? new Set(enabledAdapters) : null;
      const capSet = new Set(Array.isArray(requiredCapabilities) ? requiredCapabilities : []);
      const taskLower = String(task || '').toLowerCase();

      const scored = [];
      const skipped = [];

      for (const skill of all) {
        if (excludedSet.has(skill.id)) { skipped.push({ id: skill.id, reason: 'excluded-by-user' }); continue; }
        const forced = explicitSet.has(skill.id);
        if (!forced) {
          if (skill.deprecated) { skipped.push({ id: skill.id, reason: 'deprecated' }); continue; }
          if (!skill.enabled) { skipped.push({ id: skill.id, reason: `disabled-in-${skill.enabledSource}` }); continue; }
          if (adapterSet && skill.adapterId && !adapterSet.has(skill.adapterId)) {
            skipped.push({ id: skill.id, reason: `adapter-disabled:${skill.adapterId}` });
            continue;
          }
        }
        let score = 0;
        const reasons = [];
        let source = 'intent';
        if (forced) { score += 1000; reasons.push('explicitly selected by user'); source = 'user'; }
        for (const cap of skill.requiredCapabilities) {
          if (capSet.has(cap)) { score += 20; reasons.push(`matches capability "${cap}"`); if (!forced) source = 'capability'; }
        }
        for (const trigger of skill.triggers) {
          const t = String(trigger || '').toLowerCase();
          if (t && taskLower.includes(t)) { score += 10; reasons.push(`matched trigger "${trigger}"`); }
        }
        if (!forced && skill.enabledSource === 'thread' && skill.enabled) {
          score += 5;
          reasons.push('enabled in thread scope');
          if (source === 'intent') source = 'thread';
        }
        if (score > 0) scored.push({ skill, score, reasons, source });
        else skipped.push({ id: skill.id, reason: 'not-relevant-to-task' });
      }

      scored.sort((a, b) => b.score - a.score || a.skill.id.localeCompare(b.skill.id));

      const selected = [];
      const selectedIds = new Set();
      let totalBytes = 0;

      const tryAdd = (skill, { source, score, reasons }) => {
        if (selectedIds.has(skill.id)) return;
        if (selected.length >= maxSkills && source !== 'user') {
          skipped.push({ id: skill.id, reason: 'max-skills-budget' });
          return;
        }
        const combined = skill.customInstructions
          ? `${skill.body.trim()}\n\n### Custom Instructions (${skill.customInstructionsSource || 'global'})\n${skill.customInstructions}`
          : skill.body.trim();
        const bytes = Buffer.byteLength(combined, 'utf8');
        if (totalBytes + bytes > maxContextBytes && source !== 'user') {
          skipped.push({ id: skill.id, reason: 'context-byte-budget' });
          return;
        }
        selectedIds.add(skill.id);
        totalBytes += bytes;
        selected.push({
          id: skill.id,
          name: skill.name,
          version: skill.version,
          adapterId: skill.adapterId,
          source,
          score,
          reason: reasons.join('; '),
          bytes,
          instructions: combined
        });
      };

      const expandDeps = (skill, visiting = new Set()) => {
        if (visiting.has(skill.id)) return;
        visiting.add(skill.id);
        for (const depId of skill.dependencies || []) {
          const dep = byId.get(depId);
          if (!dep || excludedSet.has(depId)) continue;
          expandDeps(dep, visiting);
          tryAdd(dep, { source: 'dependency', score: 1, reasons: [`required dependency of "${skill.id}"`] });
        }
      };

      for (const candidate of scored) {
        expandDeps(candidate.skill);
        tryAdd(candidate.skill, candidate);
      }

      const result = {
        selected,
        skipped,
        totalBytes,
        budgetBytes: maxContextBytes,
        summary: selected.map(s => `${s.id} (${s.source}: ${s.reason})`)
      };
      pushLog({ task: String(task || '').slice(0, 160), projectId, threadId, selected: selected.map(s => s.id), totalBytes });
      return result;
    }
  };
}

export { DEFAULT_CONFIG_DIR };
