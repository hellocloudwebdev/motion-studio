// Opt-in standalone Kokoro-82M local TTS adapter (Apache-2.0 + BSD CMUdict).
// Never auto-downloads weights. Executes scripts/local-tts-worker.py with shell: false.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertValidSpeechText, inside, probeAudio, run } from '../index.mjs';
import { applyPronunciationToText, parsePronunciationSpecs } from '../direction.mjs';
import { normalizeVoiceRecord, resolveControlWarnings } from '../provider-contract.mjs';
import { registerActiveLocalModelRun, unregisterActiveLocalModelRun } from '../../../orchestrator/src/local-model-lifecycle.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.resolve(HERE, '../../../../scripts/local-tts-worker.py');

export const KOKORO_VOICES = Object.freeze([
  { id: 'af_heart', title: 'Kokoro Heart (US Female)', gender: 'female', languages: ['en', 'en-US'], tags: ['offline', 'warm', 'kokoro'] },
  { id: 'af_bella', title: 'Kokoro Bella (US Female)', gender: 'female', languages: ['en', 'en-US'], tags: ['offline', 'clear', 'kokoro'] },
  { id: 'am_adam', title: 'Kokoro Adam (US Male)', gender: 'male', languages: ['en', 'en-US'], tags: ['offline', 'narrator', 'kokoro'] },
  { id: 'am_michael', title: 'Kokoro Michael (US Male)', gender: 'male', languages: ['en', 'en-US'], tags: ['offline', 'calm', 'kokoro'] },
  { id: 'bf_emma', title: 'Kokoro Emma (UK Female)', gender: 'female', languages: ['en', 'en-GB'], tags: ['offline', 'british', 'kokoro'] },
  { id: 'hm_omega', title: 'Kokoro Omega (Hindi Male)', gender: 'male', languages: ['hi', 'hi-IN'], tags: ['offline', 'hindi', 'kokoro'] },
  { id: 'hf_alpha', title: 'Kokoro Alpha (Hindi Female)', gender: 'female', languages: ['hi', 'hi-IN'], tags: ['offline', 'hindi', 'kokoro'] }
]);

const KOKORO_CAPS = Object.freeze({
  streaming: false,
  emotionTags: 'none',
  supportedEmotions: Object.freeze([]),
  prosody: Object.freeze({ speed: true, volume: false, pitch: false }),
  phonemes: 'text-rewrite',
  multilingual: Object.freeze(['en', 'en-US', 'en-GB', 'hi', 'hi-IN']),
  voiceCloning: false,
  maxCharsPerRequest: 12000,
  requiresApiKey: false,
  estimatedCostPer1kCharsUsd: 0,
  licenseNote: 'Apache-2.0 (Kokoro-82M) + BSD (CMUdict); opt-in local weights (~335 MB).'
});

function findKokoroOnnxModel(dir) {
  for (const name of ['kokoro-v1.0.int8.onnx', 'kokoro-v1.0.fp16.onnx', 'kokoro-v1.0.onnx']) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function detectKokoroInstallation(modelsDir) {
  const candidates = [
    path.join(modelsDir, 'kokoro-82m-filmcraft'),
    path.join(modelsDir, 'kokoro-82m-local')
  ];
  for (const dir of candidates) {
    const onnxPath = findKokoroOnnxModel(dir);
    if (onnxPath && existsSync(path.join(dir, 'voices-v1.0.bin'))) {
      return { modelDir: dir, format: 'onnx', modelId: path.basename(dir), onnxFile: path.basename(onnxPath) };
    }
    if (existsSync(path.join(dir, 'kokoro-v1_0.pth')) && existsSync(path.join(dir, 'voices'))) {
      return { modelDir: dir, format: 'pytorch', modelId: path.basename(dir) };
    }
  }
  return { modelDir: candidates[0], format: null, modelId: path.basename(candidates[0]) };
}

function resolveKokoroPython(modelDir, explicitPython = null) {
  if (explicitPython) return explicitPython;
  if (modelDir) {
    const venvPy = process.platform === 'win32'
      ? path.join(modelDir, '.venv', 'Scripts', 'python.exe')
      : path.join(modelDir, '.venv', 'bin', 'python');
    if (existsSync(venvPy)) return venvPy;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function kokoroChildEnv() {
  if (process.platform !== 'win32') return process.env;
  const espeakDir = 'C:\\Program Files\\eSpeak NG';
  if (!existsSync(espeakDir)) return process.env;
  const curPath = process.env.PATH || '';
  if (curPath.toLowerCase().includes(espeakDir.toLowerCase())) return process.env;
  return { ...process.env, PATH: `${espeakDir};${curPath}` };
}

export function createKokoroLocalProvider({ modelsDir = path.join(os.homedir(), '.motion-studio-models'), pythonExe = null } = {}) {
  const id = 'kokoro-local';

  return {
    id,
    kind: 'local',
    capabilities() {
      return { ...KOKORO_CAPS, supportedEmotions: [], prosody: { ...KOKORO_CAPS.prosody }, multilingual: [...KOKORO_CAPS.multilingual] };
    },
    async checkHealth() {
      const detected = detectKokoroInstallation(modelsDir);
      const py = resolveKokoroPython(detected.modelDir, pythonExe);
      if (!existsSync(WORKER_SCRIPT)) return { available: false, reason: 'Local TTS worker script missing.', quotaRemaining: null };
      if (!detected.format) {
        return {
          available: false,
          reason: 'Kokoro-82M weights not installed (opt-in under Settings → Audio & Narration).',
          modelDir: detected.modelDir,
          quotaRemaining: null
        };
      }
      const probeStmt = detected.format === 'pytorch'
        ? 'import kokoro, soundfile, torch; print("ok")'
        : 'import kokoro_onnx, soundfile; print("ok")';
      const missingHint = detected.format === 'pytorch'
        ? 'Python packages "kokoro", "torch", and "soundfile" are required for the downloaded Hugging Face PyTorch weights (opt-in local dependency).'
        : 'Python packages "kokoro-onnx" and "soundfile" are missing — click Install in Settings → Audio & Narration to install them automatically.';
      try {
        await run(py, ['-c', probeStmt], { timeoutMs: 10_000, env: kokoroChildEnv() });
        return {
          available: true,
          model: detected.modelId,
          format: detected.format,
          modelDir: detected.modelDir,
          pythonPath: py,
          device: 'cpu',
          quotaRemaining: null
        };
      } catch {
        return {
          available: false,
          reason: missingHint,
          format: detected.format,
          modelDir: detected.modelDir,
          pythonPath: py,
          quotaRemaining: null
        };
      }
    },
    async listVoices(query = {}) {
      const lang = String(query.language || '').toLowerCase();
      const items = lang ? KOKORO_VOICES.filter(v => v.languages.some(l => l.toLowerCase().startsWith(lang.split('-')[0]))) : KOKORO_VOICES;
      return { providerId: id, total: items.length, voices: items.map(v => normalizeVoiceRecord({ ...v, license: KOKORO_CAPS.licenseNote }, { providerId: id, defaultModel: 'kokoro-82m-local' })).filter(Boolean) };
    },
    async previewVoice(voiceId, sampleText, ctx = {}) {
      const text = String(sampleText || 'Hello from local Kokoro TTS.').trim().slice(0, 120);
      const outPath = ctx.outputPath || path.join(ctx.projectRoot, 'assets', 'narration', 'previews', `kokoro-${String(voiceId || 'af_heart').replace(/[^a-zA-Z0-9_-]/g, '')}.wav`);
      return this.synthesize({ text, voiceId: voiceId || 'af_heart', outputPath: outPath, projectRoot: ctx.projectRoot }, ctx);
    },
    async synthesize(request, ctx = {}) {
      assertValidSpeechText(request.text);
      const health = await this.checkHealth();
      if (!health.available) throw new Error(health.reason);
      const root = path.resolve(request.projectRoot), output = path.resolve(request.outputPath);
      if (!inside(root, output)) throw new Error('Speech output must remain inside the project workspace.');
      await mkdir(path.dirname(output), { recursive: true });
      const realRoot = await realpath(root), realDir = await realpath(path.dirname(output));
      if (!inside(realRoot, realDir) && realRoot !== realDir) throw new Error('Speech output directory escapes the project workspace.');

      const rewritten = applyPronunciationToText(request.text, parsePronunciationSpecs(request.pronunciation));
      const warnings = resolveControlWarnings({ providerId: id, caps: KOKORO_CAPS, request });
      const runId = process.pid + '-' + Date.now();
      const textFile = path.join(realDir, `.kokoro-${runId}.txt`);
      const tmpWav = path.join(realDir, `.kokoro-${runId}.wav`);
      await writeFile(textFile, rewritten.text.trim(), { encoding: 'utf8', flag: 'wx' });
      const runCtrl = new AbortController();
      const combinedSignal = ctx.signal ? AbortSignal.any([ctx.signal, runCtrl.signal]) : runCtrl.signal;
      registerActiveLocalModelRun('kokoro-local', runCtrl);
      try {
        const speed = Number.isFinite(request.speed) ? Math.max(0.5, Math.min(2.0, request.speed)) : 1.0;
        const py = resolveKokoroPython(health.modelDir, pythonExe);
        await run(py, [WORKER_SCRIPT, '--engine', 'kokoro', '--format', health.format || 'auto', '--model-dir', health.modelDir, '--voice', String(request.voiceId || 'af_heart'), '--speed', String(speed), '--text-file', textFile, '--output', tmpWav], { cwd: realDir, env: kokoroChildEnv(), signal: combinedSignal, timeoutMs: request.timeoutMs ?? 180_000 });
        const audio = await probeAudio(tmpWav, { signal: combinedSignal, label: 'Kokoro-82M speech' });
        const st = await stat(tmpWav);
        await rename(tmpWav, output);
        const sha256 = createHash('sha256').update(await readFile(output)).digest('hex');
        return {
          provider: id, providerId: id, transport: 'local-worker', model: 'kokoro-82m-local',
          voiceId: String(request.voiceId || 'af_heart'), speed, pronunciationApplied: rewritten.applied,
          output, sha256, byteSize: st.size, audio, verified: true, estimatedCostUsd: 0, warnings,
          providerTerms: { free: true, note: KOKORO_CAPS.licenseNote }
        };
      } finally {
        unregisterActiveLocalModelRun('kokoro-local', runCtrl);
        await Promise.all([rm(textFile, { force: true }), rm(tmpWav, { force: true })]);
      }
    }
  };
}
