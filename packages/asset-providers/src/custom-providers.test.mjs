import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateCustomImage, generateCustomVideo, searchCustomWeb, searchStockImages } from './custom-providers.mjs';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

test('searchStockImages supports custom and opt-in Pexels/Unsplash endpoints', async () => {
  await assert.rejects(() => searchStockImages('sunset', { env: {} }), /disabled by default/);
  const seen = [];
  const res = await searchStockImages('studio lights', {
    provider: 'custom',
    baseUrl: 'http://127.0.0.1:8090/images',
    authMode: 'bearer',
    authToken: 'tok-123',
    env: {},
    fetchImpl: async (url, opts) => {
      seen.push({ url, opts });
      return new Response(JSON.stringify({
        results: [{ id: '42', width: 1920, height: 1080, downloadUrl: 'https://cdn.example.com/42.jpg', sourceUrl: 'https://cdn.example.com/page/42', author: 'Ada' }]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.equal(seen[0].opts.headers.Authorization, 'Bearer tok-123');
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].rightsStatus, 'unknown');
});

test('generateCustomImage validates endpoint, writes verified PNG, and marks rightsStatus unknown', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ms-custom-img-'));
  try {
    await assert.rejects(
      () => generateCustomImage('test', { baseUrl: 'http://remote.example.com/img', projectRoot: root, outputPath: path.join(root, 'a.png'), env: {} }),
      /must use https:\/\//
    );
    const receipt = await generateCustomImage('minimal blue square', {
      baseUrl: 'http://127.0.0.1:8091/generate',
      model: 'my-model',
      authMode: 'none',
      projectRoot: root,
      outputPath: path.join(root, 'assets', 'out.png'),
      env: {},
      fetchImpl: async () => new Response(JSON.stringify({ imageBase64: ONE_PIXEL_PNG.toString('base64') }), { status: 200, headers: { 'content-type': 'application/json' } })
    });
    assert.equal(receipt.verified, true);
    assert.equal(receipt.provider, 'custom');
    assert.equal(receipt.rightsStatus, 'unknown');
    assert.equal(receipt.image.width, 1);
    assert.equal(receipt.image.height, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('generateCustomVideo rejects insecure URLs and searchCustomWeb sanitizes results', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ms-custom-vid-'));
  try {
    await assert.rejects(
      () => generateCustomVideo('pan', { baseUrl: 'http://169.254.169.254/vid', projectRoot: root, outputPath: path.join(root, 'v.mp4'), env: {} }),
      /metadata/
    );
    const web = await searchCustomWeb('motion design pacing', {
      baseUrl: 'https://search.example.com/query',
      authMode: 'api-key',
      apiKey: 'search-key',
      env: {},
      fetchImpl: async () => new Response(JSON.stringify({
        results: [
          { title: 'Good', url: 'https://example.com/a', snippet: 'Tip' },
          { title: 'Bad scheme', url: 'javascript:alert(1)', snippet: 'Nope' }
        ]
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    });
    assert.equal(web.results.length, 1);
    assert.equal(web.results[0].url, 'https://example.com/a');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
