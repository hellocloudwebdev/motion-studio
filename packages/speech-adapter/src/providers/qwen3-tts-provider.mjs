// Opt-in standalone Qwen3-TTS local adapter (Apache-2.0, 0.6B ~2.52 GB / 1.7B ~4.54 GB).
// Hardware-aware (CUDA/MPS/CPU), never auto-downloads weights, shell: false fixed argv.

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

export const QWEN3_TTS_MODELS = Object.freeze({
  'qwen3-tts-0.6b': { sizeLabel: '~2.52 GB', minVramMb: 4096, supportsInstruction: false },
  'qwen3-tts-1.7b': { sizeLabel: '~4.54 GB', minVramMb: 6144, supportsInstruction: true }
});

const QWEN_VOICES = Object.freeze([
  { id: 'default_narrator', title: 'Qwen3 Default Narrator', languages: ['en', 'hi', 'zh', 'ja', 'ko', 'fr', 'de', 'es'], tags: ['offline', 'multilingual', 'qwen3'] },
  { id: 'warm_storyteller', title: 'Qwen3 Warm Storyteller', languages: ['en', 'hi', 'zh', 'ja', 'ko'], tags: ['offline', 'warm', 'storytelling', 'qwen3'] }
]);

const QWEN_CAPS = Object.freeze({
  streaming: false,
  emotionTags: 'prompt',
  supportedEmotions: Object.freeze(['neutral', 'warm', 'excited', 'calm', 'serious', 'happy', 'sad']),
  prosody: Object.freeze({ speed: true, volume: false, pitch: false }),
  phonemes: 'text-rewrite',
  multilingual: Object.freeze(['en', 'hi', 'en-IN', 'hi-IN', 'zh', 'ja', 'ko', 'fr', 'de', 'es']),
  voiceCloning: true,
  maxCharsPerRequest: 10000,
  requiresApiKey: false,
  estimatedCostPer1kCharsUsd: 0,
  licenseNote: 'Apache-2.0 (Qwen3-TTS, Alibaba Cloud); opt-in local weights (0.6B ~2.52 GB, 1.7B ~4.54 GB).'
});

export function createQwen3TtsLocalProvider({ modelsDir = path.join(os.homedir(), '.motion-studio-models'), modelId = 'qwen3-tts-0.6b', pythonExe = null, hardwareProbe = null } = {}) {
  const id = 'qwen3-tts-local';
  const py = pythonExe || (process.platform === 'win32' ? 'python' : 'python3');
  const activeModel = QWEN3_TTS_MODELS[modelId] ? modelId : 'qwen3-tts-0.6b';

  return {
    id,
    kind: 'local',
    capabilities() {
      const spec = QWEN3_TTS_MODELS[activeModel];
      return {
        ...QWEN_CAPS,
        emotionTags: spec.supportsInstruction ? 'prompt' : 'none',
        supportedEmotions: spec.supportsInstruction ? [...QWEN_CAPS.supportedEmotions] : [],
        prosody: { ...QWEN_CAPS.prosody },
        multilingual: [...QWEN_CAPS.multilingual]
      };
    },
    async checkHealth() {
      const modelRoot = path.join(modelsDir, activeModel);
      if (!existsSync(WORKER_SCRIPT)) return { available: false, reason: 'Local TTS worker script missing.', quotaRemaining: null };
      if (!existsSync(modelRoot)) {
        return { available: false, reason: `${activeModel} weights not installed (opt-in under Settings → Models, ${QWEN3_TTS_MODELS[activeModel].sizeLabel}).`, modelDir: modelRoot, quotaRemaining: null };
      }
      const hw = typeof hardwareProbe === 'function' ? await hardwareProbe() : { device: 'cpu', vramMb: 0 };
      try {
        await run(py, ['-c', 'import qwen_tts; print("ok")'], { timeoutMs: 12_000 });
        return { available: true, model: activeModel, modelDir: modelRoot, device: hw.device || 'cpu', vramMb: hw.vramMb || 0, gpuRecommended: (hw.vramMb || 0) < QWEN3_TTS_MODELS[activeModel].minVramMb, quotaRemaining: null };
      } catch {
        return { available: false, reason: 'Python package "qwen-tts" is not installed (opt-in local dependency).', modelDir: modelRoot, device: hw.device || 'cpu', quotaRemaining: null };
      }
    },
    async listVoices(query = {}) {
      const lang = String(query.language || '').toLowerCase();
      const items = lang ? QWEN_VOICES.filter(v => v.languages.some(l => l.toLowerCase().startsWith(lang.split('-')[0]))) : QWEN_VOICES;
      return { providerId: id, total: items.length, voices: items.map(v => normalizeVoiceRecord({ ...v, license: QWEN_CAPS.licenseNote }, { providerId: id, defaultModel: activeModel })).filter(Boolean) };
    },
    async previewVoice(voiceId, sampleText, ctx = {}) {
      const text = String(sampleText || 'Hello from local Qwen3 TTS.').trim().slice(0, 120);
      const outPath = ctx.outputPath || path.join(ctx.projectRoot, 'assets', 'narration', 'previews', `qwen3-${String(voiceId || 'default').replace(/[^a-zA-Z0-9_-]/g, '')}.wav`);
      return this.synthesize({ text, voiceId, outputPath: outPath, projectRoot: ctx.projectRoot }, ctx);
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
      const warnings = resolveControlWarnings({ providerId: id, caps: this.capabilities(), request });
      if (health.gpuRecommended) {
        warnings.push({ code: 'CPU_FALLBACK_SLOW', control: 'device', provider: id, fallbackApplied: 'cpu', message: `${activeModel} recommends >= ${QWEN3_TTS_MODELS[activeModel].minVramMb} MB VRAM; running on CPU may be slow.` });
      }
      const runId = process.pid + '-' + Date.now();
      const textFile = path.join(realDir, `.qwen3-${runId}.txt`);
      const tmpWav = path.join(realDir, `.qwen3-${runId}.wav`);
      await writeFile(textFile, rewritten.text.trim(), { encoding: 'utf8', flag: 'wx' });
      try {
        const args = [
          WORKER_SCRIPT, '--engine', 'qwen3', '--model-dir', health.modelDir,
          '--voice', String(request.voiceId || 'default_narrator'),
          '--device', health.device || 'cpu',
          '--text-file', textFile, '--output', tmpWav
        ];
        if (QWEN3_TTS_MODELS[activeModel].supportsInstruction && request.emotion) args.push('--style', String(request.emotion));
        await run(py, args, { cwd: realDir, signal: ctx.signal, timeoutMs: request.timeoutMs ?? 300_000 });
        const audio = await probeAudio(tmpWav, { signal: ctx.signal, label: 'Qwen3-TTS speech' });
        const st = await stat(tmpWav);
        await rename(tmpWav, output);
        const sha256 = createHash('sha256').update(await readFile(output)).digest('hex');
        return {
          provider: id, providerId: id, transport: 'local-worker', model: activeModel,
          voiceId: String(request.voiceId || 'default_narrator'), device: health.device || 'cpu',
          pronunciationApplied: rewritten.applied, output, sha256, byteSize: st.size, audio,
          verified: true, estimatedCostUsd: 0, warnings,
          providerTerms: { free: true, note: QWEN_CAPS.licenseNote }
        };
      } finally {
        await Promise.all([rm(textFile, { force: true }), rm(tmpWav, { force: true })]);
      }
    }
  };
}
