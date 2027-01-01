// OS offline speech fallback adapter (windows-sapi / macos-say / espeak).
import path from 'node:path';
import { generateSpeech, resolveSpeechCommand } from '../index.mjs';
import { applyPronunciationToText, parsePronunciationSpecs } from '../direction.mjs';
import { normalizeVoiceRecord, resolveControlWarnings } from '../provider-contract.mjs';

const OS_CAPS = Object.freeze({
  streaming: false,
  emotionTags: 'none',
  supportedEmotions: Object.freeze([]),
  prosody: Object.freeze({ speed: false, volume: false, pitch: false }),
  phonemes: 'text-rewrite',
  multilingual: Object.freeze(['en']),
  voiceCloning: false,
  maxCharsPerRequest: 50000,
  requiresApiKey: false,
  estimatedCostPer1kCharsUsd: 0,
  licenseNote: 'Built-in OS speech synthesizer; offline, zero external cost.'
});

export function createOsLocalProvider({ platform = process.platform, defaultEnv = process.env } = {}) {
  const id = 'os-local';
  return {
    id,
    kind: 'local',
    capabilities() {
      return { ...OS_CAPS, supportedEmotions: [], prosody: { ...OS_CAPS.prosody }, multilingual: [...OS_CAPS.multilingual] };
    },
    async checkHealth({ env = defaultEnv } = {}) {
      try {
        const info = resolveSpeechCommand(platform, env);
        return { available: true, engine: info.provider, quotaRemaining: null };
      } catch (err) {
        return { available: false, reason: err?.message || 'OS TTS unavailable.', quotaRemaining: null };
      }
    },
    async listVoices() {
      const info = resolveSpeechCommand(platform, defaultEnv);
      const voice = normalizeVoiceRecord({
        id: 'default',
        title: `OS Default (${info.provider})`,
        languages: ['en'],
        tags: ['offline', 'local', 'builtin'],
        license: OS_CAPS.licenseNote
      }, { providerId: id, defaultModel: info.provider });
      return { providerId: id, total: 1, voices: voice ? [voice] : [] };
    },
    async previewVoice(_voiceId, sampleText, ctx = {}) {
      const text = String(sampleText || 'Offline speech preview.').trim().slice(0, 120);
      const outPath = ctx.outputPath || path.join(ctx.projectRoot, 'assets', 'narration', 'previews', 'os-local-default.wav');
      return this.synthesize({ text, outputPath: outPath, projectRoot: ctx.projectRoot }, ctx);
    },
    async synthesize(request, ctx = {}) {
      const specs = parsePronunciationSpecs(request.pronunciation);
      const rewritten = applyPronunciationToText(request.text, specs);
      const warnings = resolveControlWarnings({ providerId: id, caps: OS_CAPS, request });
      const receipt = await generateSpeech(rewritten.text, {
        outputPath: request.outputPath,
        projectRoot: request.projectRoot,
        signal: ctx.signal || request.signal,
        timeoutMs: request.timeoutMs ?? ctx.timeoutMs ?? 120_000
      });
      return {
        ...receipt,
        providerId: id,
        voiceId: 'default',
        pronunciationApplied: rewritten.applied,
        estimatedCostUsd: 0,
        warnings,
        providerTerms: { free: true, note: OS_CAPS.licenseNote }
      };
    }
  };
}
