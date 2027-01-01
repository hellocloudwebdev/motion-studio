// Capability-aware speech provider router with circuit breaker, bounded retries,
// idempotent generation cache keys, and 0600 usage/cost ledger (zero secrets).

import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isVoiceCompatibleWithLanguage } from './multilingual.mjs';

const TRANSIENT_RE = /\b(429|500|502|503|504|timeout|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/i;
const AUTH_ERROR_RE = /\b(400|401|403|invalid api key|unauthorized|forbidden)\b/i;

export function computeSynthesisIdempotencyKey({ providerId, model = '', voiceId = '', directedText, speed = null, volume = null, emotion = null, masteringPreset = '', dictVersion = '1' }) {
  const payload = JSON.stringify({
    providerId: String(providerId || ''),
    model: String(model || ''),
    voiceId: String(voiceId || ''),
    directedText: String(directedText || ''),
    speed: speed ?? null,
    volume: volume ?? null,
    emotion: emotion ?? null,
    masteringPreset: String(masteringPreset || ''),
    dictVersion: String(dictVersion || '1')
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function isTransientProviderError(err) {
  if (!err || err.name === 'AbortError') return false;
  const msg = String(err.message || err);
  if (AUTH_ERROR_RE.test(msg)) return false;
  return TRANSIENT_RE.test(msg);
}

async function atomicWriteJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function createAudioUsageLedger({ storeFile = null } = {}) {
  let entries = [];
  let loaded = false;

  async function load() {
    if (loaded || !storeFile) { loaded = true; return; }
    try {
      const parsed = JSON.parse(await readFile(storeFile, 'utf8'));
      if (Array.isArray(parsed?.entries)) entries = parsed.entries;
    } catch {}
    loaded = true;
  }

  return {
    async record(entry) {
      await load();
      const row = {
        id: `use-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
        at: new Date().toISOString(),
        projectId: entry.projectId || null,
        providerId: entry.providerId,
        model: entry.model || null,
        voiceId: entry.voiceId || null,
        chars: Number(entry.chars) || 0,
        durationSeconds: Number(entry.durationSeconds) || 0,
        estimatedCostUsd: entry.estimatedCostUsd ?? null,
        reusedFromCache: entry.reusedFromCache === true,
        idempotencyKey: entry.idempotencyKey || null
      };
      entries.push(row);
      if (entries.length > 5000) entries = entries.slice(-5000);
      if (storeFile) await atomicWriteJson(storeFile, { schemaVersion: '1.0.0', entries });
      return row;
    },
    async findByKey(idempotencyKey) {
      await load();
      if (!idempotencyKey) return null;
      return entries.findLast(e => e.idempotencyKey === idempotencyKey && !e.reusedFromCache) || null;
    },
    async summary({ projectId = null } = {}) {
      await load();
      const rows = projectId ? entries.filter(e => e.projectId === projectId) : entries;
      return {
        count: rows.length,
        cacheHits: rows.filter(r => r.reusedFromCache).length,
        totalChars: rows.reduce((s, r) => s + r.chars, 0),
        totalDurationSeconds: Number(rows.reduce((s, r) => s + r.durationSeconds, 0).toFixed(3)),
        totalEstimatedCostUsd: Number(rows.reduce((s, r) => s + (Number(r.estimatedCostUsd) || 0), 0).toFixed(6))
      };
    }
  };
}

export function createSpeechProviderRouter({
  registry,
  priorityOrder = ['fish-audio', 'gemini-tts', 'kokoro-local', 'qwen3-tts-local', 'os-local'],
  failureThreshold = 3,
  cooldownScheduleMs = [30_000, 120_000, 300_000],
  maxRetries = 2,
  usageLedger = createAudioUsageLedger(),
  clock = () => Date.now()
} = {}) {
  const breakers = new Map(); // providerId -> { failures, openCount, openUntil, state }

  function getBreaker(id) {
    if (!breakers.has(id)) breakers.set(id, { failures: 0, openCount: 0, openUntil: 0, state: 'closed' });
    return breakers.get(id);
  }

  function isCircuitAvailable(id) {
    const b = getBreaker(id);
    if (b.state === 'open') {
      if (clock() >= b.openUntil) { b.state = 'half-open'; return true; }
      return false;
    }
    return true;
  }

  function recordSuccess(id) {
    const b = getBreaker(id);
    b.failures = 0; b.openCount = 0; b.openUntil = 0; b.state = 'closed';
  }

  function recordFailure(id) {
    const b = getBreaker(id);
    b.failures += 1;
    if (b.failures >= failureThreshold || b.state === 'half-open') {
      const wait = cooldownScheduleMs[Math.min(b.openCount, cooldownScheduleMs.length - 1)];
      b.openCount += 1;
      b.openUntil = clock() + wait;
      b.state = 'open';
    }
  }

  async function selectCandidates({ preferredProviderId = null, lockedProviderId = null, language = '', requireEmotion = false, offlineOnly = false, allowPaidCloud = true, ctx = {} } = {}) {
    const orderedIds = lockedProviderId
      ? [lockedProviderId]
      : [...new Set([preferredProviderId, ...priorityOrder, ...registry.listProviders().map(p => p.id)].filter(Boolean))];
    const eligible = [];
    const rejected = [];

    for (const id of orderedIds) {
      const adapter = registry.get(id);
      if (!adapter) continue;
      const caps = adapter.capabilities();
      if (offlineOnly && adapter.kind !== 'local') { rejected.push({ providerId: id, reason: 'offline-only' }); continue; }
      if (!allowPaidCloud && adapter.kind === 'cloud' && (caps.estimatedCostPer1kCharsUsd === null || caps.estimatedCostPer1kCharsUsd > 0)) {
        rejected.push({ providerId: id, reason: 'paid-cloud-disallowed' }); continue;
      }
      if (!isCircuitAvailable(id)) { rejected.push({ providerId: id, reason: 'circuit-open', retryAt: getBreaker(id).openUntil }); continue; }
      if (language && !isVoiceCompatibleWithLanguage({ languages: caps.multilingual }, language)) {
        rejected.push({ providerId: id, reason: `language-unsupported:${language}` }); continue;
      }
      const health = await adapter.checkHealth(ctx).catch(err => ({ available: false, reason: err?.message }));
      if (!health?.available) { rejected.push({ providerId: id, reason: health?.reason || 'unhealthy' }); continue; }

      let score = 0;
      if (id === preferredProviderId) score += 100;
      score += Math.max(0, 50 - orderedIds.indexOf(id) * 5);
      if (requireEmotion && caps.emotionTags !== 'none') score += 25;
      if (adapter.kind === 'local') score += 8;
      if (caps.estimatedCostPer1kCharsUsd === 0) score += 6;
      eligible.push({ adapter, caps, health, score });
    }
    eligible.sort((a, b) => b.score - a.score);
    return { eligible, rejected };
  }

  async function synthesizeWithFallback(request, {
    projectId = null,
    preferredProviderId = null,
    lockedProviderId = null,
    language = '',
    offlineOnly = false,
    allowPaidCloud = true,
    masteringPreset = '',
    dictVersion = '1',
    cachedLookup = null,
    ctx = {}
  } = {}) {
    const { eligible, rejected } = await selectCandidates({
      preferredProviderId,
      lockedProviderId,
      language,
      requireEmotion: Boolean(request.emotion),
      offlineOnly,
      allowPaidCloud,
      ctx
    });
    if (!eligible.length) {
      const err = new Error('No eligible speech provider available. Rejected: ' + JSON.stringify(rejected));
      err.code = 'NO_SPEECH_PROVIDER';
      err.rejected = rejected;
      throw err;
    }

    const attempts = [];
    for (const candidate of eligible) {
      const pid = candidate.adapter.id;
      const model = request.model || candidate.health?.model || null;
      const key = computeSynthesisIdempotencyKey({
        providerId: pid,
        model,
        voiceId: request.voiceId || '',
        directedText: request.text,
        speed: request.speed,
        volume: request.volume,
        emotion: request.emotion,
        masteringPreset,
        dictVersion
      });
      if (typeof cachedLookup === 'function') {
        const hit = await cachedLookup(key);
        if (hit) {
          await usageLedger.record({
            projectId, providerId: pid, model, voiceId: request.voiceId,
            chars: request.text.length, durationSeconds: hit.audio?.durationSeconds || 0,
            estimatedCostUsd: 0, reusedFromCache: true, idempotencyKey: key
          });
          return { ...hit, idempotencyKey: key, reusedFromCache: true, routing: { selected: pid, rejected, attempts } };
        }
      }

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const receipt = await candidate.adapter.synthesize({ ...request, model }, ctx);
          recordSuccess(pid);
          await usageLedger.record({
            projectId, providerId: pid, model: receipt.model || model, voiceId: receipt.voiceId || request.voiceId,
            chars: request.text.length, durationSeconds: receipt.audio?.durationSeconds || 0,
            estimatedCostUsd: receipt.estimatedCostUsd ?? null, reusedFromCache: false, idempotencyKey: key
          });
          return { ...receipt, idempotencyKey: key, reusedFromCache: false, routing: { selected: pid, rejected, attempts } };
        } catch (err) {
          const transient = isTransientProviderError(err);
          attempts.push({ providerId: pid, attempt, transient, error: err?.message || String(err) });
          if (transient) recordFailure(pid);
          if (!transient || attempt >= maxRetries) break;
          await new Promise(r => setTimeout(r, Math.min(1200, 150 * (attempt + 1))));
        }
      }
    }
    const err = new Error('All eligible speech providers failed: ' + JSON.stringify(attempts));
    err.code = 'SPEECH_SYNTHESIS_FAILED';
    err.attempts = attempts;
    throw err;
  }

  return {
    selectCandidates,
    synthesizeWithFallback,
    getBreakerState: id => ({ ...getBreaker(id) }),
    resetBreaker: id => { breakers.delete(id); },
    usageLedger
  };
}
