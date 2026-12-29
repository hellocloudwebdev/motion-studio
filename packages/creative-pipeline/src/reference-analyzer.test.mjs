import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { analyzeReferenceVideo, classifyPacing } from './reference-analyzer.mjs';
import { normalizeIntake } from './index.mjs';
import { resolveMediaExecutable } from '../../ffmpeg/src/resolve.mjs';
const ffmpegBin = () => resolveMediaExecutable('ffmpeg').executable || 'ffmpeg';

test('analyzeReferenceVideo detects dimensions, pacing, cuts and brightness while enforcing sourceRoot', async () => {
  assert.equal(classifyPacing(1.2), 'fast');
  assert.equal(classifyPacing(3.0), 'moderate');
  assert.equal(classifyPacing(6.0), 'measured');

  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ref-'));
  try {
    const ref = path.join(root, 'ref.mp4');
    await new Promise((resolve, reject) => {
      const child = spawn(ffmpegBin(), [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=0x111111:s=320x180:r=10:d=1',
        '-f', 'lavfi', '-i', 'color=c=0xeeeeee:s=320x180:r=10:d=1',
        '-f', 'lavfi', '-i', 'color=c=0x111111:s=320x180:r=10:d=1',
        '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
        '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', ref
      ], { shell: false, stdio: 'ignore' });
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg exit ' + code)));
    });
    const insights = await analyzeReferenceVideo(ref, { sourceRoot: root });
    assert.equal(insights.width, 320);
    assert.equal(insights.height, 180);
    assert.equal(insights.aspectRatio, '16:9');
    assert.ok(insights.cutCount >= 2, 'expected >=2 scene cuts, got ' + insights.cutCount);
    assert.equal(insights.pacing, 'fast');
    assert.equal(insights.untrustedMetadataIgnored, true);

    const intake = normalizeIntake({ idea: 'Build a sharp launch teaser', options: { durationSeconds: 15, referenceInsights: insights } });
    assert.equal(intake.requested.referenceInsights.pacing, 'fast');

    await mkdir(path.join(root, 'other'), { recursive: true });
    await assert.rejects(() => analyzeReferenceVideo(ref, { sourceRoot: path.join(root, 'other') }), /escapes/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
