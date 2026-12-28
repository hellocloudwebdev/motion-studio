import { createHash, randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateProviderUrl } from './provider-config.mjs';

// Opt-in local audio/music/voice model catalog manager.
// Nothing here downloads automatically during install — every model (including
// FilmCraft's optional 335 MB Kokoro-82M voice pack) is strictly user-initiated
// from Settings -> Models. Downloaded files live under modelsDir
// (default ~/.motion-studio-models) and are never executed.

const DEFAULT_CONFIG_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');
const DEFAULT_MODELS_DIR = () => path.join(os.homedir(), '.motion-studio-models');
const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const CATEGORIES = new Set(['music', 'sfx', 'voice']);
const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB safety cap
const activeDownloads = new Set();
const stateWriteQueues = new Map();

async function updateModelState(configDir, updater) {
  const key = path.resolve(configDir);
  const prior = stateWriteQueues.get(key) || Promise.resolve();
  const next = prior.catch(() => {}).then(async () => {
    const current = await loadModelState({ configDir });
    const updated = await updater(current);
    await saveModelState(updated || current, { configDir });
    return updated || current;
  });
  stateWriteQueues.set(key, next);
  try { return await next; }
  finally { if (stateWriteQueues.get(key) === next) stateWriteQueues.delete(key); }
}

export const DEFAULT_MODEL_CATALOG = [
  {
    id: 'local-synth-builtin',
    name: 'Motion Studio Local Synth',
    category: 'sfx',
    usage: 'Fast procedural SFX & ambient chord beds (no download, CPU only)',
    sizeLabel: '0 MB (built-in)',
    vramHint: 'None (CPU)',
    license: 'MIT (Motion Studio)',
    downloadKind: 'builtin',
    sourceUrl: null,
    downloadUrl: null,
    installedByDefault: true,
    builtin: true
  },
  {
    id: 'musicgen-small',
    name: 'Meta MusicGen Small (~300M)',
    category: 'music',
    usage: 'Short instrumental background tracks & fast local loops',
    sizeLabel: '~1.2–2.3 GB weights',
    vramHint: '< 4 GB VRAM (or slow CPU)',
    license: 'MIT (code) / check Hugging Face card for weights',
    downloadKind: 'external-repo',
    sourceUrl: 'https://huggingface.co/facebook/musicgen-small',
    downloadUrl: null,
    installedByDefault: false,
    builtin: true
  },
  {
    id: 'musicgen-medium',
    name: 'Meta MusicGen Medium (~1.5B)',
    category: 'music',
    usage: 'Richer multi-instrument scores for ads and longer explainers',
    sizeLabel: '~6 GB weights',
    vramHint: '~8 GB VRAM',
    license: 'Check Hugging Face model card before commercial use',
    downloadKind: 'external-repo',
    sourceUrl: 'https://huggingface.co/facebook/musicgen-medium',
    downloadUrl: null,
    installedByDefault: false,
    builtin: true
  },
  {
    id: 'ace-step-1-5',
    name: 'ACE-Step 1.5 (Music Foundation)',
    category: 'music',
    usage: 'Full-length tracks, vocals & structured songs on consumer hardware',
    sizeLabel: 'Varies by variant (check repo)',
    vramHint: '< 4 GB (base) to 12 GB+ (XL)',
    license: 'Check Hugging Face model card terms',
    downloadKind: 'external-repo',
    sourceUrl: 'https://huggingface.co/ACE-Music/Ace-Step1.5',
    downloadUrl: null,
    installedByDefault: false,
    builtin: true
  },
  {
    id: 'stable-audio-open-1-0',
    name: 'Stable Audio Open 1.0 (~1.1B)',
    category: 'sfx',
    usage: 'Sound effects, percussion loops, ambience & isolated stems',
    sizeLabel: '~4.5 GB weights',
    vramHint: '8–12 GB VRAM',
    license: 'Non-Commercial (Stability AI Community/Research)',
    downloadKind: 'external-repo',
    sourceUrl: 'https://huggingface.co/stabilityai/stable-audio-open-1.0',
    downloadUrl: null,
    installedByDefault: false,
    builtin: true
  },
  {
    id: 'kokoro-82m-filmcraft',
    name: 'FilmCraft Kokoro-82M Neural Voices',
    category: 'voice',
    usage: 'Optional offline narration inside FilmCraft (not installed by default)',
    sizeLabel: '335 MB',
    vramHint: 'CPU / low RAM',
    license: 'Apache-2.0 (Kokoro-82M) + BSD (CMUdict)',
    downloadKind: 'filmcraft-tts',
    sourceUrl: 'https://huggingface.co/hexgrad/Kokoro-82M',
    downloadUrl: null,
    installedByDefault: false,
    builtin: true
  }
];

function stateFilePath(configDir = DEFAULT_CONFIG_DIR()) {
  return path.join(configDir, 'models.json');
}

export function assertValidModelId(id) {
  if (typeof id !== 'string' || !MODEL_ID_PATTERN.test(id)) {
    throw new Error('Model id must match /^[a-z0-9][a-z0-9_-]{1,63}$/.');
  }
  return id;
}

const LOOPBACK_HOSTS = new Set(['localhost', 'localhost.', '127.0.0.1', '[::1]', '::1']);

function isLoopbackHost(host) { return LOOPBACK_HOSTS.has(String(host || '').toLowerCase()); }

function validateModelUrlAllowQuery(rawUrl, label = 'Model URL', { allowLoopbackHttp = true } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  let parsed;
  try { parsed = new URL(rawUrl.trim()); }
  catch { throw new Error(label + ' must be a valid HTTP(S) URL.'); }
  if (parsed.username || parsed.password) throw new Error(label + ' must not contain embedded credentials.');
  if (parsed.hash) throw new Error(label + ' must not contain hash fragments.');
  const host = parsed.hostname.toLowerCase();
  if (host.startsWith('169.254.') || host === 'metadata.google.internal') {
    throw new Error(label + ' cannot target link-local metadata endpoints.');
  }
  const loopback = isLoopbackHost(host);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback && allowLoopbackHttp)) {
    throw new Error(label + ' must use https:// (http:// is allowed only for localhost/127.0.0.1/[::1]).');
  }
  return parsed.toString();
}

// Converts the dotted or hex form of an IPv4-mapped IPv6 suffix (e.g. "127.0.0.1" or "7f00:1") to dotted IPv4.
function ipv4FromMappedSuffix(suffix) {
  const lower = String(suffix || '').trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes('.')) return lower;
  const groups = lower.split(':');
  if (groups.length !== 2) return null;
  if (!/^[0-9a-f]{1,4}$/.test(groups[0]) || !/^[0-9a-f]{1,4}$/.test(groups[1])) return null;
  const hi = parseInt(groups[0], 16), lo = parseInt(groups[1], 16);
  return [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255].join('.');
}

// Returns true for private, loopback, link-local, CGNAT, multicast, and otherwise non-public addresses.
function isDisallowedDownloadAddress(address) {
  let addr = String(address || '').trim().toLowerCase();
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  if (!addr) return true;
  if (addr.includes(':')) {
    // IPv6 transition forms that can embed an arbitrary IPv4 address (mapped, compatible, NAT64).
    const mappedPrefix = /^(?:::ffff:|::ffff:0:|64:ff9b(?:-1)?::)/.exec(addr);
    if (mappedPrefix) {
      const mapped = ipv4FromMappedSuffix(addr.slice(mappedPrefix[0].length));
      if (!mapped) return true;
      addr = mapped;
    } else if (addr.startsWith('::')) {
      return true; // unspecified, loopback, or IPv4-compatible ::/96
    } else {
      if (/^f[cd][0-9a-f]{0,2}:/.test(addr)) return true; // unique local fc00::/7
      if (/^fe[89ab][0-9a-f]?:/.test(addr)) return true; // link-local fe80::/10
      if (/^ff[0-9a-f]{0,2}:/.test(addr)) return true; // multicast
      if (/^2001:db8:/.test(addr)) return true; // documentation
      return false;
    }
  }
  // The IPv6 branch above may have unwrapped an IPv4-mapped address; validate it as IPv4.
  const parts = addr.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // multicast / reserved / broadcast
  return false;
}

// Refuses hostnames that resolve to private or link-local addresses (SSRF guard).
// Explicit loopback URLs stay allowed for local model servers and test fixtures.
async function assertPublicDownloadHost(urlString, { lookupImpl = dnsLookup, label = 'Model download URL' } = {}) {
  const parsed = new URL(urlString);
  const host = parsed.hostname.toLowerCase();
  if (isLoopbackHost(host)) return;
  const hostForLookup = host.replace(/^\[|\]$/g, '');
  let records;
  try {
    records = await lookupImpl(hostForLookup, { all: true, verbatim: true });
  } catch {
    throw new Error(`${label} host "${host}" could not be resolved.`);
  }
  const list = Array.isArray(records) ? records : [records];
  if (!list.length) throw new Error(`${label} host "${host}" could not be resolved.`);
  for (const record of list) {
    const address = typeof record === 'string' ? record : record?.address;
    if (isDisallowedDownloadAddress(address)) {
      throw new Error(`${label} host "${host}" resolves to a private or link-local address (${address}).`);
    }
  }
}

export async function loadModelState({ configDir = DEFAULT_CONFIG_DIR() } = {}) {
  try {
    const raw = await readFile(stateFilePath(configDir), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      schemaVersion: '1.0',
      customModels: Array.isArray(parsed?.customModels) ? parsed.customModels : [],
      installed: parsed?.installed && typeof parsed.installed === 'object' ? parsed.installed : {}
    };
  } catch (error) {
    if (error.code === 'ENOENT') return { schemaVersion: '1.0', customModels: [], installed: {} };
    throw error;
  }
}

async function saveModelState(state, { configDir = DEFAULT_CONFIG_DIR() } = {}) {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const target = stateFilePath(configDir);
  const tmp = target + '.tmp-' + process.pid + '-' + Date.now();
  await writeFile(tmp, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, target);
  await chmod(target, 0o600).catch(() => {});
}

export async function listModels({ configDir = DEFAULT_CONFIG_DIR(), modelsDir = DEFAULT_MODELS_DIR(), filmcraftVoiceStatus = null } = {}) {
  const state = await loadModelState({ configDir });
  const all = [...DEFAULT_MODEL_CATALOG, ...state.customModels];
  const models = [];
  for (const entry of all) {
    const rec = state.installed[entry.id] || null;
    let installed = entry.downloadKind === 'builtin';
    let localPath = null;
    let byteSize = rec?.byteSize ?? null;
    if (entry.downloadKind === 'filmcraft-tts' && filmcraftVoiceStatus !== null) {
      installed = Boolean(filmcraftVoiceStatus.installed);
    } else if (rec?.localPath) {
      try {
        const info = await stat(rec.localPath);
        if (info.isFile() && info.size > 0) {
          installed = true;
          localPath = rec.localPath;
          byteSize = info.size;
        }
      } catch {
        installed = false;
      }
    }
    models.push({
      ...entry,
      installed,
      localPath,
      byteSize,
      sha256: rec?.sha256 ?? null,
      downloadedAt: rec?.downloadedAt ?? null
    });
  }
  return { schemaVersion: '1.0', modelsDir, models };
}

export async function addCustomModel(input, { configDir = DEFAULT_CONFIG_DIR() } = {}) {
  if (!input || typeof input !== 'object') throw new Error('Custom model payload must be an object.');
  const id = assertValidModelId(String(input.id || '').trim().toLowerCase());
  if (DEFAULT_MODEL_CATALOG.some(m => m.id === id)) throw new Error('Model id "' + id + '" is already used by a built-in catalog entry.');
  const name = String(input.name || '').trim();
  if (!name || name.length > 120) throw new Error('Model name must contain 1-120 characters.');
  const category = String(input.category || 'music').trim().toLowerCase();
  if (!CATEGORIES.has(category)) throw new Error('Model category must be music, sfx, or voice.');
  const usage = String(input.usage || 'Custom user-configured model').trim().slice(0, 240);
  const license = String(input.license || 'Verify provider/model license before commercial use').trim().slice(0, 200);
  const sizeLabel = String(input.sizeLabel || 'Custom').trim().slice(0, 80);
  const vramHint = String(input.vramHint || 'Check model documentation').trim().slice(0, 80);
  const sourceUrl = input.sourceUrl ? validateProviderUrl(input.sourceUrl, { label: 'sourceUrl', allowEmpty: true }) : null;
  const downloadUrl = input.downloadUrl ? validateModelUrlAllowQuery(input.downloadUrl, 'downloadUrl') : null;
  if (!downloadUrl && !sourceUrl) throw new Error('Provide at least one HTTPS downloadUrl or sourceUrl.');

  const state = await loadModelState({ configDir });
  const entry = {
    id, name, category, usage, sizeLabel, vramHint, license,
    downloadKind: downloadUrl ? 'direct-url' : 'external-repo',
    sourceUrl: sourceUrl || downloadUrl,
    downloadUrl,
    installedByDefault: false,
    builtin: false
  };
  state.customModels = [...state.customModels.filter(m => m.id !== id), entry];
  await saveModelState(state, { configDir });
  return entry;
}

export async function downloadModel(modelId, {
  downloadUrl: overrideUrl = null,
  configDir = DEFAULT_CONFIG_DIR(),
  modelsDir = DEFAULT_MODELS_DIR(),
  fetchImpl = fetch,
  lookupImpl = dnsLookup,
  signal,
  timeoutMs = 300_000,
  maxRedirects = 5,
  maxBytes = MAX_DOWNLOAD_BYTES,
  onFilmcraftTtsDownload = null
} = {}) {
  const id = assertValidModelId(modelId);
  const lockKey = path.resolve(modelsDir, id);
  if (activeDownloads.has(lockKey)) {
    throw new Error('A download is already in progress for model: ' + id);
  }
  activeDownloads.add(lockKey);
  try {
    return await downloadModelLocked(id, {
      downloadUrl: overrideUrl, configDir, modelsDir, fetchImpl, lookupImpl, signal, timeoutMs, maxRedirects, maxBytes, onFilmcraftTtsDownload
    });
  } finally {
    activeDownloads.delete(lockKey);
  }
}

async function downloadModelLocked(id, {
  downloadUrl: overrideUrl = null,
  configDir,
  modelsDir,
  fetchImpl,
  lookupImpl,
  signal,
  timeoutMs,
  maxRedirects,
  maxBytes,
  onFilmcraftTtsDownload
}) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error('maxBytes must be a positive number.');
  const sizeLimitLabel = maxBytes === MAX_DOWNLOAD_BYTES ? '2 GiB safety limit' : 'configured download size limit';
  const state = await loadModelState({ configDir });
  const entry = [...DEFAULT_MODEL_CATALOG, ...state.customModels].find(m => m.id === id);
  if (!entry) throw new Error('Unknown model id: ' + id);
  if (entry.downloadKind === 'builtin') {
    return { ok: true, id, status: 'already-available', message: 'Built-in local synthesizer requires no download.' };
  }
  if (entry.downloadKind === 'filmcraft-tts') {
    if (typeof onFilmcraftTtsDownload !== 'function') {
      throw new Error('FilmCraft Kokoro-82M download requires FilmCraft CLI integration (not configured in this runtime call).');
    }
    const result = await onFilmcraftTtsDownload();
    await updateModelState(configDir, cur => {
      cur.installed[id] = { downloadedAt: new Date().toISOString(), source: 'filmcraft-cli' };
      return cur;
    });
    return { ok: true, id, status: 'installed', result };
  }

  const effectiveUrl = validateModelUrlAllowQuery(overrideUrl || entry.downloadUrl, 'Model downloadUrl');
  if (!effectiveUrl) {
    throw new Error('This catalog entry links to a model repository (' + entry.sourceUrl + '). Supply a direct HTTPS file URL (e.g. .safetensors/.onnx/.gguf) to download it directly into Motion Studio.');
  }
  const initialLoopbackHttp = new URL(effectiveUrl).protocol === 'http:';

  const targetDir = path.resolve(modelsDir, id);
  const rel = path.relative(path.resolve(modelsDir), targetDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Model path escaped modelsDir.');
  await mkdir(targetDir, { recursive: true, mode: 0o700 });

  const urlObj = new URL(effectiveUrl);
  const rawBase = path.basename(urlObj.pathname) || 'model.bin';
  const safeFile = rawBase.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'model.bin';
  const dest = path.join(targetDir, safeFile);
  const destRel = path.relative(targetDir, dest);
  if (!destRel || destRel.startsWith('..') || path.isAbsolute(destRel)) throw new Error('Model path escaped model directory.');
  const tmp = dest + '.tmp-' + process.pid + '-' + Date.now() + '-' + randomBytes(6).toString('hex');
  const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);

  let tmpCreated = false;
  try {
    // Follow redirects manually so every hop is re-validated for scheme, credentials, and private-IP targets.
    let response = null;
    let finalUrl = effectiveUrl;
    let currentUrl = effectiveUrl;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      await assertPublicDownloadHost(currentUrl, { lookupImpl });
      response = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'application/octet-stream, */*' },
        signal: requestSignal
      });
      const status = Number(response?.status) || 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers?.get?.('location');
        await response.body?.cancel?.().catch?.(() => {});
        if (!location) throw new Error('Model download redirect was missing a Location header.');
        if (hop === maxRedirects) throw new Error('Model download exceeded the redirect limit.');
        const nextRaw = new URL(location, currentUrl).toString();
        const nextUrl = validateModelUrlAllowQuery(nextRaw, 'Model download redirect URL', { allowLoopbackHttp: initialLoopbackHttp });
        if (!nextUrl) throw new Error('Model download redirect URL is invalid.');
        currentUrl = nextUrl;
        finalUrl = nextUrl;
        continue;
      }
      break;
    }
    if (!response) throw new Error('Model download did not return a response.');
    if (!response.ok) {
      await response.body?.cancel?.().catch?.(() => {});
      throw new Error('Model download returned HTTP ' + response.status + '.');
    }
    const contentLength = Number(response.headers?.get?.('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body?.cancel?.().catch?.(() => {});
      throw new Error('Model file exceeds the ' + sizeLimitLabel + '.');
    }

    const hash = createHash('sha256');
    const handle = await open(tmp, 'wx', 0o600);
    tmpCreated = true;
    let total = 0;
    const absorb = async chunk => {
      if (!chunk || !chunk.length) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) throw new Error('Model file exceeds the ' + sizeLimitLabel + '.');
      hash.update(buf);
      await handle.write(buf);
    };
    try {
      const reader = typeof response.body?.getReader === 'function' ? response.body.getReader() : null;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          try { await absorb(value); }
          catch (err) { await reader.cancel().catch(() => {}); throw err; }
        }
      } else if (response.body && typeof response.body[Symbol.asyncIterator] === 'function') {
        for await (const chunk of response.body) await absorb(chunk);
      } else {
        await absorb(Buffer.from(await response.arrayBuffer()));
      }
      if (total === 0) throw new Error('Downloaded model file is empty.');
      await handle.sync().catch(() => {});
    } finally {
      await handle.close().catch(() => {});
    }

    await rename(tmp, dest);
    tmpCreated = false;
    const sha256 = hash.digest('hex');
    await updateModelState(configDir, cur => {
      cur.installed[id] = { localPath: dest, byteSize: total, sha256, sourceUrl: finalUrl, downloadedAt: new Date().toISOString() };
      return cur;
    });
    return { ok: true, id, status: 'installed', localPath: dest, byteSize: total, sha256 };
  } finally {
    if (tmpCreated) await rm(tmp, { force: true }).catch(() => {});
  }
}

export async function removeModel(modelId, { configDir = DEFAULT_CONFIG_DIR(), modelsDir = DEFAULT_MODELS_DIR(), removeCustomEntry = false } = {}) {
  const id = assertValidModelId(modelId);
  const lockKey = path.resolve(modelsDir, id);
  if (activeDownloads.has(lockKey)) {
    throw new Error('Cannot remove model while a download is in progress: ' + id);
  }
  const targetDir = path.resolve(modelsDir, id);
  const rel = path.relative(path.resolve(modelsDir), targetDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Model path escaped modelsDir.');
  await rm(targetDir, { recursive: true, force: true });
  await updateModelState(configDir, cur => {
    delete cur.installed[id];
    if (removeCustomEntry) cur.customModels = cur.customModels.filter(m => m.id !== id);
    return cur;
  });
  return { ok: true, id, removed: true };
}
