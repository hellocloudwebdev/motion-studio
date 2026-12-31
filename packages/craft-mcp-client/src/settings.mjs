import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Persistent non-secret configuration for Storytold Craft engines (EffectCraft & FilmCraft)
// plus the unlimited-render agent watchdog policy. Stored atomically (mode 0600) in
// <configDir>/craft-settings.json. Env vars still win when explicitly set on launch.

export const DEFAULT_CRAFT_CONFIG_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');
const FILE_NAME = 'craft-settings.json';

export const EFFECTCRAFT_FORMATS = Object.freeze(['h264', 'hevc', 'av1', 'prores', 'webm', 'png', 'jpeg', 'tiff', 'exr', 'tga', 'gif', 'wav', 'aiff']);
export const EFFECTCRAFT_RESOLUTIONS = Object.freeze(['full', 'half', 'third', 'quarter']);
export const EFFECTCRAFT_QUALITIES = Object.freeze(['best', 'draft']);
export const EFFECTCRAFT_CHANNELS = Object.freeze(['rgb', 'rgba']);
export const EFFECTCRAFT_PROFILES = Object.freeze(['main', 'main10']);
export const EFFECTCRAFT_RATE_CONTROLS = Object.freeze(['bitrate', 'quality']);
export const EFFECTCRAFT_WEBM_CODECS = Object.freeze(['vp9', 'av1']);
export const EFFECTCRAFT_AUDIO_MODES = Object.freeze(['auto', 'on', 'off']);
export const EFFECTCRAFT_OPUS_APPS = Object.freeze(['audio', 'voice']);
export const EFFECTCRAFT_EXR_COMPRESSIONS = Object.freeze(['none', 'rle', 'zips', 'zip', 'piz', 'pxr24', 'b44', 'b44a', 'dwaa', 'dwab']);
export const EFFECTCRAFT_EXR_DEPTHS = Object.freeze(['half', 'float']);
export const EFFECTCRAFT_WHEN_CLOSED = Object.freeze(['error', 'launch', 'headless']);

export const FILMCRAFT_FORMATS = Object.freeze(['h264', 'hevc', 'prores', 'dnxhr', 'apv', 'mjpeg', 'mxf-op1a', 'mxf-opatom', 'png', 'tiff', 'bmp', 'gif', 'wav', 'aiff', 'aac', 'mp3']);
export const FILMCRAFT_RANGES = Object.freeze(['entire', 'inOut', 'workArea']);
export const FILMCRAFT_GPU_MODES = Object.freeze(['auto', 'off']);
export const CRAFT_MODES = Object.freeze(['headless', 'live']);
export const SCULTA_MODES = Object.freeze(['npx', 'binary', 'disabled']);
export const SCULTA_FORMATS = Object.freeze(['glb', 'gltf', 'step', '3mf', 'stl', 'obj', 'usdz']);
const SCULTA_PKG_RE = /^sculta-3d(?:@[0-9a-zA-Z._+-]+)?$/;

export function defaultCraftSettings() {
  return {
    schemaVersion: '1.0',
    effectcraft: {
      binaryPath: '',
      mode: 'headless',
      bridgePort: '',
      whenClosed: 'error',
      autosave: false,
      gpu: false,
      helpersEnabled: false,
      readRoots: [],
      writeRoots: [],
      allowMissing: false,
      allowMissingEffects: false,
      defaultFormat: 'h264',
      defaultQuality: 'best',
      defaultResolution: 'full',
      defaultChannels: 'rgb',
      defaultProfile: 'main',
      defaultRateControl: 'quality',
      defaultBitrateKbps: 0,
      defaultVideoQuality: 23,
      defaultKeyintFrames: 0,
      defaultWebmCodec: 'vp9',
      defaultAudioMode: 'auto',
      defaultAudioBitrateKbps: 192,
      defaultOpusApp: 'audio',
      defaultExrCompression: 'zip',
      defaultExrDepth: 'float'
    },
    filmcraft: {
      binaryPath: '',
      mode: 'headless',
      bridgePort: '',
      dataDir: '',
      gpuRendering: 'auto',
      readRoots: [],
      writeRoots: [],
      defaultFormat: 'h264',
      defaultPreset: '',
      defaultRange: 'entire',
      defaultScale: 1,
      defaultQuality: 85,
      noAudio: false,
      useQueue: false,
      // Policy-locked false per AGENTS.md ("Never pass --allow-offline").
      allowOffline: false
    },
    renderWatchdog: {
      // 0 = unlimited duration; agent inspects progress/logs via render.check_health.
      renderTimeoutMs: 0,
      progressHeartbeatSeconds: 10,
      stallWarningSeconds: 180,
      autoCancelOnTimeout: false
    },
    sculta: {
      // Opt-in optional hard-surface 3D CAD prop generator (official wrong-nebula/sculta, MIT).
      enabled: false,
      mode: 'npx',
      binaryPath: '',
      npmPackage: 'sculta-3d@0.6.0',
      rootDir: '',
      defaultFormat: 'glb',
      defaultRenderSize: 512,
      autoLint: true,
      timeoutMs: 0
    }
  };
}

function cleanStr(value, label, { allowEmpty = true, maxLen = 500 } = {}) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  if (/[\0\r\n]/.test(s)) throw new Error(`${label} cannot contain control characters.`);
  if (s.length > maxLen) throw new Error(`${label} exceeds ${maxLen} characters.`);
  if (!allowEmpty && !s) throw new Error(`${label} is required.`);
  return s;
}

function cleanEnum(value, allowed, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const s = String(value).trim();
  if (!allowed.includes(s)) throw new Error(`${label} must be one of: ${allowed.join(', ')}.`);
  return s;
}

function cleanInt(value, fallback, { min = 0, max = 1_000_000_000 } = {}, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label} must be an integer between ${min} and ${max}.`);
  return n;
}

function cleanNum(value, fallback, { min = 0, max = 1 } = {}, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} must be a number between ${min} and ${max}.`);
  return n;
}

function cleanRoots(value, label) {
  if (value === undefined || value === null) return [];
  const rawList = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(/\r?\n|,|;/) : null);
  if (!rawList) throw new Error(`${label} must be an array of directory paths.`);
  const out = [];
  for (const item of rawList) {
    const cleaned = cleanStr(item, label, { allowEmpty: true, maxLen: 500 });
    if (cleaned) out.push(cleaned);
  }
  if (out.length > 32) throw new Error(`${label} cannot exceed 32 entries.`);
  return out;
}

function cleanPort(value, label) {
  const s = cleanStr(value, label, { allowEmpty: true, maxLen: 32 });
  if (!s) return '';
  const m = /^(?:127\.0\.0\.1:)?(\d{1,5})$/.exec(s);
  if (!m) throw new Error(`${label} must be a loopback port (1-65535) or 127.0.0.1:<port>.`);
  const port = Number(m[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${label} port must be between 1 and 65535.`);
  return String(port);
}

export function validateAndNormalizeCraftSettings(input = {}, existing = null) {
  const base = existing || defaultCraftSettings();
  const ecIn = input?.effectcraft && typeof input.effectcraft === 'object' ? input.effectcraft : {};
  const fcIn = input?.filmcraft && typeof input.filmcraft === 'object' ? input.filmcraft : {};
  const wdIn = input?.renderWatchdog && typeof input.renderWatchdog === 'object' ? input.renderWatchdog : {};
  const scIn = input?.sculta && typeof input.sculta === 'object' ? input.sculta : {};
  const rawPkg = cleanStr(scIn.npmPackage ?? base.sculta.npmPackage, 'sculta.npmPackage', { allowEmpty: false, maxLen: 80 });
  if (!SCULTA_PKG_RE.test(rawPkg)) {
    throw new Error('sculta.npmPackage must be "sculta-3d" or a pinned "sculta-3d@<version>" tag (official npm package only).');
  }

  if (fcIn.allowOffline === true) {
    throw new Error('Policy violation: FilmCraft --allow-offline is disabled by Motion Studio safety policy and cannot be enabled.');
  }

  return {
    schemaVersion: '1.0',
    effectcraft: {
      binaryPath: cleanStr(ecIn.binaryPath ?? base.effectcraft.binaryPath, 'effectcraft.binaryPath'),
      mode: cleanEnum(ecIn.mode, CRAFT_MODES, base.effectcraft.mode, 'effectcraft.mode'),
      bridgePort: cleanPort(ecIn.bridgePort ?? base.effectcraft.bridgePort, 'effectcraft.bridgePort'),
      whenClosed: cleanEnum(ecIn.whenClosed, EFFECTCRAFT_WHEN_CLOSED, base.effectcraft.whenClosed, 'effectcraft.whenClosed'),
      autosave: ecIn.autosave !== undefined ? Boolean(ecIn.autosave) : Boolean(base.effectcraft.autosave),
      gpu: ecIn.gpu !== undefined ? Boolean(ecIn.gpu) : Boolean(base.effectcraft.gpu),
      helpersEnabled: ecIn.helpersEnabled !== undefined ? Boolean(ecIn.helpersEnabled) : Boolean(base.effectcraft.helpersEnabled),
      readRoots: ecIn.readRoots !== undefined ? cleanRoots(ecIn.readRoots, 'effectcraft.readRoots') : [...base.effectcraft.readRoots],
      writeRoots: ecIn.writeRoots !== undefined ? cleanRoots(ecIn.writeRoots, 'effectcraft.writeRoots') : [...base.effectcraft.writeRoots],
      allowMissing: ecIn.allowMissing !== undefined ? Boolean(ecIn.allowMissing) : Boolean(base.effectcraft.allowMissing),
      allowMissingEffects: ecIn.allowMissingEffects !== undefined ? Boolean(ecIn.allowMissingEffects) : Boolean(base.effectcraft.allowMissingEffects),
      defaultFormat: cleanEnum(ecIn.defaultFormat, EFFECTCRAFT_FORMATS, base.effectcraft.defaultFormat, 'effectcraft.defaultFormat'),
      defaultQuality: cleanEnum(ecIn.defaultQuality, EFFECTCRAFT_QUALITIES, base.effectcraft.defaultQuality, 'effectcraft.defaultQuality'),
      defaultResolution: cleanEnum(ecIn.defaultResolution, EFFECTCRAFT_RESOLUTIONS, base.effectcraft.defaultResolution, 'effectcraft.defaultResolution'),
      defaultChannels: cleanEnum(ecIn.defaultChannels, EFFECTCRAFT_CHANNELS, base.effectcraft.defaultChannels, 'effectcraft.defaultChannels'),
      defaultProfile: cleanEnum(ecIn.defaultProfile, EFFECTCRAFT_PROFILES, base.effectcraft.defaultProfile, 'effectcraft.defaultProfile'),
      defaultRateControl: cleanEnum(ecIn.defaultRateControl, EFFECTCRAFT_RATE_CONTROLS, base.effectcraft.defaultRateControl, 'effectcraft.defaultRateControl'),
      defaultBitrateKbps: cleanInt(ecIn.defaultBitrateKbps, base.effectcraft.defaultBitrateKbps, { min: 0, max: 500000 }, 'effectcraft.defaultBitrateKbps'),
      defaultVideoQuality: cleanInt(ecIn.defaultVideoQuality, base.effectcraft.defaultVideoQuality, { min: 0, max: 63 }, 'effectcraft.defaultVideoQuality'),
      defaultKeyintFrames: cleanInt(ecIn.defaultKeyintFrames, base.effectcraft.defaultKeyintFrames, { min: 0, max: 600 }, 'effectcraft.defaultKeyintFrames'),
      defaultWebmCodec: cleanEnum(ecIn.defaultWebmCodec, EFFECTCRAFT_WEBM_CODECS, base.effectcraft.defaultWebmCodec, 'effectcraft.defaultWebmCodec'),
      defaultAudioMode: cleanEnum(ecIn.defaultAudioMode, EFFECTCRAFT_AUDIO_MODES, base.effectcraft.defaultAudioMode, 'effectcraft.defaultAudioMode'),
      defaultAudioBitrateKbps: cleanInt(ecIn.defaultAudioBitrateKbps, base.effectcraft.defaultAudioBitrateKbps, { min: 0, max: 1536 }, 'effectcraft.defaultAudioBitrateKbps'),
      defaultOpusApp: cleanEnum(ecIn.defaultOpusApp, EFFECTCRAFT_OPUS_APPS, base.effectcraft.defaultOpusApp, 'effectcraft.defaultOpusApp'),
      defaultExrCompression: cleanEnum(ecIn.defaultExrCompression, EFFECTCRAFT_EXR_COMPRESSIONS, base.effectcraft.defaultExrCompression, 'effectcraft.defaultExrCompression'),
      defaultExrDepth: cleanEnum(ecIn.defaultExrDepth, EFFECTCRAFT_EXR_DEPTHS, base.effectcraft.defaultExrDepth, 'effectcraft.defaultExrDepth')
    },
    filmcraft: {
      binaryPath: cleanStr(fcIn.binaryPath ?? base.filmcraft.binaryPath, 'filmcraft.binaryPath'),
      mode: cleanEnum(fcIn.mode, CRAFT_MODES, base.filmcraft.mode, 'filmcraft.mode'),
      bridgePort: cleanPort(fcIn.bridgePort ?? base.filmcraft.bridgePort, 'filmcraft.bridgePort'),
      dataDir: cleanStr(fcIn.dataDir ?? base.filmcraft.dataDir, 'filmcraft.dataDir'),
      gpuRendering: cleanEnum(fcIn.gpuRendering, FILMCRAFT_GPU_MODES, base.filmcraft.gpuRendering, 'filmcraft.gpuRendering'),
      readRoots: fcIn.readRoots !== undefined ? cleanRoots(fcIn.readRoots, 'filmcraft.readRoots') : [...base.filmcraft.readRoots],
      writeRoots: fcIn.writeRoots !== undefined ? cleanRoots(fcIn.writeRoots, 'filmcraft.writeRoots') : [...base.filmcraft.writeRoots],
      defaultFormat: cleanEnum(fcIn.defaultFormat, FILMCRAFT_FORMATS, base.filmcraft.defaultFormat, 'filmcraft.defaultFormat'),
      defaultPreset: cleanStr(fcIn.defaultPreset ?? base.filmcraft.defaultPreset, 'filmcraft.defaultPreset', { maxLen: 120 }),
      defaultRange: cleanEnum(fcIn.defaultRange, FILMCRAFT_RANGES, base.filmcraft.defaultRange, 'filmcraft.defaultRange'),
      defaultScale: cleanNum(fcIn.defaultScale, base.filmcraft.defaultScale, { min: 0.1, max: 1 }, 'filmcraft.defaultScale'),
      defaultQuality: cleanInt(fcIn.defaultQuality, base.filmcraft.defaultQuality, { min: 0, max: 100 }, 'filmcraft.defaultQuality'),
      noAudio: fcIn.noAudio !== undefined ? Boolean(fcIn.noAudio) : Boolean(base.filmcraft.noAudio),
      useQueue: fcIn.useQueue !== undefined ? Boolean(fcIn.useQueue) : Boolean(base.filmcraft.useQueue),
      allowOffline: false
    },
    renderWatchdog: {
      renderTimeoutMs: cleanInt(wdIn.renderTimeoutMs, base.renderWatchdog.renderTimeoutMs, { min: 0, max: 86_400_000 }, 'renderWatchdog.renderTimeoutMs'),
      progressHeartbeatSeconds: cleanInt(wdIn.progressHeartbeatSeconds, base.renderWatchdog.progressHeartbeatSeconds, { min: 2, max: 300 }, 'renderWatchdog.progressHeartbeatSeconds'),
      stallWarningSeconds: cleanInt(wdIn.stallWarningSeconds, base.renderWatchdog.stallWarningSeconds, { min: 15, max: 3600 }, 'renderWatchdog.stallWarningSeconds'),
      autoCancelOnTimeout: false
    },
    sculta: {
      enabled: scIn.enabled !== undefined ? Boolean(scIn.enabled) : Boolean(base.sculta.enabled),
      mode: cleanEnum(scIn.mode, SCULTA_MODES, base.sculta.mode, 'sculta.mode'),
      binaryPath: cleanStr(scIn.binaryPath ?? base.sculta.binaryPath, 'sculta.binaryPath'),
      npmPackage: rawPkg,
      rootDir: cleanStr(scIn.rootDir ?? base.sculta.rootDir, 'sculta.rootDir'),
      defaultFormat: cleanEnum(scIn.defaultFormat, SCULTA_FORMATS, base.sculta.defaultFormat, 'sculta.defaultFormat'),
      defaultRenderSize: cleanInt(scIn.defaultRenderSize, base.sculta.defaultRenderSize, { min: 128, max: 2048 }, 'sculta.defaultRenderSize'),
      autoLint: scIn.autoLint !== undefined ? Boolean(scIn.autoLint) : Boolean(base.sculta.autoLint),
      timeoutMs: cleanInt(scIn.timeoutMs, base.sculta.timeoutMs, { min: 0, max: 86_400_000 }, 'sculta.timeoutMs')
    }
  };
}

export function craftSettingsPath(configDir = DEFAULT_CRAFT_CONFIG_DIR()) {
  return path.join(configDir, FILE_NAME);
}

export function loadCraftSettingsSync({ configDir = DEFAULT_CRAFT_CONFIG_DIR() } = {}) {
  try {
    const raw = JSON.parse(readFileSync(craftSettingsPath(configDir), 'utf8'));
    return validateAndNormalizeCraftSettings(raw, defaultCraftSettings());
  } catch {
    return defaultCraftSettings();
  }
}

export async function loadCraftSettings({ configDir = DEFAULT_CRAFT_CONFIG_DIR() } = {}) {
  try {
    const raw = JSON.parse(await readFile(craftSettingsPath(configDir), 'utf8'));
    return validateAndNormalizeCraftSettings(raw, defaultCraftSettings());
  } catch (err) {
    if (err?.code === 'ENOENT') return defaultCraftSettings();
    throw err;
  }
}

export async function saveCraftSettings(input, { configDir = DEFAULT_CRAFT_CONFIG_DIR() } = {}) {
  const current = await loadCraftSettings({ configDir }).catch(() => defaultCraftSettings());
  const next = validateAndNormalizeCraftSettings(input, current);
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const target = craftSettingsPath(configDir);
  const tmp = target + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, target);
    await chmod(target, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return next;
}
