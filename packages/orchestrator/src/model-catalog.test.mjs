import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_MODEL_CATALOG, addCustomModel, downloadModel, listModels, removeModel } from './model-catalog.mjs';

function streamOf(chunks) {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? enc.encode(chunk) : chunk);
      controller.close();
    }
  });
}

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

test('downloadModel streams to disk with sha256 and follows manually validated redirects', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-models-cfg-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-dir-'));
  try {
    await addCustomModel({
      id: 'stream-model', name: 'Stream Model', category: 'music', downloadUrl: 'http://127.0.0.1:9999/start.bin'
    }, { configDir: cfg });
    const calls = [];
    const lookups = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, opts });
      if (calls.length === 1) return new Response(null, { status: 302, headers: { location: 'https://cdn.example.test/weights.bin?sig=abc' } });
      return new Response(streamOf(['hello', ' ', 'world']), { status: 200 });
    };
    const lookupImpl = async host => { lookups.push(host); return [{ address: '93.184.216.34', family: 4 }]; };

    const dl = await downloadModel('stream-model', { configDir: cfg, modelsDir: dir, fetchImpl, lookupImpl });
    assert.equal(dl.ok, true);
    assert.equal(dl.byteSize, 11);
    assert.equal(dl.sha256, createHash('sha256').update('hello world').digest('hex'));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].opts.redirect, 'manual');
    assert.equal(calls[1].opts.redirect, 'manual');
    assert.equal(calls[1].url, 'https://cdn.example.test/weights.bin?sig=abc');
    assert.deepEqual(lookups, ['cdn.example.test'], 'loopback initial host stays local; redirect host is DNS-checked');
    assert.deepEqual(await readdir(path.join(dir, 'stream-model')), ['start.bin'], 'no temp files left behind after rename');
    const state = JSON.parse(await readFile(path.join(cfg, 'models.json'), 'utf8'));
    assert.equal(state.installed['stream-model'].sourceUrl, 'https://cdn.example.test/weights.bin?sig=abc');
    assert.equal(state.installed['stream-model'].byteSize, 11);
  } finally {
    await rm(cfg, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test('downloadModel rejects private-address resolution and unsafe redirect targets before fetching', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-models-cfg-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-dir-'));
  try {
    await addCustomModel({
      id: 'guard-model', name: 'Guard Model', category: 'music', downloadUrl: 'http://127.0.0.1:9999/start.bin'
    }, { configDir: cfg });

    // Hostname resolves to a private RFC1918 address.
    let fetched = 0;
    await assert.rejects(
      () => downloadModel('guard-model', {
        configDir: cfg, modelsDir: dir,
        downloadUrl: 'https://internal.example.test/weights.bin',
        lookupImpl: async host => { assert.equal(host, 'internal.example.test'); return [{ address: '10.0.0.7', family: 4 }]; },
        fetchImpl: async () => { fetched += 1; throw new Error('must not fetch'); }
      }),
      /private or link-local/
    );
    // IPv4-mapped IPv6 literal must not bypass the guard (URL normalizes it to [::ffff:7f00:1]).
    await assert.rejects(
      () => downloadModel('guard-model', {
        configDir: cfg, modelsDir: dir,
        downloadUrl: 'https://[::ffff:127.0.0.1]/weights.bin',
        lookupImpl: async () => [{ address: '::ffff:7f00:1', family: 6 }],
        fetchImpl: async () => { fetched += 1; throw new Error('must not fetch'); }
      }),
      /private or link-local/
    );
    // Redirect from a local HTTP fixture to a non-loopback plain HTTP host is rejected.
    await assert.rejects(
      () => downloadModel('guard-model', {
        configDir: cfg, modelsDir: dir,
        fetchImpl: async () => { fetched += 1; return new Response(null, { status: 302, headers: { location: 'http://remote.example.test/weights.bin' } }); },
        lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }]
      }),
      /must use https:\/\//
    );
    // Redirect to an HTTPS hostname that resolves to a private address is rejected before the second fetch.
    const redirectCalls = [];
    await assert.rejects(
      () => downloadModel('guard-model', {
        configDir: cfg, modelsDir: dir,
        fetchImpl: async url => {
          redirectCalls.push(url);
          return new Response(null, { status: 302, headers: { location: 'https://rebind.example.test/weights.bin' } });
        },
        lookupImpl: async host => [{ address: host === 'rebind.example.test' ? '192.168.1.10' : '93.184.216.34', family: 4 }]
      }),
      /private or link-local/
    );
    assert.equal(fetched, 1, 'only the initial loopback HTTP request was sent');
    assert.equal(redirectCalls.length, 1, 'the private redirect target was never fetched');

    // Missing Location and redirect loops are rejected.
    await assert.rejects(
      () => downloadModel('guard-model', {
        configDir: cfg, modelsDir: dir,
        fetchImpl: async () => new Response(null, { status: 302 })
      }),
      /missing a Location/
    );
    await assert.rejects(
      () => downloadModel('guard-model', {
        configDir: cfg, modelsDir: dir,
        maxRedirects: 2,
        fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9999/loop.bin' } })
      }),
      /redirect limit/
    );
  } finally {
    await rm(cfg, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test('downloadModel enforces a streaming size cap and cleans up temp files', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-models-cfg-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-dir-'));
  try {
    await addCustomModel({
      id: 'cap-model', name: 'Cap Model', category: 'music', downloadUrl: 'http://127.0.0.1:9999/cap.bin'
    }, { configDir: cfg });

    await assert.rejects(
      () => downloadModel('cap-model', {
        configDir: cfg, modelsDir: dir, maxBytes: 100,
        fetchImpl: async () => new Response(streamOf(['0123456789']), { status: 200, headers: { 'content-length': '150' } })
      }),
      /configured download size limit/
    );

    const chunks = Array.from({ length: 5 }, () => new Uint8Array(64));
    await assert.rejects(
      () => downloadModel('cap-model', {
        configDir: cfg, modelsDir: dir, maxBytes: 150,
        fetchImpl: async () => new Response(new ReadableStream({
          start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); }
        }), { status: 200 })
      }),
      /configured download size limit/
    );

    assert.deepEqual(await readdir(path.join(dir, 'cap-model')), [], 'partial download temp file must be removed');
    const listed = await listModels({ configDir: cfg, modelsDir: dir });
    assert.equal(listed.models.find(m => m.id === 'cap-model').installed, false);
  } finally {
    await rm(cfg, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test('downloadModel rejects concurrent duplicate downloads and serializes models.json writes across models', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-models-cfg-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-dir-'));
  try {
    await addCustomModel({ id: 'model-a', name: 'Model A', category: 'music', downloadUrl: 'http://127.0.0.1:9999/a.bin' }, { configDir: cfg });
    await addCustomModel({ id: 'model-b', name: 'Model B', category: 'sfx', downloadUrl: 'http://127.0.0.1:9999/b.bin' }, { configDir: cfg });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const delayedFetch = payload => async () => {
      await gate;
      return new Response(streamOf([payload]), { status: 200 });
    };

    const dlA = downloadModel('model-a', { configDir: cfg, modelsDir: dir, fetchImpl: delayedFetch('aaaa') });
    await assert.rejects(
      () => downloadModel('model-a', { configDir: cfg, modelsDir: dir, fetchImpl: delayedFetch('dup') }),
      /already in progress/
    );
    const dlB = downloadModel('model-b', { configDir: cfg, modelsDir: dir, fetchImpl: delayedFetch('bbbb') });
    release();
    const [resA, resB] = await Promise.all([dlA, dlB]);
    assert.equal(resA.ok, true);
    assert.equal(resB.ok, true);
    const listed = await listModels({ configDir: cfg, modelsDir: dir });
    assert.equal(listed.models.find(m => m.id === 'model-a').installed, true);
    assert.equal(listed.models.find(m => m.id === 'model-b').installed, true);
  } finally {
    await rm(cfg, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});
