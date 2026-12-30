import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { buildSsimPsnrPlan, parseSsimPsnrLogs, resolveMediaExecutable } from '../../ffmpeg/src/index.mjs';
import { evaluateRenderEvidence } from '../../core/src/render-qa.mjs';
import { computeSsimPsnr } from '../src/media-analysis.mjs';
import { runDeterminismProbe } from '../src/determinism-probe.mjs';

function runFfmpeg(args) {
  const exe = resolveMediaExecutable('ffmpeg').executable;
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => (code === 0 ? resolve() : reject(new Error(stderr))));
  });
}

test('buildSsimPsnrPlan uses fixed array args and parseSsimPsnrLogs parses exact and lossy scores', () => {
  const plan = buildSsimPsnrPlan({ reference: 'a.png', candidate: 'b.png' });
  assert.equal(plan.executable, 'ffmpeg');
  assert.ok(Array.isArray(plan.args));
  assert.ok(plan.args.includes('[0:v][1:v]ssim;[0:v][1:v]psnr'));

  const exact = parseSsimPsnrLogs(
    '[Parsed_ssim_0 @ 0x1] SSIM Y:1.000000 (inf) U:1.000000 (inf) V:1.000000 (inf) All:1.000000 (inf)\n' +
    '[Parsed_psnr_1 @ 0x2] PSNR y:inf u:inf v:inf average:inf min:inf max:inf'
  );
  assert.equal(exact.ssim, 1);
  assert.equal(exact.psnrDb, null);
  assert.equal(exact.identical, true);

  const lossy = parseSsimPsnrLogs(
    '[Parsed_ssim_0 @ 0x1] SSIM Y:0.991000 U:0.994000 V:0.995000 All:0.992345 (21.160)\n' +
    '[Parsed_psnr_1 @ 0x2] PSNR y:41.20 u:45.00 v:44.80 average:42.50 min:40.00 max:48.00'
  );
  assert.equal(lossy.ssim, 0.992345);
  assert.equal(lossy.psnrDb, 42.5);
  assert.equal(lossy.identical, false);
});

test('runDeterminismProbe verifies byte equality, detects variance, and feeds render-qa optional fields', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-det-probe-'));
  try {
    const a0 = path.join(dir, 'a0.bin');
    const b0 = path.join(dir, 'b0.bin');
    const a1 = path.join(dir, 'a1.bin');
    const b1 = path.join(dir, 'b1.bin');
    await writeFile(a0, Buffer.from('frame-zero'));
    await writeFile(b0, Buffer.from('frame-zero'));
    await writeFile(a1, Buffer.from('frame-one-A'));
    await writeFile(b1, Buffer.from('frame-one-B'));

    const passProbe = await runDeterminismProbe({ sessionAFrames: [a0], sessionBFrames: [b0] });
    assert.equal(passProbe.deterministic, true);
    assert.equal(passProbe.exactByteMatch, true);
    assert.equal(passProbe.mismatches.length, 0);

    const failProbe = await runDeterminismProbe({
      sessionAFrames: [a0, a1],
      sessionBFrames: [b0, b1],
      requireExactBytes: true
    });
    assert.equal(failProbe.deterministic, false);
    assert.equal(failProbe.exactByteMatch, false);
    assert.equal(failProbe.mismatches.length, 1);

    const qa = evaluateRenderEvidence(
      {
        verified: true,
        productionReady: true,
        output: '/out.mp4',
        bytes: 1000,
        fps: 30,
        checks: { hasVideo: true },
        frameEvidence: [{ atSeconds: 0.5, path: a0, bytes: 10, decoded: true }]
      },
      {
        referenceComparison: { passed: false, ssim: 0.85, psnrDb: 28.4 },
        determinism: failProbe
      }
    );
    assert.equal(qa.passed, false);
    assert.ok(qa.defects.some(d => d.code === 'REFERENCE_DRIFT'));
    assert.ok(qa.defects.some(d => d.code === 'NONDETERMINISTIC_RENDER'));
    assert.equal(qa.referenceComparison.ssim, 0.85);
    assert.equal(qa.determinism.deterministic, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('computeSsimPsnr measures identical and differing PNG frames via FFmpeg', {
  skip: !resolveMediaExecutable('ffmpeg').executable && 'FFmpeg is required'
}, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-ssim-live-'));
  try {
    const red = path.join(dir, 'red.png');
    const redCopy = path.join(dir, 'red2.png');
    const blue = path.join(dir, 'blue.png');
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=0.04', '-frames:v', '1', red]);
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=0.04', '-frames:v', '1', redCopy]);
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:d=0.04', '-frames:v', '1', blue]);

    const same = await computeSsimPsnr(red, redCopy, { minSsim: 0.9999 });
    assert.equal(same.identical, true);
    assert.equal(same.ssim, 1);
    assert.equal(same.passed, true);

    const diff = await computeSsimPsnr(red, blue, { minSsim: 0.95 });
    assert.equal(diff.identical, false);
    assert.ok(diff.ssim !== null && diff.ssim < 0.95);
    assert.equal(diff.passed, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
