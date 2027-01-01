// Gemini 3.8 Flash TTS adapter (Interactions API v1beta/interactions).
// Verified live in Motion Studio against https://generativelanguage.googleapis.com/v1beta/interactions
// using speech_config: [{ voice: "<prebuiltName>" }] and store: false.
// Never logs, echoes, or writes GEMINI_API_KEY anywhere.

import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assertValidSpeechText, inside, probeAudio, run } from '../index.mjs';
import { applyPronunciationToText, parsePronunciationSpecs, validateLocaleTag } from '../direction.mjs';
import { normalizeVoiceRecord, resolveControlWarnings } from '../provider-contract.mjs';

export const GEMINI_TTS_DEFAULT_MODEL = 'gemini-3.8-flash-tts';
export const GEMINI_TTS_MODELS = Object.freeze(['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts']);
export const GEMINI_TTS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';

export const GEMINI_PREBUILT_VOICES = Object.freeze([
  { id: 'Puck', title: 'Puck (Upbeat Storyteller)', gender: 'male', languages: ['en', 'hi', 'en-IN', 'hi-IN', 'hi-Latn'], tags: ['upbeat', 'explainer', 'conversational'] },
  { id: 'Kore', title: 'Kore (Firm Clear)', gender: 'female', languages: ['en', 'hi', 'en-IN', 'hi-IN', 'hi-Latn'], tags: ['firm', 'clear', 'explainer'] },
  { id: 'Charon', title: 'Charon (Informative)', gender: 'male', languages: ['en', 'hi', 'en-IN', 'hi-IN'], tags: ['informative', 'documentary'] },
  { id: 'Aoede', title: 'Aoede (Breezy Warm)', gender: 'female', languages: ['en', 'hi', 'en-IN', 'hi-IN'], tags: ['breezy', 'warm', 'storytelling'] },
  { id: 'Fenrir', title: 'Fenrir (Excitable Energetic)', gender: 'male', languages: ['en', 'hi', 'en-IN', 'hi-IN'], tags: ['energetic', 'shorts', 'reels'] },
  { id: 'Sulafat', title: 'Sulafat (Warm Friendly)', gender: 'female', languages: ['en', 'hi', 'en-IN', 'hi-IN'], tags: ['warm', 'friendly'] },
  { id: 'Algenib', title: 'Algenib (Gravelly Dramatic)', gender: 'male', languages: ['en', 'hi', 'en-IN'], tags: ['dramatic', 'deep'] },
  { id: 'Gacrux', title: 'Gacrux (Mature Measured)', gender: 'female', languages: ['en', 'hi', 'en-IN'], tags: ['mature', 'calm'] }
]);

const GEMINI_CAPS = Object.freeze({
  streaming: false,
  emotionTags: 'angle',
  supportedEmotions: Object.freeze(['warm', 'excited', 'calm', 'serious', 'laughing', 'sigh']),
  prosody: Object.freeze({ speed: false, volume: false, pitch: false }),
  phonemes: 'text-rewrite',
  multilingual: Object.freeze(['en', 'hi', 'en-IN', 'hi-IN', 'hi-Latn', 'es', 'fr', 'de', 'ja', 'ko']),
  voiceCloning: false,
  maxCharsPerRequest: 8000,
  requiresApiKey: true,
  estimatedCostPer1kCharsUsd: null,
  licenseNote: 'Google Gemini API Terms of Service; requires GEMINI_API_KEY.'
});

async function resolveGeminiKey({ env, secretStore, apiKey }) {
  if (typeof apiKey === 'string' && apiKey.trim()) return apiKey.trim();
  if (typeof env?.GEMINI_API_KEY === 'string' && env.GEMINI_API_KEY.trim()) return env.GEMINI_API_KEY.trim();
  if (typeof secretStore?.getSecret === 'function') {
    const s = await secretStore.getSecret('GEMINI_API_KEY').catch(() => null);
    if (typeof s === 'string' && s.trim()) return s.trim();
  }
  return '';
}

function extractAudioFromInteractions(data) {
  for (const step of Array.isArray(data?.steps) ? data.steps : []) {
    for (const content of Array.isArray(step?.content) ? step.content : []) {
      if (content?.type === 'audio' && typeof content?.data === 'string' && content.data.length > 0) {
        return { bytes: Buffer.from(content.data, 'base64'), mimeType: content.mime_type || 'audio/wav' };
      }
    }
  }
  throw new Error('Gemini TTS response contained no audio content block.');
}

function buildInlinePauseText(text, pauseAfterMs) {
  const base = String(text || '').trim();
  if (!Number.isFinite(pauseAfterMs) || pauseAfterMs <= 0) return base;
  return base + (pauseAfterMs >= 700 ? ' <long pause>' : ' <short pause>');
}

export function createGeminiTtsProvider({ defaultEnv = process.env } = {}) {
  const id = 'gemini-tts';
  return {
    id,
    kind: 'cloud',
    capabilities() {
      return {
        ...GEMINI_CAPS,
        supportedEmotions: [...GEMINI_CAPS.supportedEmotions],
        prosody: { ...GEMINI_CAPS.prosody },
        multilingual: [...GEMINI_CAPS.multilingual]
      };
    },
    async checkHealth({ env = defaultEnv, secretStore = null, apiKey } = {}) {
      const key = await resolveGeminiKey({ env, secretStore, apiKey });
      if (!key) return { available: false, reason: 'GEMINI_API_KEY is not configured in env or secretStore.', quotaRemaining: null };
      return { available: true, model: GEMINI_TTS_DEFAULT_MODEL, endpoint: GEMINI_TTS_ENDPOINT, quotaRemaining: null };
    },
    async listVoices(query = {}) {
      const q = String(query.query || '').trim().toLowerCase();
      const lang = String(query.language || '').trim().toLowerCase();
      let items = GEMINI_PREBUILT_VOICES;
      if (q) items = items.filter(v => (v.title + ' ' + v.tags.join(' ')).toLowerCase().includes(q));
      if (lang) items = items.filter(v => v.languages.some(l => l.toLowerCase().startsWith(lang.split('-')[0])));
      return {
        providerId: id,
        total: items.length,
        recommendedModels: [...GEMINI_TTS_MODELS],
        voices: items.map(v => normalizeVoiceRecord(v, { providerId: id, defaultModel: GEMINI_TTS_DEFAULT_MODEL })).filter(Boolean)
      };
    },
    async previewVoice(voiceId, sampleText, ctx = {}) {
      const text = String(sampleText || 'Namaste! Welcome to Motion Studio.').trim().slice(0, 120);
      const outPath = ctx.outputPath || path.join(ctx.projectRoot, 'assets', 'narration', 'previews', `gemini-${String(voiceId || 'Puck').replace(/[^a-zA-Z0-9_-]/g, '')}.wav`);
      return this.synthesize({ text, voiceId: voiceId || 'Puck', outputPath: outPath, projectRoot: ctx.projectRoot }, ctx);
    },
    async synthesize(request, ctx = {}) {
      assertValidSpeechText(request.text);
      if (typeof request.projectRoot !== 'string' || !request.projectRoot.trim() || typeof request.outputPath !== 'string' || !request.outputPath.trim()) {
        throw new Error('A projectRoot and outputPath are required for Gemini TTS generation.');
      }
      const key = await resolveGeminiKey({ env: ctx.env || defaultEnv, secretStore: ctx.secretStore || null, apiKey: ctx.apiKey });
      if (!key) throw new Error('GEMINI_API_KEY is required for Gemini TTS (set in environment or secretStore).');
      const root = path.resolve(request.projectRoot);
      const output = path.resolve(request.outputPath);
      if (!inside(root, output)) throw new Error('Speech output must remain inside the project workspace.');
      await mkdir(path.dirname(output), { recursive: true });
      const realRoot = await realpath(root);
      const realDir = await realpath(path.dirname(output));
      if (!inside(realRoot, realDir) && realRoot !== realDir) throw new Error('Speech output directory escapes the project workspace.');

      if (request.locale !== undefined) validateLocaleTag(request.locale);
      const pronunciationSpecs = parsePronunciationSpecs(request.pronunciation);
      const rewritten = applyPronunciationToText(request.text, pronunciationSpecs);
      // Gemini TTS treats text verbatim: never prepend bracket style cues!
      const transcript = buildInlinePauseText(rewritten.text, request.pauseAfterMs);
      const warnings = resolveControlWarnings({ providerId: id, caps: GEMINI_CAPS, request });
      const model = request.model || ctx.model || GEMINI_TTS_DEFAULT_MODEL;
      const voice = String(request.voiceId || ctx.voiceId || 'Puck').trim();
      const timeoutMs = request.timeoutMs ?? ctx.timeoutMs ?? 90_000;
      const fetchImpl = ctx.fetchImpl || fetch;

      const runId = process.pid + '-' + Date.now();
      const rawOutput = path.join(realDir, `.speech-gemini-source-${runId}.wav`);
      const processedOutput = path.join(realDir, `.speech-gemini-out-${runId}.wav`);
      try {
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const activeSignal = ctx.signal ? AbortSignal.any([ctx.signal, timeoutSignal]) : timeoutSignal;
        const response = await fetchImpl(GEMINI_TTS_ENDPOINT, {
          method: 'POST',
          headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            input: transcript,
            response_modalities: ['audio'],
            store: false,
            generation_config: { speech_config: [{ voice }] }
          }),
          signal: activeSignal
        });
        if (!response.ok) {
          let message = 'request failed';
          try { const d = await response.json(); if (typeof d?.error?.message === 'string') message = d.error.message; } catch {}
          throw new Error(`Gemini TTS API returned ${response.status}: ${message}`);
        }
        const json = await response.json();
        const { bytes } = extractAudioFromInteractions(json);
        await writeFile(rawOutput, bytes, { flag: 'wx' });
        const sourceAudio = await probeAudio(rawOutput, { signal: ctx.signal, label: 'Gemini TTS speech' });

        // Leading/trailing silence trim only + optional atempo/volume post-processing
        const af = ['silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse'];
        if (Number.isFinite(request.speed) && request.speed !== 1) {
          const clamped = Math.max(0.5, Math.min(2.0, request.speed));
          af.push(`atempo=${clamped.toFixed(4)}`);
        }
        if (Number.isFinite(request.volume) && request.volume !== 0) {
          af.push(`volume=${Math.max(-20, Math.min(20, request.volume)).toFixed(2)}dB`);
        }
        await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', rawOutput, '-af', af.join(','), '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', processedOutput], { cwd: realDir, signal: ctx.signal, timeoutMs });
        const audio = await probeAudio(processedOutput, { signal: ctx.signal, label: 'Gemini TTS speech' });
        const outStat = await stat(processedOutput);
        if (!outStat.isFile() || outStat.size === 0) throw new Error('Processed Gemini TTS output is empty.');
        await rename(processedOutput, output);
        const sha256 = createHash('sha256').update(await readFile(output)).digest('hex');
        return {
          provider: id,
          providerId: id,
          transport: 'api',
          endpoint: GEMINI_TTS_ENDPOINT,
          model,
          voiceId: voice,
          speed: request.speed ?? null,
          volume: request.volume ?? null,
          emotion: request.emotion ?? null,
          locale: request.locale ?? null,
          pronunciationApplied: rewritten.applied,
          output,
          sha256,
          byteSize: outStat.size,
          audio,
          sourceAudioDurationSeconds: sourceAudio.durationSeconds,
          trailingSilenceTrimmed: Math.max(0, sourceAudio.durationSeconds - audio.durationSeconds),
          verified: true,
          estimatedCostUsd: null,
          warnings,
          providerTerms: { free: false, note: GEMINI_CAPS.licenseNote }
        };
      } finally {
        await Promise.all([rm(rawOutput, { force: true }), rm(processedOutput, { force: true })]);
      }
    }
  };
}
