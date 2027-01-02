// Opt-in runtime installer invoked ONLY when a user clicks "Install" on
// kokoro-82m-filmcraft in Settings -> Audio & Narration (TTS).
// Creates an isolated .venv inside the model directory (never mutates global
// system Python), installs pinned-name runtime packages (kokoro-onnx, soundfile),
// and checks/installs espeak-ng via winget on Windows for Hindi phonemization.
// Strictly fixed-argv with shell: false.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const KOKORO_PYTHON_PACKAGES = Object.freeze(['kokoro-onnx', 'soundfile']);
export const WINDOWS_ESPEAK_EXE = 'C:\\Program Files\\eSpeak NG\\espeak-ng.exe';

export function resolveVenvPythonPath(modelDir, platform = process.platform) {
  return platform === 'win32'
    ? path.join(modelDir, '.venv', 'Scripts', 'python.exe')
    : path.join(modelDir, '.venv', 'bin', 'python');
}

function defaultRun(executable, args, { timeoutMs = 600_000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { shell: false, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error(`${path.basename(executable)} timed out.`)); }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { stdout = (stdout + d).slice(-12_000); });
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-12_000); });
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve({ code, stdout, stderr });
      else reject(new Error(`${path.basename(executable)} failed (${code}): ${(stderr || stdout).slice(-600)}`));
    });
  });
}

export async function findSystemPython({ runImpl = defaultRun, platform = process.platform } = {}) {
  const candidates = platform === 'win32'
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [cmd, prefix] of candidates) {
    try {
      await runImpl(cmd, [...prefix, '--version'], { timeoutMs: 10_000 });
      return { cmd, prefix };
    } catch { /* try next */ }
  }
  return null;
}

export async function isEspeakAvailable({ runImpl = defaultRun, platform = process.platform, existsImpl = existsSync } = {}) {
  if (platform === 'win32' && existsImpl(WINDOWS_ESPEAK_EXE)) return true;
  try {
    await runImpl('espeak-ng', ['--version'], { timeoutMs: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export async function setupKokoroRuntime(modelDir, {
  onProgress = () => {},
  runImpl = defaultRun,
  platform = process.platform,
  existsImpl = existsSync
} = {}) {
  if (!modelDir || typeof modelDir !== 'string') throw new Error('modelDir is required for Kokoro runtime setup.');
  const warnings = [];
  const venvDir = path.join(modelDir, '.venv');
  const venvPy = resolveVenvPythonPath(modelDir, platform);

  onProgress({ phase: 'installing-runtime', percent: 86, message: 'Checking Python…' });
  const sysPy = await findSystemPython({ runImpl, platform });
  if (!sysPy) {
    throw new Error('Python 3 was not found on PATH. Install Python 3.10+ and click Install again.');
  }

  if (!existsImpl(venvPy)) {
    onProgress({ phase: 'installing-runtime', percent: 88, message: 'Creating isolated Python venv…' });
    await runImpl(sysPy.cmd, [...sysPy.prefix, '-m', 'venv', venvDir], { timeoutMs: 120_000 });
  }

  onProgress({ phase: 'installing-runtime', percent: 92, message: 'Installing kokoro-onnx & soundfile…' });
  await runImpl(venvPy, ['-m', 'pip', 'install', '--upgrade', '--disable-pip-version-check', ...KOKORO_PYTHON_PACKAGES], { timeoutMs: 600_000 });

  onProgress({ phase: 'installing-runtime', percent: 96, message: 'Checking espeak-ng (for Hindi voices)…' });
  let espeakInstalled = await isEspeakAvailable({ runImpl, platform, existsImpl });
  if (!espeakInstalled && platform === 'win32') {
    try {
      onProgress({ phase: 'installing-runtime', percent: 97, message: 'Installing espeak-ng via winget…' });
      await runImpl('winget', ['install', '--id', 'eSpeak-NG.eSpeak-NG', '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements'], { timeoutMs: 300_000 });
      espeakInstalled = await isEspeakAvailable({ runImpl, platform, existsImpl });
    } catch (err) {
      warnings.push(`Could not auto-install espeak-ng (${err.message}). English works; install espeak-ng manually from https://github.com/espeak-ng/espeak-ng/releases for Hindi voices.`);
    }
  } else if (!espeakInstalled) {
    warnings.push('espeak-ng is not installed (install via your package manager, e.g. "brew install espeak-ng" or "apt install espeak-ng", for Hindi voices).');
  }

  return {
    ok: true,
    pythonPath: venvPy,
    packages: [...KOKORO_PYTHON_PACKAGES],
    espeakInstalled,
    warnings
  };
}
