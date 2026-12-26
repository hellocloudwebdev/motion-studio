import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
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

function validateModelUrlAllowQuery(rawUrl, label = 'Model URL') {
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
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new Error(label + ' must use https:// (http:// is allowed only for localhost/127.0.0.1/[::1]).');
  }
  return parsed.toString();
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
  signal,
  timeoutMs = 300_000,
  onFilmcraftTtsDownload = null
} = {}) {
  const id = assertValidModelId(modelId);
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
    state.installed[id] = { downloadedAt: new Date().toISOString(), source: 'filmcraft-cli' };
    await saveModelState(state, { configDir });
    return { ok: true, id, status: 'installed', result };
  }

  const effectiveUrl = validateModelUrlAllowQuery(overrideUrl || entry.downloadUrl, 'Model downloadUrl');
  if (!effectiveUrl) {
    throw new Error('This catalog entry links to a model repository (' + entry.sourceUrl + '). Supply a direct HTTPS file URL (e.g. .safetensors/.onnx/.gguf) to download it directly into Motion Studio.');
  }

  const targetDir = path.resolve(modelsDir, id);
  const rel = path.relative(path.resolve(modelsDir), targetDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Model path escaped modelsDir.');
  await mkdir(targetDir, { recursive: true, mode: 0o700 });

  const urlObj = new URL(effectiveUrl);
  const rawBase = path.basename(urlObj.pathname) || 'model.bin';
  const safeFile = rawBase.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'model.bin';
  const dest = path.join(targetDir, safeFile);
  const tmp = dest + '.tmp-' + process.pid + '-' + Date.now();

  try {
    const response = await fetchImpl(effectiveUrl, {
      method: 'GET',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('Model download returned HTTP ' + response.status + '.');
    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > MAX_DOWNLOAD_BYTES) throw new Error('Model file exceeds the 2 GiB safety limit.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) throw new Error('Downloaded model file is empty.');
    if (bytes.length > MAX_DOWNLOAD_BYTES) throw new Error('Model file exceeds the 2 GiB safety limit.');
    await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
    await rename(tmp, dest);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    state.installed[id] = { localPath: dest, byteSize: bytes.length, sha256, sourceUrl: effectiveUrl, downloadedAt: new Date().toISOString() };
    await saveModelState(state, { configDir });
    return { ok: true, id, status: 'installed', localPath: dest, byteSize: bytes.length, sha256 };
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function removeModel(modelId, { configDir = DEFAULT_CONFIG_DIR(), modelsDir = DEFAULT_MODELS_DIR(), removeCustomEntry = false } = {}) {
  const id = assertValidModelId(modelId);
  const state = await loadModelState({ configDir });
  const targetDir = path.resolve(modelsDir, id);
  const rel = path.relative(path.resolve(modelsDir), targetDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Model path escaped modelsDir.');
  await rm(targetDir, { recursive: true, force: true });
  delete state.installed[id];
  if (removeCustomEntry) state.customModels = state.customModels.filter(m => m.id !== id);
  await saveModelState(state, { configDir });
  return { ok: true, id, removed: true };
}
