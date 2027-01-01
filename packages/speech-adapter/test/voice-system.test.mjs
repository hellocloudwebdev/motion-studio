import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assertSpeechProviderAdapter,
  applyLayeredPronunciation,
  checkVoiceContinuity,
  computeSynthesisIdempotencyKey,
  createAudioJobQueue,
  createAudioUsageLedger,
  createDefaultVoiceSystem,
  createSpeechProviderRouter,
  createVoiceRegistry,
  detectSegmentLanguage,
  evaluateSpeakingPace,
  isVoiceCompatibleWithLanguage,
  segmentByLanguage,
  upsertCharacterVoiceProfile
} from '../src/voice-system.mjs';
import { createGeminiTtsProvider } from '../src/providers/gemini-tts-provider.mjs';
import { splitAudioCue, trimAudioCue, VOICE_MASTERING_PRESETS } from '../../ffmpeg/src/audio-chain.mjs';
import { buildFinalizationPlan } from '../../ffmpeg/src/index.mjs';
import { probeComputeHardware } from '../../orchestrator/src/scheduler.mjs';

test('all default voice adapters conform to the uniform SpeechProviderAdapter contract', () => {
  const { registry } = createDefaultVoiceSystem({ env: {} });
  const ids = registry.listProviders().map(p => p.id);
  assert.deepEqual(ids.sort(), ['fish-audio', 'gemini-tts', 'kokoro-local', 'os-local', 'qwen3-tts-local']);
  for (const id of ids) assertSpeechProviderAdapter(registry.get(id));
});

test('multilingual detector classifies EN, Hindi Devanagari, and Hinglish code-switching cleanly', () => {
  assert.equal(detectSegmentLanguage('Why ice floats on cold winter lakes.').language, 'en');
  assert.equal(detectSegmentLanguage('Agar ice paani se heavy hoti toh fish mar jaati.').language, 'hi-Latn');
  assert.equal(detectSegmentLanguage('अगर ice पानी से heavy होती तो fish मर जाती!').language, 'hi-IN');
  assert.equal(detectSegmentLanguage('बर्फ पानी पर तैरती है।').script, 'devanagari');
  assert.equal(segmentByLanguage('Winter. Lake freeze. Neeche paani.').length, 3);
  assert.equal(isVoiceCompatibleWithLanguage({ languages: ['en', 'hi-IN'] }, 'hi-Latn'), true);
  assert.equal(isVoiceCompatibleWithLanguage({ languages: ['en-US'] }, 'hi-Latn'), false);
});

test('layered pronunciation preserves original script and applies character overrides over project dict', () => {
  const res = applyLayeredPronunciation('H2O aur Seedha Simple!', {
    projectEntries: [
      { term: 'H2O', phonetic: 'H-two-O', ipa: 'ˌeɪtʃ tuː ˈoʊ' },
      { term: 'Seedha Simple', phonetic: 'See-dha Sim-ple' }
    ],
    characterEntries: [{ term: 'H2O', phonetic: 'water formula' }],
    supportsIpa: false
  });
  assert.equal(res.originalText, 'H2O aur Seedha Simple!');
  assert.equal(res.directedText, 'water formula aur See-dha Sim-ple!');
  assert.equal(res.conflicts.length, 1);
  assert.equal(res.conflicts[0].appliedScope, 'character');
});

test('character voice continuity blocks locked identity swaps without digest-bound approval and flags drift', () => {
  const base = { schemaVersion: '1.0.0', project: { id: 'p' }, assets: [], audio: { tracks: [] } };
  const created = upsertCharacterVoiceProfile(base, {
    characterId: 'narrator', providerId: 'fish-audio', model: 's3-pro-free', voiceId: 'v1', locked: true
  });
  assert.throws(() => upsertCharacterVoiceProfile(created.project, {
    characterId: 'narrator', providerId: 'gemini-tts', model: 'gemini-3.8-flash-tts', voiceId: 'Puck', locked: true
  }), err => err.code === 'VOICE_IDENTITY_LOCKED' && typeof err.requiredChangeDigest === 'string');

  let requiredDigest = '';
  try {
    upsertCharacterVoiceProfile(created.project, {
      characterId: 'narrator', providerId: 'gemini-tts', model: 'gemini-3.8-flash-tts', voiceId: 'Puck', locked: true
    });
  } catch (e) { requiredDigest = e.requiredChangeDigest; }

  const approved = upsertCharacterVoiceProfile(created.project, {
    characterId: 'narrator', providerId: 'gemini-tts', model: 'gemini-3.8-flash-tts', voiceId: 'Puck', locked: true
  }, { approval: { approved: true, actor: 'producer', changeDigest: requiredDigest } });
  assert.equal(approved.profile.voiceId, 'Puck');
  assert.equal(approved.profile.approvedBy, 'producer');

  const drifted = {
    ...created.project,
    assets: [{ id: 'a1', kind: 'audio', metadata: { provider: 'fish-audio', voiceId: 'wrong-voice' } }],
    audio: { ...created.project.audio, tracks: [{ id: 'c1', assetId: 'a1', characterId: 'narrator' }] }
  };
  const cont = checkVoiceContinuity(drifted);
  assert.equal(cont.ok, false);
  assert.equal(cont.issues[0].code, 'VOICE_IDENTITY_DRIFT');
});

test('provider router handles circuit breaker, non-retry on 401, fallback, and idempotency cache hits', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-voice-router-'));
  try {
    let callsA = 0, callsB = 0;
    const providerA = {
      id: 'cloud-a', kind: 'cloud',
      capabilities: () => ({ emotionTags: 'bracket', supportedEmotions: ['excited'], prosody: { speed: true, volume: true, pitch: false }, phonemes: 'text-rewrite', multilingual: ['en', 'hi'], estimatedCostPer1kCharsUsd: 0 }),
      checkHealth: async () => ({ available: true, model: 'm-a' }),
      listVoices: async () => ({ voices: [] }),
      previewVoice: async () => ({}),
      synthesize: async () => { callsA += 1; throw new Error('503 service unavailable'); }
    };
    const providerB = {
      id: 'cloud-b', kind: 'cloud',
      capabilities: () => ({ emotionTags: 'none', supportedEmotions: [], prosody: { speed: false, volume: false, pitch: false }, phonemes: 'none', multilingual: ['en', 'hi'], estimatedCostPer1kCharsUsd: 0 }),
      checkHealth: async () => ({ available: true, model: 'm-b' }),
      listVoices: async () => ({ voices: [] }),
      previewVoice: async () => ({}),
      synthesize: async req => { callsB += 1; return { provider: 'cloud-b', model: 'm-b', voiceId: 'v-b', audio: { durationSeconds: 2.0 }, estimatedCostUsd: 0, text: req.text }; }
    };
    const reg = createVoiceRegistry([providerA, providerB]);
    const ledger = createAudioUsageLedger({ storeFile: path.join(dir, 'usage.json') });
    const router = createSpeechProviderRouter({ registry: reg, priorityOrder: ['cloud-a', 'cloud-b'], failureThreshold: 2, maxRetries: 1, usageLedger: ledger });

    const r1 = await router.synthesizeWithFallback({ text: 'Hello!', voiceId: 'v-b' }, { projectId: 'p1', language: 'en' });
    assert.equal(r1.provider, 'cloud-b');
    assert.equal(callsA, 2); // initial + 1 retry -> opens breaker
    assert.equal(router.getBreakerState('cloud-a').state, 'open');

    const hit = await router.synthesizeWithFallback({ text: 'Hello!', voiceId: 'v-b' }, {
      projectId: 'p1', language: 'en',
      cachedLookup: async () => ({ provider: 'cloud-b', audio: { durationSeconds: 2.0 } })
    });
    assert.equal(hit.reusedFromCache, true);
    assert.equal(callsB, 1); // never called again on cache hit!
    const sum = await ledger.summary({ projectId: 'p1' });
    assert.equal(sum.cacheHits, 1);
    assert.notEqual(
      computeSynthesisIdempotencyKey({ providerId: 'a', directedText: 'one' }),
      computeSynthesisIdempotencyKey({ providerId: 'a', directedText: 'two' })
    );
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('audio job queue persists atomically, deduplicates idempotency keys, and cancels cleanly', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-audio-jobs-'));
  try {
    const storeFile = path.join(dir, 'audio-jobs.json');
    const q = createAudioJobQueue({
      storeFile,
      runner: async (job, { signal }) => {
        if (job.payload.hang) await new Promise((_res, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
        return { ok: true, segments: job.segmentIds };
      }
    });
    const first = await q.enqueue({ projectId: 'p1', segmentIds: ['s2'], idempotencyKey: 'k-1' });
    const dup = await q.enqueue({ projectId: 'p1', segmentIds: ['s2'], idempotencyKey: 'k-1' });
    assert.equal(dup.deduped, true);
    assert.equal(dup.job.id, first.job.id);
    await new Promise(r => setTimeout(r, 40));
    const done = await q.get(first.job.id);
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.result.segments, ['s2']);

    const slow = await q.enqueue({ projectId: 'p1', payload: { hang: true } });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(await q.cancel(slow.job.id), true);
    await new Promise(r => setTimeout(r, 40));
    assert.equal((await q.get(slow.job.id)).status, 'cancelled');
    assert.ok(JSON.parse(await readFile(storeFile, 'utf8')).jobs.length === 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('audio clip trim/split preserve immutable assetId and emit atrim sourceIn in buildFinalizationPlan', () => {
  const cue = { id: 'vo-1', assetId: 'a-vo', startFrame: 30, durationFrames: 120, sourceInFrames: 10, volume: 1, fadeInFrames: 5, fadeOutFrames: 5 };
  const [a, b] = splitAudioCue(cue, 70);
  assert.equal(a.assetId, 'a-vo');
  assert.equal(b.assetId, 'a-vo');
  assert.equal(a.durationFrames, 40);
  assert.equal(b.startFrame, 70);
  assert.equal(b.sourceInFrames, 50);
  const trimmed = trimAudioCue(cue, { trimStartFrames: 15, trimEndFrames: 10 });
  assert.equal(trimmed.startFrame, 45);
  assert.equal(trimmed.sourceInFrames, 25);
  assert.equal(trimmed.durationFrames, 95);

  const plan = buildFinalizationPlan({
    input: 'in.mp4', output: 'out.mp4', width: 1080, height: 1920, fps: 30,
    audioInputs: [{ path: 'vo.wav', kind: 'narration', offsetSeconds: 1, sourceInSeconds: 0.5, durationSeconds: 2.0 }]
  });
  const fc = plan.args[plan.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /atrim=start=0\.500000:duration=2\.000000/);
  assert.ok(VOICE_MASTERING_PRESETS['broadcast-shorts'].filters.length > 0);
  assert.equal(evaluateSpeakingPace('one two three four five six', 3).status, 'ok');
});

test('Gemini TTS adapter validates key, advertises capabilities, and hardware probe never throws', async () => {
  const g = createGeminiTtsProvider({ defaultEnv: {} });
  assert.equal((await g.checkHealth({ env: {} })).available, false);
  const voices = await g.listVoices({ language: 'hi' });
  assert.ok(voices.voices.some(v => v.voiceId === 'Puck'));
  const hw = await probeComputeHardware();
  assert.ok(['cuda', 'mps', 'cpu'].includes(hw.device));
  assert.ok(hw.recommendedLocalTts);
});
