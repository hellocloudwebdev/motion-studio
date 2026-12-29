import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveMediaExecutable, probeMediaExecutableVersion } from './resolve.mjs';

test('resolveMediaExecutable honors explicit option and env overrides independently', () => {
  const existing = new Set(['C:\\custom\\ffmpeg.exe', 'C:\\custom\\ffprobe.exe']);
  const opts = { platform: 'win32', env: { FFMPEG_PATH: 'C:\\custom\\ffmpeg.exe' }, home: 'C:\\Users\\TestUser', exists: p => existing.has(p), listDir: () => [] };
  const ff = resolveMediaExecutable('ffmpeg', opts);
  assert.equal(ff.found, true);
  assert.equal(ff.source, 'env:FFMPEG_PATH');
  assert.equal(ff.executable, 'C:\\custom\\ffmpeg.exe');

  const fp = resolveMediaExecutable('ffprobe', opts);
  assert.equal(fp.found, false);
  assert.match(fp.hint, /FFPROBE_PATH/);

  const optOverride = resolveMediaExecutable('ffprobe', { ...opts, executablePath: 'C:\\custom\\ffprobe.exe' });
  assert.equal(optOverride.found, true);
  assert.equal(optOverride.source, 'option');
});

test('resolveMediaExecutable discovers WinGet FFmpeg/FFprobe without hardcoding any username', () => {
  const base = 'C:\\Users\\AnyUser\\AppData\\Local\\Microsoft\\WinGet\\Packages';
  const pkgDir = path.win32.join(base, 'Gyan.FFmpeg_pkg');
  const binDir = path.win32.join(pkgDir, 'ffmpeg-9.1', 'bin');
  const ffPath = path.win32.join(binDir, 'ffmpeg.exe');
  const fpPath = path.win32.join(binDir, 'ffprobe.exe');
  const fsMap = new Map([
    [base, [{ name: 'Gyan.FFmpeg_pkg', isDirectory: () => true, isFile: () => false }]],
    [pkgDir, [{ name: 'ffmpeg-9.1', isDirectory: () => true, isFile: () => false }]],
    [path.win32.join(pkgDir, 'ffmpeg-9.1'), [{ name: 'bin', isDirectory: () => true, isFile: () => false }]],
    [binDir, [
      { name: 'ffmpeg.exe', isDirectory: () => false, isFile: () => true },
      { name: 'ffprobe.exe', isDirectory: () => false, isFile: () => true }
    ]]
  ]);
  const opts = {
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\AnyUser\\AppData\\Local', PATH: '' },
    home: 'C:\\Users\\AnyUser',
    exists: p => p === ffPath || p === fpPath,
    listDir: p => {
      if (!fsMap.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return fsMap.get(p);
    }
  };
  const ff = resolveMediaExecutable('ffmpeg', opts);
  const fp = resolveMediaExecutable('ffprobe', opts);
  assert.equal(ff.found, true);
  assert.equal(ff.source, 'winget-packages');
  assert.equal(ff.executable, ffPath);
  assert.equal(fp.found, true);
  assert.equal(fp.executable, fpPath);
});

test('resolveMediaExecutable finds binaries on PATH and supports live probe', () => {
  const opts = {
    platform: 'linux',
    env: { PATH: '/usr/local/bin:/usr/bin' },
    home: '/home/dev',
    exists: p => p === '/usr/local/bin/ffmpeg',
    listDir: () => []
  };
  assert.equal(resolveMediaExecutable('ffmpeg', opts).source, 'PATH');
  assert.equal(resolveMediaExecutable('ffprobe', opts).found, false);

  const liveFf = probeMediaExecutableVersion('ffmpeg');
  const liveFp = probeMediaExecutableVersion('ffprobe');
  assert.equal(liveFf.available, true, `Expected FFmpeg discovered automatically: ${JSON.stringify(liveFf)}`);
  assert.equal(liveFp.available, true, `Expected FFprobe discovered automatically: ${JSON.stringify(liveFp)}`);
});
