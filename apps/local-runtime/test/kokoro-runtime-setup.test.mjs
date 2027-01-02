import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { KOKORO_PYTHON_PACKAGES, resolveVenvPythonPath, setupKokoroRuntime } from '../src/kokoro-runtime-setup.mjs';

test('setupKokoroRuntime creates isolated venv, installs kokoro-onnx & soundfile, and handles winget espeak-ng', async () => {
  const calls = [];
  const progress = [];
  let espeakReady = false;
  const res = await setupKokoroRuntime('/tmp/kokoro', {
    platform: 'win32',
    existsImpl: () => false,
    onProgress: p => progress.push(p),
    runImpl: async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'espeak-ng' && !espeakReady) throw new Error('missing');
      if (cmd === 'winget') { espeakReady = true; return { code: 0 }; }
      return { code: 0, stdout: 'Python 3.13' };
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.espeakInstalled, true);
  assert.deepEqual(res.warnings, []);
  assert.equal(res.pythonPath, resolveVenvPythonPath('/tmp/kokoro', 'win32'));
  assert.ok(calls.some(([c, a]) => c === 'py' && a.includes('venv')));
  assert.ok(calls.some(([c, a]) => c === res.pythonPath && KOKORO_PYTHON_PACKAGES.every(pkg => a.includes(pkg))));
  assert.ok(calls.some(([c, a]) => c === 'winget' && a.includes('eSpeak-NG.eSpeak-NG')));
  assert.ok(progress.some(p => p.phase === 'installing-runtime'));
});

test('setupKokoroRuntime degrades cleanly with warning if espeak-ng auto-install fails', async () => {
  const res = await setupKokoroRuntime('/tmp/kokoro', {
    platform: 'win32',
    existsImpl: () => false,
    runImpl: async cmd => {
      if (cmd === 'espeak-ng') throw new Error('not found');
      if (cmd === 'winget') throw new Error('UAC declined');
      return { code: 0, stdout: 'ok' };
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.espeakInstalled, false);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /espeak-ng/i);
});

test('resolveVenvPythonPath returns platform-appropriate venv python path', () => {
  assert.equal(resolveVenvPythonPath('/models/k', 'win32'), path.join('/models/k', '.venv', 'Scripts', 'python.exe'));
  assert.equal(resolveVenvPythonPath('/models/k', 'linux'), path.join('/models/k', '.venv', 'bin', 'python'));
});
