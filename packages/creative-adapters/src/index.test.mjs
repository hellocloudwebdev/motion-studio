import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAdapterRegistry } from '../../adapter-registry/src/index.mjs';
import {
  REMOTION_LICENSE_NOTICE,
  buildRemotionReelScaffold,
  createLottieAdapter,
  createPixiJsAdapter,
  createRemotionAdapter,
  createRiveAdapter,
  getCreativeAdapters,
  mapLottieFrameToProjectFrame,
  validateLottieDocument,
  validatePixiLayer,
  validateRiveBuffer,
  validateRiveStateMachineSpec
} from './index.mjs';

test('all 4 Phase 11 adapters register cleanly into Phase 3 Adapter Registry', () => {
  const registry = createAdapterRegistry({ includeBuiltins: true });
  const adapters = getCreativeAdapters();
  assert.equal(adapters.length, 4);
  for (const adapter of adapters) {
    registry.register(adapter);
  }
  const ids = new Set(registry.list().map(a => a.id));
  assert.ok(ids.has('motion.lottie'));
  assert.ok(ids.has('motion.pixijs'));
  assert.ok(ids.has('motion.rive'));
  assert.ok(ids.has('motion.remotion'));
});

test('Lottie adapter validates offline JSON, detects expressions/external URLs, and maps frames', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-lottie-'));
  try {
    const file = path.join(dir, 'hero.json');
    const doc = {
      v: '5.9.0', nm: 'Hero', fr: 60, ip: 0, op: 120, w: 1080, h: 1080,
      assets: [{ id: 'a1', u: 'https://evil.example/' }],
      layers: [{ ty: 4, nm: 'Shape', ks: { o: { x: 'return 50;' } } }],
      markers: [{ tm: 30, cm: 'Beat' }]
    };
    await writeFile(file, JSON.stringify(doc), 'utf8');
    const val = validateLottieDocument(doc);
    assert.equal(val.valid, true);
    assert.equal(val.metadata.durationSeconds, 2);
    assert.equal(val.metadata.expressionCount, 1);
    assert.equal(val.metadata.externalAssets, 1);
    assert.equal(val.warnings.length, 2);

    const mapped = mapLottieFrameToProjectFrame(val.metadata, { numerator: 30, denominator: 1 }, { offsetFrames: 15, loop: true });
    assert.deepEqual(mapped, { startFrame: 15, durationFrames: 60, speedScale: 2, loop: true });

    const adapter = createLottieAdapter();
    const imported = await adapter.implementation.importAsset(file, { frameRate: { numerator: 30, denominator: 1 } });
    assert.equal(imported.kind, 'lottie');
    assert.equal(imported.timing.durationFrames, 60);

    const badZip = path.join(dir, 'bad.lottie');
    await writeFile(badZip, Buffer.from('NOTZIP'));
    assert.equal((await adapter.implementation.inspect(badZip)).valid, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Rive adapter validates .riv magic header and state machine spec', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-rive-'));
  try {
    const file = path.join(dir, 'logo.riv');
    await writeFile(file, Buffer.concat([Buffer.from('RIVE'), Buffer.from([7, 0, 1, 2])]));
    const adapter = createRiveAdapter({ probe: () => ({ installed: false, version: null }) });
    const imported = await adapter.implementation.importAsset(file, {
      stateMachineSpec: { artboard: 'Main', stateMachine: 'Intro', inputs: { hover: false } }
    });
    assert.equal(imported.kind, 'rive');
    assert.equal(imported.metadata.majorVersion, 7);
    assert.equal(validateRiveBuffer(Buffer.from('FAKE12345')).valid, false);
    assert.equal(validateRiveStateMachineSpec({ artboard: '' }).valid, false);
    assert.equal((await adapter.implementation.healthCheck()).healthy, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('PixiJS and Remotion stay honestly capability-gated when uninstalled and document licensing', async () => {
  const pixi = createPixiJsAdapter({ probe: () => ({ installed: false, version: null }) });
  assert.equal((await pixi.implementation.healthCheck()).missingDependency, true);
  await assert.rejects(() => pixi.implementation.prepare(), /not installed/);
  assert.equal(validatePixiLayer({ style: { blendMode: 'bad' } }).valid, false);
  assert.equal(validatePixiLayer({ style: { blendMode: 'screen' }, content: { sprites: [] } }).valid, true);

  const remotion = createRemotionAdapter({ probe: () => ({ installed: false, version: null }) });
  assert.equal(remotion.manifest.defaultEnabled, false);
  const health = await remotion.implementation.healthCheck();
  assert.equal(health.missingDependency, true);
  assert.match(REMOTION_LICENSE_NOTICE, /Remotion License/);
  assert.match(health.details, /Remotion License/);
  await assert.rejects(() => remotion.implementation.prepare(), /Remotion License/);

  const scaffold = buildRemotionReelScaffold({
    title: 'Birthday Boy Reel',
    durationFrames: 900,
    captions: [{ start: 0, end: 1.5, words: ['Aditya', 'read', 'all', '200'], kw: 2 }]
  });
  assert.equal(scaffold.compositionId, 'BirthdayBoyReel');
  assert.ok(scaffold.files['src/ReelComposition.tsx'].includes('#ffe600'));
  assert.ok(scaffold.files['src/captions.json'].includes('"keywordIndex": 2'));
});
