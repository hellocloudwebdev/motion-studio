import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveScopedConfig, validateAdapterManifest } from '../../core/src/contracts.mjs';
import { BUILTIN_ADAPTER_MANIFESTS, EXTENSION_CATALOG, defineAdapter } from '../../adapter-sdk/src/index.mjs';

const DEFAULT_CONFIG_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');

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

function emptySettings() {
  return {
    schemaVersion: '1.0.0',
    global: {},
    projects: {},
    threads: {},
    configs: {}
  };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function createAdapterRegistry({
  configDir = null,
  platform = process.platform,
  includeBuiltins = true,
  healthProbes = {},
  onChange = () => {}
} = {}) {
  const settingsFile = configDir ? path.join(configDir, 'adapters.json') : null;
  const adapters = new Map();
  const healthCache = new Map();
  let settings = emptySettings();

  function emitChange(event) {
    try { onChange(event); } catch { /* observers never break registry operations */ }
  }

  function registerEntry(entry, { overwrite = false } = {}) {
    const manifest = entry?.manifest ? entry.manifest : entry;
    const validation = validateAdapterManifest(manifest);
    if (!validation.valid) {
      const err = new Error('Adapter manifest invalid: ' + validation.issues.map(i => `${i.path}: ${i.message}`).join('; '));
      err.code = 'INVALID_ADAPTER_MANIFEST';
      err.issues = validation.issues;
      throw err;
    }
    if (adapters.has(manifest.id) && !overwrite) {
      const err = new Error(`Adapter already registered: ${manifest.id}`);
      err.code = 'DUPLICATE_ADAPTER';
      throw err;
    }
    const normalized = entry?.manifest
      ? entry
      : defineAdapter(manifest, null);
    adapters.set(manifest.id, normalized);
    emitChange({ type: 'registered', id: manifest.id });
    return normalized;
  }

  if (includeBuiltins) {
    for (const manifest of BUILTIN_ADAPTER_MANIFESTS) {
      registerEntry({ manifest: structuredClone(manifest), implementation: null, healthCheck: null });
    }
  }

  function enabledMapFor({ projectId = null, threadId = null } = {}) {
    const defaults = {};
    for (const [id, entry] of adapters) {
      defaults[id] = entry.manifest.defaultEnabled !== false;
    }
    const globalLayer = { ...defaults, ...(settings.global || {}) };
    const projectLayer = projectId && isPlainObject(settings.projects?.[projectId]) ? settings.projects[projectId] : {};
    const threadLayer = threadId && isPlainObject(settings.threads?.[threadId]) ? settings.threads[threadId] : {};
    return resolveScopedConfig({ global: globalLayer, project: projectLayer, thread: threadLayer });
  }

  function deriveStatus(entry, enabled, health) {
    const platforms = entry.manifest.platforms;
    if (Array.isArray(platforms) && !platforms.includes(platform)) return 'incompatible';
    if (!enabled) return 'disabled';
    if (health) {
      if (health.missingDependency) return 'missing-dependency';
      if (health.incompatible) return 'incompatible';
      if (health.healthy === false) return 'error';
    }
    return 'enabled';
  }

  function serializeAdapter(entry, { projectId = null, threadId = null, enabledMap = null } = {}) {
    const map = enabledMap || enabledMapFor({ projectId, threadId });
    const enabled = map.resolved[entry.manifest.id] !== false;
    const enabledSource = map.sources[entry.manifest.id] || 'global';
    const health = healthCache.get(entry.manifest.id) || null;
    const status = deriveStatus(entry, enabled, health);
    return {
      ...structuredClone(entry.manifest),
      enabled,
      enabledSource,
      status,
      hasExecutableImpl: Boolean(entry.implementation),
      health,
      config: isPlainObject(settings.configs?.[entry.manifest.id]) ? structuredClone(settings.configs[entry.manifest.id]) : {}
    };
  }

  async function loadSettings() {
    if (!settingsFile) return settings;
    try {
      const parsed = JSON.parse(await readFile(settingsFile, 'utf8'));
      if (isPlainObject(parsed)) {
        settings = {
          schemaVersion: '1.0.0',
          global: isPlainObject(parsed.global) ? parsed.global : {},
          projects: isPlainObject(parsed.projects) ? parsed.projects : {},
          threads: isPlainObject(parsed.threads) ? parsed.threads : {},
          configs: isPlainObject(parsed.configs) ? parsed.configs : {}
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

  async function checkHealth(id) {
    const entry = adapters.get(id);
    if (!entry) throw new Error(`Unknown adapter: ${id}`);
    const probe = typeof healthProbes[id] === 'function'
      ? healthProbes[id]
      : (typeof entry.healthCheck === 'function' ? entry.healthCheck : null);
    let result;
    if (!probe) {
      result = {
        healthy: null,
        checkedAt: new Date().toISOString(),
        details: 'No live health probe registered for this adapter in the current process.'
      };
    } else {
      try {
        const raw = await probe(entry.manifest);
        result = {
          healthy: raw?.healthy !== false && !raw?.missingDependency && !raw?.incompatible,
          missingDependency: Boolean(raw?.missingDependency),
          incompatible: Boolean(raw?.incompatible),
          version: raw?.version ?? entry.manifest.version,
          details: raw?.details ?? null,
          checkedAt: new Date().toISOString()
        };
      } catch (err) {
        result = {
          healthy: false,
          missingDependency: false,
          incompatible: false,
          details: err?.message || String(err),
          checkedAt: new Date().toISOString()
        };
      }
    }
    healthCache.set(id, result);
    emitChange({ type: 'health', id, health: result });
    return result;
  }

  return {
    register: registerEntry,
    unregister(id) {
      const existed = adapters.delete(id);
      healthCache.delete(id);
      if (existed) emitChange({ type: 'unregistered', id });
      return existed;
    },
    async loadSettings() { return loadSettings(); },
    async saveSettings() { return saveSettings(); },
    list({ projectId = null, threadId = null, category = null, onlyEnabled = false } = {}) {
      const enabledMap = enabledMapFor({ projectId, threadId });
      let items = [...adapters.values()]
        .map(entry => serializeAdapter(entry, { projectId, threadId, enabledMap }))
        .sort((a, b) => a.id.localeCompare(b.id));
      if (category) items = items.filter(a => a.category === category);
      if (onlyEnabled) items = items.filter(a => a.status === 'enabled');
      return items;
    },
    listExtensionCatalog() {
      return structuredClone(EXTENSION_CATALOG);
    },
    get(id, scopeOpts = {}) {
      const entry = adapters.get(id);
      return entry ? serializeAdapter(entry, scopeOpts) : null;
    },
    async setEnabled(id, enabled, { scope = 'global', scopeId = null, persist = true } = {}) {
      if (!adapters.has(id)) throw new Error(`Unknown adapter: ${id}`);
      if (typeof enabled !== 'boolean') throw new Error('enabled must be boolean.');
      if (scope === 'global') {
        settings.global[id] = enabled;
      } else if (scope === 'project') {
        if (!scopeId || typeof scopeId !== 'string') throw new Error('scopeId is required for project scope.');
        settings.projects[scopeId] = { ...(settings.projects[scopeId] || {}), [id]: enabled };
      } else if (scope === 'thread') {
        if (!scopeId || typeof scopeId !== 'string') throw new Error('scopeId is required for thread scope.');
        settings.threads[scopeId] = { ...(settings.threads[scopeId] || {}), [id]: enabled };
      } else {
        throw new Error(`Invalid scope "${scope}". Expected global, project, or thread.`);
      }
      if (persist) await saveSettings();
      emitChange({ type: 'toggled', id, enabled, scope, scopeId });
      return serializeAdapter(adapters.get(id), {
        projectId: scope === 'project' ? scopeId : null,
        threadId: scope === 'thread' ? scopeId : null
      });
    },
    async clearOverride(id, { scope, scopeId, persist = true } = {}) {
      const bucket = scope === 'project' ? settings.projects[scopeId] : scope === 'thread' ? settings.threads[scopeId] : settings.global;
      if (bucket && id in bucket) {
        delete bucket[id];
        if (persist) await saveSettings();
      }
      return this.get(id, { projectId: scope === 'project' ? scopeId : null, threadId: scope === 'thread' ? scopeId : null });
    },
    async setConfig(id, config, { persist = true } = {}) {
      if (!adapters.has(id)) throw new Error(`Unknown adapter: ${id}`);
      if (!isPlainObject(config)) throw new Error('Adapter config must be a plain object.');
      settings.configs[id] = structuredClone(config);
      if (persist) await saveSettings();
      emitChange({ type: 'config', id });
      return this.get(id);
    },
    checkHealth,
    async checkAllHealth() {
      const results = {};
      for (const id of adapters.keys()) {
        results[id] = await checkHealth(id);
      }
      return results;
    },
    findByCapability(capability, scopeOpts = {}) {
      return this.list({ ...scopeOpts, onlyEnabled: true }).filter(a => a.capabilities.includes(capability));
    },
    listCapabilities(scopeOpts = {}) {
      const map = {};
      for (const adapter of this.list({ ...scopeOpts, onlyEnabled: true })) {
        for (const cap of adapter.capabilities) {
          if (!map[cap]) map[cap] = [];
          map[cap].push(adapter.id);
        }
      }
      return map;
    },
    // Returns engine keys (e.g. ['hyperframes', 'blender', 'ffmpeg']) ready to
    // pass straight into routeScenes(project, { availableEngines }).
    resolveAvailableEngines(scopeOpts = {}) {
      return this.list({ ...scopeOpts, onlyEnabled: true })
        .map(a => a.engineKey || a.id)
        .filter(Boolean);
    },
    // Returns { [engineKey]: string[] } capability descriptors from the
    // registry so routeScenes() can consume adapter-registry as its source of
    // truth without adding a dependency to packages/core (TD-ARCH-03).
    resolveEngineCapabilities(scopeOpts = {}) {
      const map = {};
      for (const adapter of this.list({ ...scopeOpts, onlyEnabled: true })) {
        const key = adapter.engineKey || adapter.id;
        if (!key) continue;
        map[key] = Array.isArray(adapter.capabilities) ? [...adapter.capabilities] : [];
      }
      return map;
    },
    // Safe local manifest discovery (no symlink escape, requires manifest.json).
    async discoverFromDirectory(dirPath, { loadEntries = false } = {}) {
      const base = await realpath(dirPath);
      const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
      const discovered = [];
      const errors = [];
      for (const dirent of entries) {
        if (!dirent.isDirectory()) continue;
        const folder = path.join(base, dirent.name);
        const info = await lstat(folder).catch(() => null);
        if (!info || info.isSymbolicLink()) continue;
        const manifestFile = path.join(folder, 'manifest.json');
        const mInfo = await lstat(manifestFile).catch(() => null);
        if (!mInfo || !mInfo.isFile() || mInfo.isSymbolicLink()) continue;
        try {
          const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
          const check = validateAdapterManifest(manifest);
          if (!check.valid) {
            errors.push({ dir: dirent.name, issues: check.issues });
            continue;
          }
          let implementation = null;
          if (loadEntries && manifest.entry) {
            const entryPath = path.resolve(folder, manifest.entry);
            const rel = path.relative(folder, entryPath);
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
              errors.push({ dir: dirent.name, error: 'Adapter entry escapes its directory.' });
              continue;
            }
            const realEntry = await realpath(entryPath);
            const realRel = path.relative(folder, realEntry);
            if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
              errors.push({ dir: dirent.name, error: 'Resolved adapter entry escapes its directory.' });
              continue;
            }
            const mod = await import(pathToFileURL(realEntry).href);
            implementation = mod.default || mod.adapter || null;
          }
          registerEntry(defineAdapter(manifest, implementation), { overwrite: true });
          discovered.push(manifest.id);
        } catch (err) {
          errors.push({ dir: dirent.name, error: err?.message || String(err) });
        }
      }
      return { discovered, errors };
    }
  };
}

export { DEFAULT_CONFIG_DIR };
