import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_ADAPTER_MANIFESTS, EXTENSION_CATALOG, defineAdapter } from './index.mjs';
import { validateAdapterManifest } from '../../core/src/contracts.mjs';
import { createExamplePulseAdapter } from '../examples/example-adapter.mjs';

test('all built-in adapter manifests pass strict contract validation', () => {
  assert.equal(BUILTIN_ADAPTER_MANIFESTS.length, 7);
  const ids = new Set();
  for (const manifest of BUILTIN_ADAPTER_MANIFESTS) {
    const res = validateAdapterManifest(manifest);
    assert.equal(res.valid, true, `${manifest.id}: ${JSON.stringify(res.issues)}`);
    assert.equal(ids.has(manifest.id), false, `duplicate id ${manifest.id}`);
    ids.add(manifest.id);
    assert.equal(manifest.builtin, true);
  }
  assert.ok(EXTENSION_CATALOG.every(item => item.installed === false), 'uninstalled extensions must never pretend to be installed');
});

test('defineAdapter builds the reference example adapter and rejects incomplete implementations', async () => {
  const pulse = createExamplePulseAdapter();
  assert.equal(pulse.manifest.id, 'example.pulse');
  assert.equal((await pulse.healthCheck()).healthy, true);
  assert.ok(pulse.implementation.evaluateAtFrame({ id: 'x' }, 15).opacity <= 1);

  assert.throws(
    () => defineAdapter(pulse.manifest, { validate: () => ({ valid: true }) }),
    /Invalid adapter implementation/
  );
});
