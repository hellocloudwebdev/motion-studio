import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildVideoClipPlan, generateVideoClip } from './generate-video-clip.mjs';
import { searchStockVideos, downloadStockVideo } from './stock-provider.mjs';

test('generateVideoClip produces an FFprobe-verified deterministic MP4 with exact frame count', async () => {
  assert.throws(() => buildVideoClipPlan({ width: 10, height: 10 }), /width must be/);
  assert.throws(() => buildVideoClipPlan({ palette: ['#fff'] }), /2-8 hex/);
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-vidgen-'));
  try {
    const receipt = await generateVideoClip({
      projectRoot: root,
      outputPath: path.join(root, 'bg.mp4'),
      width: 320, height: 180,
      fps: { numerator: 30, denominator: 1 },
      durationFrames: 15,
      seed: 7
    });
    assert.equal(receipt.verified, true);
    assert.equal(receipt.rightsStatus, 'generated');
    assert.equal(receipt.media.width, 320);
    assert.equal(receipt.media.height, 180);
    assert.equal(receipt.media.frameCount, 15);
    assert.ok(receipt.byteSize > 0);
    assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('stock provider stays opt-in and returns unknown rightsStatus on mocked search', async () => {
  await assert.rejects(() => searchStockVideos('city skyline', { env: {} }), /disabled by default/);
  await assert.rejects(() => downloadStockVideo({ downloadUrl: 'https://example.com/a.mp4' }, { outputPath: 'a.mp4', projectRoot: '.', env: {} }), /disabled by default/);
  const mockFetch = async () => ({
    ok: true,
    json: async () => ({
      videos: [{
        id: 42, duration: 8, width: 1920, height: 1080, url: 'https://pexels.com/v/42',
        user: { name: 'Creator' },
        video_files: [{ file_type: 'video/mp4', width: 1920, height: 1080, link: 'https://cdn.example.com/42.mp4' }]
      }]
    })
  });
  const res = await searchStockVideos('city', { env: { MOTION_STUDIO_ENABLE_STOCK_SEARCH: 'true', PEXELS_API_KEY: 'test-key' }, fetchImpl: mockFetch });
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].rightsStatus, 'unknown');
  assert.equal(res.results[0].downloadUrl, 'https://cdn.example.com/42.mp4');
});
