#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectCraftApplications, resolveBlenderCommand } from './software-detect.mjs';
import { probeMediaExecutableVersion } from '../packages/ffmpeg/src/resolve.mjs';
import { MOTION_RENDER_NAME, MOTION_RENDER_VERSION, resolveChromiumExecutable } from '../packages/render-manager/src/motion-render.mjs';
import { loadCraftSettingsSync, resolveScultaCommand } from '../packages/craft-mcp-client/src/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nodeMajor = Number(process.versions.node.split('.')[0]);
const checks = [];
function commandExists(command) {
  const probe = process.platform === 'win32' ? 'where.exe' : 'which';
  return spawnSync(probe, [command], { stdio: 'ignore', shell: false }).status === 0;
}
function commandVersion(name, command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', stdio: 'pipe', shell: false });
  const output = (result.stdout || result.stderr || '').trim().split(/\r?\n/)[0] || null;
  checks.push({ name, available: result.status === 0, version: output });
}
async function packageVersion(name) {
  try {
    const json = JSON.parse(await readFile(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    return { installed: true, version: json.version };
  } catch { return { installed: false, version: null }; }
}
function detectNpmCheck() {
  const execDir = path.dirname(process.execPath);
  const cliCandidates = [
    path.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ];
  const cli = cliCandidates.find(candidate => existsSync(candidate));
  if (cli) {
    const result = spawnSync(process.execPath, [cli, '--version'], { encoding: 'utf8', stdio: 'pipe', shell: false });
    const version = (result.stdout || result.stderr || '').trim().split(/\r?\n/)[0] || null;
    if (result.status === 0) return { name: 'npm', available: true, version };
  }
  return { name: 'npm', available: commandExists('npm'), version: null };
}
commandVersion('Node.js', process.execPath, ['--version']);
checks.push(detectNpmCheck());
for (const [label, bin] of [['FFmpeg', 'ffmpeg'], ['FFprobe', 'ffprobe']]) {
  const probed = probeMediaExecutableVersion(bin);
  checks.push({
    name: label,
    available: probed.available,
    version: probed.version,
    path: probed.executable,
    source: probed.source,
    ...(probed.hint ? { hint: probed.hint } : {})
  });
}
{
  const onPath = spawnSync('blender', ['--version'], { encoding: 'utf8', stdio: 'pipe', shell: false });
  if (onPath.status === 0) {
    const output = (onPath.stdout || onPath.stderr || '').trim().split(/\r?\n/)[0] || null;
    checks.push({ name: 'Blender', available: true, version: output });
  } else {
    const installed = resolveBlenderCommand();
    if (installed) commandVersion('Blender', installed, ['--version']);
    else checks.push({ name: 'Blender', available: false, version: null });
  }
}

const nativeBrowser = await resolveChromiumExecutable();
const craftClient = await packageVersion('@motion-studio/craft-mcp-client');
const software = detectCraftApplications();

// P4.3 additive checks. Credential checks report PRESENCE ONLY — key values
// are never read into or printed by this output.
async function findBrowserExecutable(directory, depth = 4) {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isFile() && /\.(exe|app|bin)$/i.test(entry.name)) return full;
    if (entry.isDirectory() && depth > 0) {
      const found = await findBrowserExecutable(full, depth - 1);
      if (found) return found;
    }
  }
  return null;
}
const envLocalPath = path.join(root, '.env.local');
const envLocalText = await readFile(envLocalPath, 'utf8').catch(() => null);
const envLocalKeys = new Set();
for (const line of (envLocalText || '').split(/\r?\n/)) {
  const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
  // Only the key name is kept; the value is never stored or printed.
  if (match && /\S/.test(line.slice(match[0].length))) envLocalKeys.add(match[1]);
}
function credentialPresence(name) {
  if (typeof process.env[name] === 'string' && process.env[name].trim()) return { present: true, source: 'environment' };
  if (envLocalKeys.has(name)) return { present: true, source: '.env.local' };
  return { present: false, source: null };
}
// Also check encrypted secret store presence (never read values into output).
let secretStoreRef = null;
try {
  const { createSecretStore } = await import('../packages/orchestrator/src/secret-store.mjs');
  secretStoreRef = createSecretStore();
} catch { secretStoreRef = null; }
async function credentialPresenceWithVault(name) {
  const base = credentialPresence(name);
  if (base.present) return base;
  if (secretStoreRef && typeof secretStoreRef.getSecret === 'function') {
    const val = await secretStoreRef.getSecret(name).catch(() => null);
    if (typeof val === 'string' && val.trim()) return { present: true, source: 'secret-store' };
  }
  return base;
}
const browserCandidates = [];
for (const name of ['HYPERFRAMES_BROWSER_PATH', 'PRODUCER_HEADLESS_SHELL_PATH']) {
  if (typeof process.env[name] === 'string' && process.env[name].trim()) browserCandidates.push({ source: 'env:' + name, path: path.resolve(process.env[name].trim()) });
}
browserCandidates.push(
  { source: 'node_modules/hyperframes/browser', path: path.join(root, 'node_modules', 'hyperframes', 'browser') },
  { source: 'node_modules/hyperframes/.browser', path: path.join(root, 'node_modules', 'hyperframes', '.browser') },
  { source: '~/.cache/hyperframes/chrome', path: path.join(os.homedir(), '.cache', 'hyperframes', 'chrome') },
  { source: '~/.cache/puppeteer', path: path.join(os.homedir(), '.cache', 'puppeteer') }
);
let hyperframesBrowser = { prepared: false, source: null, path: null };
for (const candidate of browserCandidates) {
  const info = await stat(candidate.path).catch(() => null);
  const executable = info?.isFile() ? candidate.path : info ? await findBrowserExecutable(candidate.path) : null;
  if (executable) { hyperframesBrowser = { prepared: true, source: candidate.source, path: executable }; break; }
}
const benchmarkResultsPath = path.join(root, 'work', 'benchmark-results.json');
const benchmarkResultsPresent = await access(benchmarkResultsPath).then(() => true, () => false);
const result = {
  product: 'Motion Studio',
  version: (await readFile(path.join(root, 'VERSION'), 'utf8')).trim(),
  platform: process.platform,
  architecture: process.arch,
  runtime: { node: process.version, minimum: '24.0.0', compatible: nodeMajor >= 24 },
  checks,
  npmPackages: {
    motionRender: { installed: true, engine: MOTION_RENDER_NAME, version: MOTION_RENDER_VERSION },
    nativeRenderer: { installed: true, engine: MOTION_RENDER_NAME, version: MOTION_RENDER_VERSION },
    hyperframes: { installed: false, removed: true, replacedBy: MOTION_RENDER_NAME },
    craftClient
  },
  envLocal: { present: envLocalText !== null, path: '.env.local' },
  credentials: {
    openRouterApiKey: await credentialPresenceWithVault('OPENROUTER_API_KEY'),
    fishAudioApiKey: await (async () => {
      for (const key of ['FISH_AUDIO_API_KEY', 'FISH_API_KEY', 'FISH_AUDIO_AUTH_TOKEN']) {
        const res = await credentialPresenceWithVault(key);
        if (res.present) return res;
      }
      return { present: false, source: null };
    })()
  },
  motionRenderBrowser: nativeBrowser
    ? { prepared: true, source: nativeBrowser.source, path: nativeBrowser.path }
    : hyperframesBrowser,
  hyperframesBrowser: nativeBrowser
    ? { prepared: true, source: nativeBrowser.source, path: nativeBrowser.path }
    : hyperframesBrowser,
  benchmarkResults: { present: benchmarkResultsPresent, path: 'work/benchmark-results.json' },
  craft: software,
  optionalTools: {
    sculta: resolveScultaCommand({ settings: loadCraftSettingsSync() })
  },
  policies: {
    craftMutationsRequireApproval: true,
    maxRenderWorkersDefault: 1
  },
  missing: [
    ...(nodeMajor < 24 ? ['Node.js 24+'] : []),
    ...checks.filter(x => ['FFmpeg','FFprobe'].includes(x.name) && !x.available).map(x => x.name),
    ...(!nativeBrowser && !hyperframesBrowser.prepared ? ['Chromium/Chrome/Edge browser for native renderer'] : []),
    ...(!craftClient.installed ? ['craft-mcp-client package'] : [])
  ]
};
console.log(JSON.stringify(result, null, 2));
if (nodeMajor < 24) process.exitCode = 1;
