// Fish Audio adapter wrapping existing fish-audio.mjs under the uniform voice contract.
import path from 'node:path';
import {
  FISH_AUDIO_DEFAULT_BASE_URL,
  FISH_AUDIO_DEFAULT_MODEL,
  FISH_AUDIO_MODELS,
  FISH_AUDIO_TERMS_NOTE,
  generateFishAudioSpeech,
  listFishAudioVoices,
  resolveFishAudioConfig
} from '../fish-audio.mjs';
import {
  CANONICAL_EMOTIONS,
  normalizeVoiceRecord,
  resolveControlWarnings
} from '../provider-contract.mjs';

const FISH_CAPS = Object.freeze({
  streaming: false,
  emotionTags: 'bracket',
  supportedEmotions: [...CANONICAL_EMOTIONS],
  prosody: Object.freeze({ speed: true, volume: true, pitch: false }),
  phonemes: 'text-rewrite',
  multilingual: Object.freeze(['en', 'hi', 'en-IN', 'hi-IN', 'hi-Latn', 'es', 'fr', 'de', 'ja', 'ko', 'zh']),
  voiceCloning: true,
  maxCharsPerRequest: 10000,
  requiresApiKey: true,
  estimatedCostPer1kCharsUsd: 0.0, // default s3-pro-free tier; paid tiers vary by plan
  licenseNote: FISH_AUDIO_TERMS_NOTE
});

export function createFishAudioProvider({ defaultEnv = process.env } = {}) {
  const id = 'fish-audio';
  return {
    id,
    kind: 'cloud',
    capabilities() {
      return { ...FISH_CAPS, prosody: { ...FISH_CAPS.prosody }, multilingual: [...FISH_CAPS.multilingual] };
    },
    async checkHealth({ env = defaultEnv, secretStore = null, baseUrl, authMode, transport, mcpUrl, mcpTool } = {}) {
      try {
        const storedKey = typeof secretStore?.getSecret === 'function' ? await secretStore.getSecret('FISH_AUDIO_API_KEY') : null;
        const storedTok = typeof secretStore?.getSecret === 'function' ? await secretStore.getSecret('FISH_AUDIO_AUTH_TOKEN') : null;
        const cfg = resolveFishAudioConfig(env, {
          apiKey: storedKey || undefined,
          authToken: storedTok || undefined,
          authMode,
          transport,
          baseUrl,
          mcpUrl,
          mcpTool
        });
        return { available: true, model: cfg.model, transport: cfg.transport, baseUrl: cfg.baseUrl, mcpUrl: cfg.mcpUrl || null, authMode: cfg.authMode, quotaRemaining: null };
      } catch (err) {
        return { available: false, reason: err?.message || 'Fish Audio credentials missing.', quotaRemaining: null };
      }
    },
    async listVoices(query = {}, ctx = {}) {
      const res = await listFishAudioVoices({
        query: query.query,
        language: query.language,
        self: query.self === true,
        sortBy: query.sortBy || 'score',
        pageSize: query.pageSize || 15,
        pageNumber: query.pageNumber || 1,
        baseUrl: ctx.baseUrl,
        authMode: ctx.authMode,
        apiKey: ctx.apiKey,
        authToken: ctx.authToken,
        fetchImpl: ctx.fetchImpl,
        env: ctx.env || defaultEnv,
        secretStore: ctx.secretStore || null,
        signal: ctx.signal
      });
      return {
        providerId: id,
        total: res.total,
        recommendedModels: [...FISH_AUDIO_MODELS],
        voices: res.voices.map(v => normalizeVoiceRecord(v, { providerId: id, defaultModel: FISH_AUDIO_DEFAULT_MODEL })).filter(Boolean)
      };
    },
    async previewVoice(voiceId, sampleText, ctx = {}) {
      const text = String(sampleText || 'Namaste! Welcome to Motion Studio.').trim().slice(0, 120);
      const outPath = ctx.outputPath || path.join(ctx.projectRoot, 'assets', 'narration', 'previews', `fish-${String(voiceId || 'default').replace(/[^a-zA-Z0-9_-]/g, '')}.wav`);
      return this.synthesize({
        text,
        voiceId,
        model: ctx.model || FISH_AUDIO_DEFAULT_MODEL,
        outputPath: outPath,
        projectRoot: ctx.projectRoot
      }, ctx);
    },
    async synthesize(request, ctx = {}) {
      const warnings = resolveControlWarnings({ providerId: id, caps: FISH_CAPS, request });
      const receipt = await generateFishAudioSpeech(request.text, {
        outputPath: request.outputPath,
        projectRoot: request.projectRoot,
        signal: ctx.signal || request.signal,
        timeoutMs: request.timeoutMs ?? ctx.timeoutMs ?? 120_000,
        apiKey: ctx.apiKey,
        authToken: ctx.authToken,
        authMode: ctx.authMode,
        transport: ctx.transport,
        baseUrl: ctx.baseUrl || FISH_AUDIO_DEFAULT_BASE_URL,
        mcpUrl: ctx.mcpUrl,
        mcpTool: ctx.mcpTool,
        model: request.model || ctx.model || FISH_AUDIO_DEFAULT_MODEL,
        voiceId: request.voiceId || ctx.voiceId,
        format: request.format,
        sampleRate: request.sampleRate,
        mp3Bitrate: request.mp3Bitrate,
        opusBitrate: request.opusBitrate,
        chunkLength: request.chunkLength,
        latency: request.latency,
        normalize: request.normalize,
        repetitionPenalty: request.repetitionPenalty,
        normalizeLoudness: request.normalizeLoudness,
        speed: request.speed,
        volume: request.volume,
        emotion: request.emotion,
        temperature: request.temperature,
        topP: request.topP,
        locale: request.locale,
        pronunciation: request.pronunciation,
        fetchImpl: ctx.fetchImpl,
        mcpClientFactory: ctx.mcpClientFactory,
        env: ctx.env || defaultEnv,
        secretStore: ctx.secretStore || null
      });
      return {
        ...receipt,
        providerId: id,
        estimatedCostUsd: receipt.model === 's3-pro-free' ? 0 : null,
        warnings
      };
    }
  };
}
