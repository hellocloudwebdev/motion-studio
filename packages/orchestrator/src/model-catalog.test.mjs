import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_MODEL_CATALOG,
  addCustomModel,
  downloadModel,
  importLocalModelFile,
  listModels,
  removeModel,
  saveUploadedModelStream
} from './model-catalog.mjs';

function streamOf(chunks) {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? enc.encode(chunk) : chunk);
      controller.close();
    }
  });
}

test('default model catalog lists only Kokoro-82M (opt-in, not installed by default)', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-models-cfg-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-dir-'));
  try {
    assert.equal(DEFAULT_MODEL_CATALOG.length, 1);
    const kokoro = DEFAULT_MODEL_CATALOG[0];
    assert.equal(kokoro.id, 'kokoro-82m-filmcraft');
    assert.equal(kokoro.installedByDefault, false);
    const listed = await listModels({ configDir: cfg, modelsDir: dir });
    assert.equal(listed.models.length, 1);
    assert.equal(listed.models[0].id, 'kokoro-82m-filmcraft');
    assert.equal(listed.models[0].installed, false);

    // ONNX int8 bundle install downloads both files with progress, SHA-256 manifest, and clean uninstall
    const requestedUrls = [];
    const progressEvents = [];
    const bundleRes = await downloadModel('kokoro-82m-filmcraft', {
      configDir: cfg,
      modelsDir: dir,
      lookupImpl: async () => [{ address: '140.82.121.3', family: 4 }],
      fetchImpl: async url => {
        requestedUrls.push(url);
        if (url.startsWith('https://github.com/') && url.endsWith('/kokoro-v1.0.int8.onnx')) {
          return new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/kokoro-v1.0.int8.onnx' } });
        }
        return new Response(streamOf(['ok-' + path.basename(url)]), { status: 200 });
      },
      onProgress: p => progressEvents.push(p)
    });
    assert.equal(bundleRes.status, 'installed');
    assert.equal(bundleRes.fileCount, 2);
    assert.ok(requestedUrls.some(u => u === 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx'));
    assert.ok(requestedUrls.some(u => u === 'https://objects.githubusercontent.com/kokoro-v1.0.int8.onnx'));
    assert.ok(requestedUrls.some(u => u === 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin'));
    assert.ok(progressEvents.some(p => p.phase === 'installed' && p.percent === 100));

    const afterOk = await listModels({ configDir: cfg, modelsDir: dir });
    assert.equal(afterOk.models[0].installed, true);
    assert.ok(afterOk.models[0].localPath.endsWith('kokoro-v1.0.int8.onnx'));
    assert.deepEqual(await readdir(path.join(dir, 'kokoro-82m-filmcraft')), ['kokoro-v1.0.int8.onnx', 'voices-v1.0.bin']);

    let uninstalled = false;
    await removeModel('kokoro-82m-filmcraft', {
      configDir: cfg,
      modelsDir: dir,
      onFilmcraftTtsUninstall: async () => { uninstalled = true; }
    });
    assert.equal(uninstalled, false, 'HF bundle uninstall cleans local modelsDir directly without needing FilmCraft callback');
    const afterRm = await listModels({ configDir: cfg, modelsDir: dir });
    assert.equal(afterRm.models[0].installed, false);
  } finally {
    await rm(cfg, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test('importLocalModelFile copies a custom model from PC with sha256, replaces stale files, and blocks unsafe paths', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-models-cfg-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-dir-'));
  const srcDir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-src-'));
  try {
    const onnxPath = path.join(srcDir, 'Custom_Voice_v1.onnx');
    const payload1 = Buffer.from('onnx-weights-v1-data');
    await writeFile(onnxPath, payload1);

    const imp = await importLocalModelFile({ name: 'Custom Voice', category: 'voice', license: 'Apache-2.0', filePath: onnxPath }, { configDir: cfg, modelsDir: dir });
    assert.equal(imp.ok, true);
    assert.equal(imp.id, 'custom-voice');
    assert.equal(imp.source, 'local-file');
    assert.equal(imp.sha256, createHash('sha256').update(payload1).digest('hex'));
    assert.deepEqual(await readdir(path.join(dir, 'custom-voice')), ['Custom_Voice_v1.onnx']);

    const listed = await listModels({ configDir: cfg, modelsDir: dir });
    const added = listed.models.find(m => m.id === 'custom-voice');
    assert.ok(added);
    assert.equal(added.installed, true);
    assert.equal(added.downloadKind, 'local-file');
    assert.equal(added.originalFileName, 'Custom_Voice_v1.onnx');

    // Replacing the same custom model id with a new filename cleans up the stale file.
    const binPath = path.join(srcDir, 'Custom_Voice_v2.bin');
    const payload2 = Buffer.from('bin-weights-v2-data-longer');
    await writeFile(binPath, payload2);
    const imp2 = await importLocalModelFile({ id: 'custom-voice', name: 'Custom Voice v2', filePath: binPath }, { configDir: cfg, modelsDir: dir });
    assert.equal(imp2.sha256, createHash('sha256').update(payload2).digest('hex'));
    assert.deepEqual(await readdir(path.join(dir, 'custom-voice')), ['Custom_Voice_v2.bin']);

    // Guardrails: built-in id, relative path, bad extension, secrets dir, empty file, oversize, symlink.
    await assert.rejects(() => importLocalModelFile({ id: 'kokoro-82m-filmcraft', filePath: onnxPath }, { configDir: cfg, modelsDir: dir }), /built-in catalog/);
    await assert.rejects(() => importLocalModelFile({ id: 'rel-bad', filePath: 'relative/model.onnx' }, { configDir: cfg, modelsDir: dir }), /absolute path/);

    const badExt = path.join(srcDir, 'script.exe');
    await writeFile(badExt, 'nope');
    await assert.rejects(() => importLocalModelFile({ id: 'exe-bad', filePath: badExt }, { configDir: cfg, modelsDir: dir }), /Unsupported model file extension/);

    const secretJson = path.join(cfg, 'vault.json');
    await writeFile(secretJson, '{}');
    await assert.rejects(() => importLocalModelFile({ id: 'secret-bad', filePath: secretJson }, { configDir: cfg, modelsDir: dir }), /secrets configuration directory/);

    const emptyFile = path.join(srcDir, 'empty.onnx');
    await writeFile(emptyFile, Buffer.alloc(0));
    await assert.rejects(() => importLocalModelFile({ id: 'empty-bad', filePath: emptyFile }, { configDir: cfg, modelsDir: dir }), /empty/);

    await assert.rejects(() => importLocalModelFile({ id: 'big-bad', filePath: binPath }, { configDir: cfg, modelsDir: dir, maxBytes: 8 }), /size limit/);

    const linkPath = path.join(srcDir, 'link.onnx');
    let symlinkCreated = false;
    try { await symlink(onnxPath, linkPath); symlinkCreated = true; } catch { /* Windows without symlink privilege */ }
    if (symlinkCreated) {
      await assert.rejects(() => importLocalModelFile({ id: 'sym-bad', filePath: linkPath }, { configDir: cfg, modelsDir: dir }), /symbolic links/);
    }

    await removeModel('custom-voice', { configDir: cfg, modelsDir: dir, removeCustomEntry: true });
    assert.equal((await listModels({ configDir: cfg, modelsDir: dir })).models.length, 1);
  } finally {
    await rm(cfg, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test('saveUploadedModelStream streams uploaded weights, enforces size caps, and rejects bad extensions', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-models-cfg-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-models-dir-'));
  try {
    const up = await saveUploadedModelStream(
      { id: 'uploaded-voice', name: 'Uploaded Voice', fileName: 'my_voice.safetensors', category: 'voice' },
      streamOf(['chunk-1-', 'chunk-2']),
      { configDir: cfg, modelsDir: dir }
    );
    assert.equal(up.ok, true);
    assert.equal(up.source, 'upload');
    assert.equal(up.byteSize, 15);
    assert.equal(up.sha256, createHash('sha256').update('chunk-1-chunk-2').digest('hex'));
    assert.deepEqual(await readdir(path.join(dir, 'uploaded-voice')), ['my_voice.safetensors']);

    await assert.rejects(
      () => saveUploadedModelStream({ id: 'bad-upload', fileName: 'payload.js' }, streamOf(['alert(1)']), { configDir: cfg, modelsDir: dir }),
      /Unsupported model file extension/
    );
    await assert.rejects(
      () => saveUploadedModelStream({ id: 'too-big', fileName: 'big.onnx', contentLength: 20 }, streamOf(['012345678901234567890']), { configDir: cfg, modelsDir: dir, maxBytes: 10 }),
      /size limit/
    );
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
