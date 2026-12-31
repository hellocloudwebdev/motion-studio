// Safe, opt-in fixed-argv integration helper for Sculta (wrong-nebula/sculta, MIT).
// Hard-surface / CAD / parametric product props exported as .glb/.step/.3mf/.stl/.obj/.usdz.
// Never downloads or executes npx unless explicitly enabled & invoked by the user/agent.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defaultCraftSettings } from './settings.mjs';

export const SCULTA_DEFAULT_PACKAGE = 'sculta-3d@0.6.0';
const SCULTA_PKG_RE = /^sculta-3d(?:@[0-9a-zA-Z._+-]+)?$/;

function assertInsideRoot(targetPath, rootDir, label) {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(targetPath);
  const rel = path.relative(absRoot, absTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`${label} escapes Sculta root directory (${absRoot}).`);
  }
  return absTarget;
}

export function normalizeScultaNpmPackage(value) {
  const pkg = String(value || SCULTA_DEFAULT_PACKAGE).trim();
  if (!SCULTA_PKG_RE.test(pkg)) {
    throw new Error('sculta.npmPackage must be "sculta-3d" or a pinned "sculta-3d@<version>" tag (official npm package only).');
  }
  return pkg;
}

/**
 * Resolves the Sculta command without performing network downloads or shell interpolation.
 */
export function resolveScultaCommand({ settings = null, env = process.env, platform = process.platform } = {}) {
  const sc = settings?.sculta || defaultCraftSettings().sculta;
  if (!sc.enabled || sc.mode === 'disabled') {
    return { available: false, enabled: Boolean(sc.enabled), mode: sc.mode || 'disabled', command: null, baseArgs: [], source: 'disabled' };
  }
  if (sc.mode === 'binary') {
    const bin = String(sc.binaryPath || env.SCULTA_CLI || '').trim();
    if (!bin) {
      return { available: false, enabled: true, mode: 'binary', command: null, baseArgs: [], source: 'missing-binary-path' };
    }
    if (!existsSync(bin)) {
      return { available: false, enabled: true, mode: 'binary', command: bin, baseArgs: [], source: 'binary-not-found' };
    }
    return { available: true, enabled: true, mode: 'binary', command: path.resolve(bin), baseArgs: [], source: 'configured-binary' };
  }
  // mode === 'npx': use pinned sculta-3d package via platform npx executable (no shell!)
  const pkg = normalizeScultaNpmPackage(sc.npmPackage);
  const npxCmd = platform === 'win32' ? 'npx.cmd' : 'npx';
  return {
    available: true,
    enabled: true,
    mode: 'npx',
    command: npxCmd,
    baseArgs: ['-y', pkg],
    npmPackage: pkg,
    source: 'npx-pinned'
  };
}

/**
 * Builds safe argv for launching `sculta-mcp` confined with `--root <rootDir>`.
 */
export function buildScultaMcpInvocation({ settings = null, rootDir, env = process.env, platform = process.platform } = {}) {
  const sc = settings?.sculta || defaultCraftSettings().sculta;
  const resolvedRoot = path.resolve(rootDir || sc.rootDir || process.cwd());
  if (sc.mode === 'binary') {
    const bin = String(sc.binaryPath || env.SCULTA_CLI || '').trim();
    if (!bin || !existsSync(bin)) throw new Error('Sculta native binary is not configured or does not exist.');
    return { command: path.resolve(bin), args: ['mcp', '--root', resolvedRoot], rootDir: resolvedRoot };
  }
  const pkg = normalizeScultaNpmPackage(sc.npmPackage);
  return {
    command: platform === 'win32' ? 'npx.cmd' : 'npx',
    args: ['-y', '-p', pkg, 'sculta-mcp', '--root', resolvedRoot],
    rootDir: resolvedRoot
  };
}

/**
 * Runs `sculta eval` inside a confined root directory with fixed argv (`shell: false`).
 * Timeout defaults to 0 (unlimited, controlled by AbortSignal & agent watchdog).
 */
export async function runScultaEval({
  code,
  outputPath,
  renderPath = null,
  scriptName = 'part.sculta',
  scene = false,
  renderSize = null,
  settings = null,
  rootDir,
  signal,
  env = process.env,
  platform = process.platform
} = {}) {
  const sc = settings?.sculta || defaultCraftSettings().sculta;
  if (!sc.enabled || sc.mode === 'disabled') {
    throw new Error('Sculta is disabled. Enable it in Settings → Craft Software → Sculta before calling it.');
  }
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error('runScultaEval requires a non-empty Sculta pipe script.');
  }
  const resolvedRoot = path.resolve(rootDir || sc.rootDir || process.cwd());
  const safeOut = assertInsideRoot(outputPath, resolvedRoot, 'outputPath');
  const safeRender = renderPath ? assertInsideRoot(renderPath, resolvedRoot, 'renderPath') : null;
  const safeScript = assertInsideRoot(path.join(resolvedRoot, path.basename(scriptName)), resolvedRoot, 'scriptName');

  await mkdir(path.dirname(safeOut), { recursive: true });
  if (safeRender) await mkdir(path.dirname(safeRender), { recursive: true });
  await writeFile(safeScript, code, 'utf8');

  const resolved = resolveScultaCommand({ settings: { ...settings, sculta: sc }, env, platform });
  if (!resolved.available || !resolved.command) {
    throw new Error(`Sculta command unavailable (${resolved.source}).`);
  }

  const args = [
    ...resolved.baseArgs,
    'eval',
    '--out', safeOut,
    ...(safeRender ? ['--render', safeRender] : []),
    ...(scene ? ['--scene'] : []),
    ...(Number.isInteger(renderSize) && renderSize >= 128 ? ['--size', String(renderSize)] : []),
    safeScript
  ];

  const timeoutMs = Number(sc.timeoutMs) > 0 ? Number(sc.timeoutMs) : 0;
  return new Promise((resolve, reject) => {
    const child = spawn(resolved.command, args, { cwd: resolvedRoot, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => stdout += d);
    child.stderr.on('data', d => stderr += d);
    const timer = timeoutMs > 0 ? setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs) : null;
    if (timer) timer.unref?.();
    child.once('error', err => { if (timer) clearTimeout(timer); reject(err); });
    child.once('close', codeExit => {
      if (timer) clearTimeout(timer);
      if (codeExit !== 0) {
        reject(new Error(`sculta exited ${codeExit}: ${(stderr || stdout).slice(-1200)}`));
        return;
      }
      resolve({ ok: true, command: resolved.command, args, outputPath: safeOut, renderPath: safeRender, stdout, stderr });
    });
  });
}
