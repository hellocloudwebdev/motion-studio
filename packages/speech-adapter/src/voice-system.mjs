// Unified factory assembling all Motion Studio speech adapters, searchable Voice Registry,
// capability-aware Provider Router (circuit breaker + retries + cost ledger), and exports.

import os from 'node:os';
import path from 'node:path';
import { createFishAudioProvider } from './providers/fish-audio-provider.mjs';
import { createGeminiTtsProvider } from './providers/gemini-tts-provider.mjs';
import { createKokoroLocalProvider } from './providers/kokoro-provider.mjs';
import { createOsLocalProvider } from './providers/os-local-provider.mjs';
import { createQwen3TtsLocalProvider } from './providers/qwen3-tts-provider.mjs';
import { createVoiceRegistry } from './voice-registry.mjs';
import { createAudioUsageLedger, createSpeechProviderRouter } from './provider-router.mjs';

export function createDefaultVoiceSystem({
  env = process.env,
  modelsDir = path.join(os.homedir(), '.motion-studio-models'),
  usageStoreFile = null,
  hardwareProbe = null,
  qwenModelId = 'qwen3-tts-0.6b'
} = {}) {
  const registry = createVoiceRegistry([
    createFishAudioProvider({ defaultEnv: env }),
    createGeminiTtsProvider({ defaultEnv: env }),
    createKokoroLocalProvider({ modelsDir }),
    createQwen3TtsLocalProvider({ modelsDir, modelId: qwenModelId, hardwareProbe }),
    createOsLocalProvider({ defaultEnv: env })
  ]);
  const usageLedger = createAudioUsageLedger({ storeFile: usageStoreFile });
  const router = createSpeechProviderRouter({ registry, usageLedger });
  return { registry, router, usageLedger };
}

export { CANONICAL_EMOTIONS, assertSpeechProviderAdapter, normalizeVoiceRecord, resolveControlWarnings } from './provider-contract.mjs';
export { detectSegmentLanguage, segmentByLanguage, isVoiceCompatibleWithLanguage } from './multilingual.mjs';
export { normalizePronunciationEntry, mergePronunciationDictionaries, applyLayeredPronunciation } from './pronunciation.mjs';
export { normalizeVoiceProfile, voiceIdentityDigest, upsertCharacterVoiceProfile, checkVoiceContinuity } from './character-profiles.mjs';
export { createVoiceRegistry } from './voice-registry.mjs';
export { computeSynthesisIdempotencyKey, isTransientProviderError, createAudioUsageLedger, createSpeechProviderRouter } from './provider-router.mjs';
export { createAudioJobQueue } from './audio-job-queue.mjs';
export { evaluateSpeakingPace, runAudioQaChecks } from './audio-qa.mjs';
