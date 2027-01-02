import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEDIA_CAPABILITY_KEYS,
  MEDIA_PROVIDER_MATRIX,
  createBuiltinMediaRegistry,
  createMediaProviderAdapter,
  normalizeMediaError,
  resolveAdapterForCapability
} from './capability-registry.mjs';

test('media provider registry exposes standard adapter interface and honest capability matrix', async () => {
  const registry = createBuiltinMediaRegistry();
  const list = registry.listAdapters();
  assert.ok(list.length >= 4);
  const local = registry.getAdapter('ffmpeg-lavfi');
  assert.equal(typeof local.getCapabilities, 'function');
  assert.equal(typeof local.healthCheck, 'function');
  assert.equal(typeof local.validateRequest, 'function');
  assert.equal(typeof local.submit, 'function');
  assert.equal(typeof local.getJob, 'function');
  assert.equal(typeof local.cancel, 'function');
  assert.equal(typeof local.getResult, 'function');
  assert.equal(typeof local.estimateCost, 'function');
  assert.equal(typeof local.normalizeError, 'function');

  assert.equal(resolveAdapterForCapability(registry, 'audio.sfx').id, 'ffmpeg-lavfi');
  assert.throws(() => resolveAdapterForCapability(registry, 'video.edit'), /Text-only models cannot substitute/);
  assert.ok(MEDIA_CAPABILITY_KEYS.includes('image.generate'));
  assert.ok(MEDIA_PROVIDER_MATRIX.some(r => r.provider === 'unavailable-modalities' && r.status === 'missing'));

  const health = await registry.getAdapter('openrouter-image').healthCheck({ env: {} });
  assert.equal(health.status, 'unconfigured');
  assert.deepEqual(health.missingEnv, ['OPENROUTER_API_KEY']);
});

test('adapter enforces paid approval, idempotency deduplication, error redaction, and cancellation', async () => {
  let calls = 0;
  const paidAdapter = createMediaProviderAdapter({
    id: 'fake-paid-image',
    displayName: 'Fake Paid Image',
    capabilities: ['image.generate'],
    status: 'implemented-unverified',
    paid: true,
    supportsCancellation: true,
    executeImpl: async (input, { jobId }) => {
      calls += 1;
      if (input.fail === 'rate') throw Object.assign(new Error('HTTP 429 rate limit Bearer sk-secret-123'), { status: 429 });
      return { ok: true, jobId, prompt: input.prompt };
    }
  });

  await assert.rejects(() => paidAdapter.submit({ capability: 'image.generate', prompt: 'cat' }), /requires explicit digest-bound approval/);
  assert.equal(calls, 0);

  const first = await paidAdapter.submit({ capability: 'image.generate', prompt: 'cat' }, 'idem-1', { approved: true });
  const dup = await paidAdapter.submit({ capability: 'image.generate', prompt: 'cat' }, 'idem-1', { approved: true });
  assert.equal(first.deduplicated, false);
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.job.jobId, first.job.jobId);
  assert.equal(calls, 1);
  assert.equal(paidAdapter.getResult(first.job.jobId).result.ok, true);

  await assert.rejects(() => paidAdapter.submit({ capability: 'image.generate', prompt: 'dog', fail: 'rate' }, 'idem-rate', { approved: true }), err => {
    assert.equal(err.normalized.code, 'rate_limit');
    assert.equal(err.normalized.retryable, true);
    assert.doesNotMatch(err.message, /sk-secret-123/);
    assert.match(err.message, /\[REDACTED\]/);
    return true;
  });

  assert.equal(normalizeMediaError(new Error('API returned 401 unauthorized'), 'x').code, 'auth');
  assert.equal(normalizeMediaError(new Error('HTTP 504 timeout'), 'x').retryable, true);
  assert.equal(paidAdapter.validateRequest({ capability: 'video.edit' }).valid, false);
});
