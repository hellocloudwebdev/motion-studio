import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_MODEL_CATALOG, addCustomModel, downloadModel, listModels, removeModel } from './model-catalog.mjs';

test('default model catalog keeps Kokoro and large music models opt-in (not installed by default)', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-models-cfg-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-dir-'));
  try {
    const kokoro = DEFAULT_MODEL_CATALOG.find(m => m.id === 'kokoro-82m-filmcraft');
    assert.ok(kokoro);
    assert.equal(kokoro.installedByDefault, false);
    const listed = await listModels({ configDir: cfg, modelsDir: dir });
    assert.equal(listed.models.find(m => m.id === 'local-synth-builtin').installed, true);
    assert.equal(listed.models.find(m => m.id === 'kokoro-82m-filmcraft').installed, false);
    assert.equal(listed.models.find(m => m.id === 'musicgen-small').installed, false);
  } finally {
    await rm(cfg, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test('supports custom models, HTTPS/anti-SSRF validation, sha256 download, and removal', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-models-cfg-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-dir-'));
  try {
    await assert.rejects(
      () => addCustomModel({ id: 'bad-url', name: 'Bad', category: 'music', downloadUrl: 'http://remote.example.com/m.onnx' }, { configDir: cfg }),
      /must use https:\/\//
    );
    await assert.rejects(
      () => addCustomModel({ id: 'ssrf', name: 'SSRF', category: 'music', downloadUrl: 'http://169.254.169.254/latest' }, { configDir: cfg }),
      /metadata/
    );
    await addCustomModel({
      id: 'my-lo-fi',
      name: 'My Lo-Fi Model',
      category: 'music',
      usage: 'Chill explainer beds',
      license: 'MIT',
      downloadUrl: 'http://127.0.0.1:9999/lofi.bin'
    }, { configDir: cfg });

    const payload = Buffer.from('fake-model-weights-for-test');
    const dl = await downloadModel('my-lo-fi', {
      configDir: cfg,
      modelsDir: dir,
      fetchImpl: async () => new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } })
    });
    assert.equal(dl.ok, true);
    assert.equal(dl.status, 'installed');
    assert.equal(dl.sha256, createHash('sha256').update(payload).digest('hex'));

    const afterDl = await listModels({ configDir: cfg, modelsDir: dir });
    assert.equal(afterDl.models.find(m => m.id === 'my-lo-fi').installed, true);

    await removeModel('my-lo-fi', { configDir: cfg, modelsDir: dir, removeCustomEntry: true });
    const afterRm = await listModels({ configDir: cfg, modelsDir: dir });
    assert.equal(afterRm.models.find(m => m.id === 'my-lo-fi'), undefined);
  } finally {
    await rm(cfg, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});
