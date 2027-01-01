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

export function createKokoroLocalProvider({ modelsDir = path.join(os.homedir(), '.motion-studio-models'), pythonExe = null } = {}) {
  const id = 'kokoro-local';
  const py = pythonExe || (process.platform === 'win32' ? 'python' : 'python3');

  return {
    id,
    kind: 'local',
    capabilities() {
      return { ...KOKORO_CAPS, supportedEmotions: [], prosody: { ...KOKORO_CAPS.prosody }, multilingual: [...KOKORO_CAPS.multilingual] };
    },
    async checkHealth() {
      const modelRoot = path.join(modelsDir, 'kokoro-82m-local');
      if (!existsSync(WORKER_SCRIPT)) return { available: false, reason: 'Local TTS worker script missing.', quotaRemaining: null };
      if (!existsSync(modelRoot)) {
        return { available: false, reason: 'Kokoro-82M weights not installed (opt-in under Settings → Models).', modelDir: modelRoot, quotaRemaining: null };
      }
      try {
        await run(py, ['-c', 'import kokoro_onnx; print("ok")'], { timeoutMs: 10_000 });
        return { available: true, model: 'kokoro-82m-local', modelDir: modelRoot, device: 'cpu', quotaRemaining: null };
      } catch {
        return { available: false, reason: 'Python package "kokoro-onnx" is not installed (opt-in local dependency).', modelDir: modelRoot, quotaRemaining: null };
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
      try {
        const speed = Number.isFinite(request.speed) ? Math.max(0.5, Math.min(2.0, request.speed)) : 1.0;
        await run(py, [WORKER_SCRIPT, '--engine', 'kokoro', '--model-dir', health.modelDir, '--voice', String(request.voiceId || 'af_heart'), '--speed', String(speed), '--text-file', textFile, '--output', tmpWav], { cwd: realDir, signal: ctx.signal, timeoutMs: request.timeoutMs ?? 180_000 });
        const audio = await probeAudio(tmpWav, { signal: ctx.signal, label: 'Kokoro-82M speech' });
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
        await Promise.all([rm(textFile, { force: true }), rm(tmpWav, { force: true })]);
      }
    }
  };
}
