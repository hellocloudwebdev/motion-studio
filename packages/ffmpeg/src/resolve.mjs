// Shared cross-platform FFmpeg / FFprobe executable resolver.
// Resolution order (tested independently per binary):
//   1. Explicit option (`executablePath`) or env var (`FFMPEG_PATH` / `FFPROBE_PATH`)
//   2. Normal shell PATH lookup (`where.exe` on Windows, `which` on POSIX + PATH scan)
//   3. Standard platform install roots (WinGet, Chocolatey, Scoop, Homebrew, /usr/bin)
//      — NEVER hardcodes a specific user's installation directory.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function safeExecutablePath(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

function isFile(filePath, existsFn = existsSync, statFn = statSync) {
  try {
    if (!existsFn(filePath)) return false;
    return statFn(filePath).isFile();
  } catch {
    return false;
  }
}

function searchDirectoryRecursive(rootDir, targetFile, { maxDepth = 3, listDir = readdirSync, existsFn = existsSync, statFn = statSync, pathImpl = path } = {}) {
  let entries;
  try {
    entries = listDir(rootDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const lowerTarget = targetFile.toLowerCase();
  for (const entry of entries) {
    const full = pathImpl.join(rootDir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === lowerTarget && isFile(full, existsFn, statFn)) {
      return full;
    }
  }
  if (maxDepth <= 0) return null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = searchDirectoryRecursive(pathImpl.join(rootDir, entry.name), targetFile, {
      maxDepth: maxDepth - 1, listDir, existsFn, statFn, pathImpl
    });
    if (found) return found;
  }
  return null;
}

export function buildMediaBinaryCandidates(binaryName, {
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  listDir = readdirSync
} = {}) {
  if (binaryName !== 'ffmpeg' && binaryName !== 'ffprobe') {
    throw new Error(`Unsupported media binary: ${String(binaryName)}. Expected "ffmpeg" or "ffprobe".`);
  }
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const exeName = platform === 'win32' ? `${binaryName}.exe` : binaryName;
  const candidates = [];
  const envVar = binaryName === 'ffmpeg' ? 'FFMPEG_PATH' : 'FFPROBE_PATH';
  const configured = safeExecutablePath(env?.[envVar]);
  if (configured) candidates.push({ source: `env:${envVar}`, path: configured, isDirScan: false });

  // Also allow a shared FFMPEG_DIR / directory override for both binaries
  const sharedDir = safeExecutablePath(env?.FFMPEG_DIR);
  if (sharedDir) candidates.push({ source: 'env:FFMPEG_DIR', path: pathImpl.join(sharedDir, exeName), isDirScan: false });

  if (platform === 'win32') {
    const localAppData = safeExecutablePath(env?.LOCALAPPDATA) || (home ? pathImpl.join(home, 'AppData', 'Local') : null);
    const programData = safeExecutablePath(env?.ProgramData) || 'C:\\ProgramData';
    const userProfile = safeExecutablePath(env?.USERPROFILE) || home;
    if (localAppData) {
      candidates.push({ source: 'winget-links', path: pathImpl.join(localAppData, 'Microsoft', 'WinGet', 'Links', exeName), isDirScan: false });
      const wgPkgs = pathImpl.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
      try {
        const dirs = listDir(wgPkgs, { withFileTypes: true })
          .filter(entry => entry.isDirectory() && /ffmpeg/i.test(entry.name))
          .map(entry => entry.name)
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        for (const dir of dirs) {
          candidates.push({ source: 'winget-packages', path: pathImpl.join(wgPkgs, dir), isDirScan: true });
        }
      } catch { /* WinGet directory absent or unreadable */ }
    }
    candidates.push({ source: 'chocolatey', path: pathImpl.join(programData, 'chocolatey', 'bin', exeName), isDirScan: false });
    if (userProfile) {
      candidates.push({ source: 'scoop', path: pathImpl.join(userProfile, 'scoop', 'shims', exeName), isDirScan: false });
    }
    candidates.push({ source: 'system-dir', path: pathImpl.join('C:\\ffmpeg', 'bin', exeName), isDirScan: false });
  } else if (platform === 'darwin') {
    candidates.push(
      { source: 'homebrew-ffmpeg-full', path: pathImpl.join('/opt/homebrew/opt/ffmpeg-full/bin', exeName), isDirScan: false },
      { source: 'homebrew', path: pathImpl.join('/opt/homebrew/bin', exeName), isDirScan: false },
      { source: 'usr-local', path: pathImpl.join('/usr/local/bin', exeName), isDirScan: false }
    );
  } else {
    candidates.push(
      { source: 'usr-bin', path: pathImpl.join('/usr/bin', exeName), isDirScan: false },
      { source: 'usr-local', path: pathImpl.join('/usr/local/bin', exeName), isDirScan: false }
    );
  }
  return { exeName, envVar, pathImpl, candidates };
}

function findOnPath(exeName, { platform = process.platform, env = process.env, existsFn = existsSync, statFn = statSync } = {}) {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const delim = platform === 'win32' ? ';' : ':';
  const pathVal = String(env?.PATH || env?.Path || '');
  for (const dir of pathVal.split(delim)) {
    const clean = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!clean) continue;
    const candidate = pathImpl.join(clean, exeName);
    if (isFile(candidate, existsFn, statFn)) return candidate;
  }
  return null;
}

export function resolveMediaExecutable(binaryName, options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const existsFn = options.exists ?? existsSync;
  const statFn = options.stat ?? (existsFn === existsSync ? statSync : () => ({ isFile: () => true }));
  const listDir = options.listDir ?? readdirSync;
  const { exeName, envVar, pathImpl, candidates } = buildMediaBinaryCandidates(binaryName, {
    platform, env, home: options.home ?? os.homedir(), listDir
  });
  const checked = [];

  // 1. Explicit option override
  const explicit = safeExecutablePath(options.executablePath);
  if (explicit) {
    checked.push({ source: 'option', path: explicit });
    if (isFile(explicit, existsFn, statFn)) {
      return { binary: binaryName, found: true, executable: explicit, source: 'option', checked, hint: null };
    }
    return {
      binary: binaryName, found: false, executable: null, source: null, checked,
      hint: `Configured ${binaryName} path not found: ${explicit}`
    };
  }

  // 2. Configured env override (FFMPEG_PATH / FFPROBE_PATH / FFMPEG_DIR)
  const envCandidates = candidates.filter(c => c.source.startsWith('env:'));
  for (const cand of envCandidates) {
    checked.push({ source: cand.source, path: cand.path });
    if (isFile(cand.path, existsFn, statFn)) {
      return { binary: binaryName, found: true, executable: cand.path, source: cand.source, checked, hint: null };
    }
  }

  // 3. Normal PATH resolution
  const onPath = findOnPath(exeName, { platform, env, existsFn, statFn });
  checked.push({ source: 'PATH', path: onPath || exeName });
  if (onPath) {
    return { binary: binaryName, found: true, executable: onPath, source: 'PATH', checked, hint: null };
  }

  // 4. Standard platform install locations
  for (const cand of candidates.filter(c => !c.source.startsWith('env:'))) {
    checked.push({ source: cand.source, path: cand.path });
    if (cand.isDirScan) {
      const hit = searchDirectoryRecursive(cand.path, exeName, { maxDepth: 3, listDir, existsFn, statFn, pathImpl });
      if (hit) {
        return { binary: binaryName, found: true, executable: hit, source: cand.source, checked, hint: null };
      }
    } else if (isFile(cand.path, existsFn, statFn)) {
      return { binary: binaryName, found: true, executable: cand.path, source: cand.source, checked, hint: null };
    }
  }

  return {
    binary: binaryName,
    found: false,
    executable: null,
    source: null,
    checked,
    hint: `${binaryName} not found on PATH or standard install locations. Set ${envVar} or FFMPEG_DIR, or add ${exeName} to PATH.`
  };
}

export function probeMediaExecutableVersion(binaryName, options = {}) {
  const resolved = resolveMediaExecutable(binaryName, options);
  if (!resolved.found) return { ...resolved, available: false, version: null };
  const res = spawnSync(resolved.executable, ['-version'], {
    encoding: 'utf8', stdio: 'pipe', shell: false, windowsHide: true, timeout: 8000
  });
  const line = (String(res.stdout || res.stderr || '').trim().split(/\r?\n/)[0]) || null;
  if (res.error || res.status !== 0) {
    return {
      ...resolved,
      available: false,
      version: null,
      hint: `${binaryName} found at ${resolved.executable} (${resolved.source}) but failed version probe: ${res.error?.message || `exit ${res.status}`}`
    };
  }
  return { ...resolved, available: true, version: line };
}
