// Canonical provider-independent contract for Motion Studio speech/voice adapters.
// Zero external dependencies; zero provider-specific branching in agents.

export const VOICE_CONTRACT_VERSION = '1.0.0';

export const CANONICAL_EMOTIONS = Object.freeze([
  'neutral', 'warm', 'excited', 'happy', 'calm', 'serious', 'curious',
  'sad', 'angry', 'whisper', 'urgent', 'playful', 'laughing', 'sigh'
]);

const EMOTION_SET = new Set(CANONICAL_EMOTIONS);
const REQUIRED_METHODS = ['capabilities', 'checkHealth', 'listVoices', 'previewVoice', 'synthesize'];

export function assertSpeechProviderAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new Error('Speech provider adapter must be an object.');
  }
  if (typeof adapter.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,48}$/.test(adapter.id)) {
    throw new Error(`Invalid speech provider id: ${String(adapter.id)}`);
  }
  if (!['cloud', 'local', 'host'].includes(adapter.kind)) {
    throw new Error(`Speech provider "${adapter.id}" kind must be "cloud", "local", or "host".`);
  }
  for (const method of REQUIRED_METHODS) {
    if (typeof adapter[method] !== 'function') {
      throw new Error(`Speech provider "${adapter.id}" is missing required method: ${method}().`);
    }
  }
  return adapter;
}

export function normalizeVoiceRecord(raw, { providerId, defaultModel = null } = {}) {
  const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const languages = Array.isArray(raw?.languages)
    ? [...new Set(raw.languages.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()))]
    : [];
  const tags = Array.isArray(raw?.tags)
    ? [...new Set(raw.tags.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().toLowerCase()))].slice(0, 16)
    : [];
  return {
    key: `${providerId}:${id}`,
    providerId,
    voiceId: id,
    model: typeof raw?.model === 'string' && raw.model.trim() ? raw.model.trim() : defaultModel,
    title: typeof raw?.title === 'string' && raw.title.trim() ? raw.title.trim() : id,
    languages,
    accent: typeof raw?.accent === 'string' && raw.accent.trim() ? raw.accent.trim() : null,
    gender: typeof raw?.gender === 'string' && raw.gender.trim() ? raw.gender.trim().toLowerCase() : null,
    styles: Array.isArray(raw?.styles) ? raw.styles.filter(x => typeof x === 'string' && x.trim()) : tags,
    tags,
    author: typeof raw?.author === 'string' ? raw.author : '',
    likeCount: Number.isFinite(raw?.likeCount) ? raw.likeCount : 0,
    taskCount: Number.isFinite(raw?.taskCount) ? raw.taskCount : 0,
    isPrivate: raw?.isPrivate === true,
    previewUrl: typeof raw?.previewUrl === 'string' ? raw.previewUrl : null,
    license: typeof raw?.license === 'string' && raw.license.trim() ? raw.license.trim() : 'provider-terms'
  };
}

export function unsupportedControlWarning(control, providerId, fallbackApplied = 'ignored') {
  return {
    code: 'UNSUPPORTED_CONTROL',
    control,
    provider: providerId,
    fallbackApplied,
    message: `Provider "${providerId}" does not natively support "${control}"; fallback applied: ${fallbackApplied}.`
  };
}

export function normalizeEmotion(emotion) {
  if (emotion === undefined || emotion === null || String(emotion).trim() === '') return null;
  const cleaned = String(emotion).trim().replace(/^\[+|\]+$/g, '').trim().toLowerCase();
  return cleaned || null;
}

export function isCanonicalEmotion(emotion) {
  const n = normalizeEmotion(emotion);
  return Boolean(n && EMOTION_SET.has(n));
}

export function resolveControlWarnings({ providerId, caps, request }) {
  const warnings = [];
  if (request.emotion && caps.emotionTags === 'none') {
    warnings.push(unsupportedControlWarning('emotion', providerId, 'pacing-only'));
  }
  if (request.emotion && caps.emotionTags !== 'none' && Array.isArray(caps.supportedEmotions) && caps.supportedEmotions.length > 0) {
    const em = normalizeEmotion(request.emotion);
    if (em && !caps.supportedEmotions.includes(em)) {
      warnings.push(unsupportedControlWarning(`emotion:${em}`, providerId, 'pass-through-hint'));
    }
  }
  if (request.volume !== undefined && request.volume !== null && !caps.prosody?.volume) {
    warnings.push(unsupportedControlWarning('volume', providerId, 'ffmpeg-gain-post'));
  }
  if (request.pitch !== undefined && request.pitch !== null && !caps.prosody?.pitch) {
    warnings.push(unsupportedControlWarning('pitch', providerId, 'ignored'));
  }
  if (Array.isArray(request.phonemes) && request.phonemes.length > 0 && caps.phonemes !== 'ipa-ssml') {
    warnings.push(unsupportedControlWarning('phonemes', providerId, caps.phonemes === 'text-rewrite' ? 'text-rewrite-fallback' : 'ignored'));
  }
  return warnings;
}
