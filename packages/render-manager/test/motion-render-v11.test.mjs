import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  analyzeImageScopes,
  captureCompositionSnapshots,
  captureDebugViews,
  compileClaimExpression,
  evaluateClaims,
  evaluateClaimsInBrowser,
  renderCompositionToMp4,
  resolveChromiumExecutable,
  scopesOf
} from '../src/index.mjs';
import { resolveMediaExecutable } from '../../ffmpeg/src/resolve.mjs';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function solidRgba(w, h, r, g, b, a = 255) {
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
  }
  return buf;
}

test('scopesOf measures clipping, RGB cast, and Rec.709 skin-tone wedge accurately', () => {
  const white = scopesOf(solidRgba(16, 16, 255, 255, 255), 16, 16);
  assert.equal(white.levels.white, 100);
  assert.equal(white.levels.black, 0);

  const black = scopesOf(solidRgba(16, 16, 0, 0, 0), 16, 16);
  assert.equal(black.levels.black, 100);

  // Dark warm shadow cast (R > G > B)
  const warmDark = scopesOf(solidRgba(16, 16, 40, 20, 10), 16, 16);
  assert.ok(warmDark.levels.shadows[0] > warmDark.levels.shadows[2]);

  // Typical skin tone patch sits near Rec.709 ~123° vectorscope line.
  const skin = scopesOf(solidRgba(16, 16, 210, 160, 130), 16, 16);
  assert.ok(skin.levels.skin > 90, `Expected skin wedge match > 90%, got ${skin.levels.skin}%`);
});

test('claims parser evaluates comparisons safely with zero eval and catches failures', () => {
  assert.equal(compileClaimExpression('abs(10 - 15) == 5')({}), 1);
  assert.equal(compileClaimExpression('max(2, 9) > min(100, 4) and true')({}), 1);
  assert.throws(() => compileClaimExpression('process.exit(1)'), /Unexpected|Unsupported/);

  const snaps = [
    { frame: 0, timeSeconds: 0, width: 1080, height: 1920, layers: { title: { top: 280, bottom: 380, cx: 540, opacity: 1 }, cap: { top: 1300, bottom: 1400 } } },
    { frame: 30, timeSeconds: 1, width: 1080, height: 1920, layers: { title: { top: 1290, bottom: 1350, cx: 540, opacity: 1 }, cap: { top: 1300, bottom: 1400 } } }
  ];
  const res = evaluateClaims([
    { that: 'title.top >= 250 && cap.bottom <= 1520' },
    { that: 'title.bottom < cap.top - 20' }
  ], snaps);
  assert.equal(res.ok, false);
  assert.equal(res.passedCount, 1);
  assert.equal(res.failedCount, 1);
  assert.deepEqual(res.results[1].firstFail, { frame: 30, timeSeconds: 1 });
});

const browserAvailable = process.env.MOTION_STUDIO_SKIP_BROWSER_TESTS !== '1' && Boolean(await resolveChromiumExecutable());

test('motion-render v1.1: deterministic PRNG seed, onion/slice/before-after debug views, claims, scopes & 180° shutter motion blur', { skip: browserAvailable ? false : 'Native Chromium browser executable is required (CI sets MOTION_STUDIO_SKIP_BROWSER_TESTS=1).' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-render-v11-'));
  try {
    const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;width:320px;height:180px;overflow:hidden;background:#141a24}
#box{position:absolute;top:60px;left:20px;width:48px;height:48px;background:#ffe600;border-radius:8px}
#randTag{position:absolute;top:12px;left:12px;color:#fff;font:bold 14px sans-serif}
</style></head><body>
<div id="randTag"></div><div id="box"></div>
<script>
document.getElementById('randTag').textContent = 'R:' + Math.floor(Math.random() * 1000000);
window.__reel = {
  renderFrame(t) {
    const box = document.getElementById('box');
    const x = 20 + Math.min(1, t / 0.2) * 220;
    box.style.left = x + 'px';
  }
};
window.__reel.renderFrame(0);
</script></body></html>`;
    await writeFile(path.join(dir, 'index.html'), html, 'utf8');

    // 1. Seeded Math.random() yields byte-identical snapshots across separate sessions.
    const snapA = await captureCompositionSnapshots({ compositionDir: dir, outputDir: path.join(dir, 'sA'), width: 320, height: 180, timesSeconds: [0.05] });
    const snapB = await captureCompositionSnapshots({ compositionDir: dir, outputDir: path.join(dir, 'sB'), width: 320, height: 180, timesSeconds: [0.05] });
    const hashA = createHash('sha256').update(await readFile(snapA[0].path)).digest('hex');
    const hashB = createHash('sha256').update(await readFile(snapB[0].path)).digest('hex');
    assert.equal(hashA, hashB, 'seeded Math.random() must produce identical frames');

    // 2. Visual debug views: onion, slice, before-after
    const expectedDims = { onion: [320, 180], slice: [320, 30], 'before-after': [960, 180] };
    for (const mode of ['onion', 'slice', 'before-after']) {
      const dbg = await captureDebugViews({ compositionDir: dir, outputDir: path.join(dir, 'dbg'), width: 320, height: 180, fps: 30, timesSeconds: [0, 0.05, 0.1, 0.15, 0.2], mode });
      const bytes = await readFile(dbg.path);
      assert.deepEqual(bytes.subarray(0, 8), PNG_SIG, `${mode} output must be a valid PNG`);
      assert.equal(bytes.readUInt32BE(16), expectedDims[mode][0], `${mode} PNG width`);
      assert.equal(bytes.readUInt32BE(20), expectedDims[mode][1], `${mode} PNG height`);
      assert.ok(bytes.length > 100, `${mode} PNG should contain image content`);
    }

    // 3. Pure-JS scopes via FFmpeg decode
    const scopeOut = await analyzeImageScopes(path.join(dir, 'dbg', 'debug-onion.png'), { maxWidth: 160 });
    assert.equal(scopeOut.width, 160);
    assert.ok(scopeOut.pixelCount > 0);

    // 4. Live browser claims (passing + failing)
    const claimsOut = await evaluateClaimsInBrowser({
      compositionDir: dir, width: 320, height: 180, fps: 30, durationSeconds: 0.2, sampleCount: 5,
      claims: [
        { that: 'box.top >= 50 && box.bottom <= 120' },
        { that: 'box.right < 150' }
      ]
    });
    assert.equal(claimsOut.results[0].ok, true);
    assert.equal(claimsOut.results[1].ok, false);
    assert.ok(claimsOut.results[1].firstFail);

    // 5. 180° shutter motion blur MP4 (exact 6 frames at 30/1)
    const mp4 = path.join(dir, 'blur.mp4');
    const rendered = await renderCompositionToMp4({
      compositionDir: dir, outputFile: mp4, width: 320, height: 180,
      frameRate: { numerator: 30, denominator: 1 }, durationFrames: 6,
      quality: 'draft', motionBlur: true, motionBlurSamples: 3
    });
    assert.equal(rendered.motionBlurSamples, 3);
    const ffprobeExe = resolveMediaExecutable('ffprobe').executable || 'ffprobe';
    const probeJson = await new Promise((resolve, reject) => {
      const p = spawn(ffprobeExe, ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=width,height,nb_read_frames,r_frame_rate', '-of', 'json', mp4], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = '';
      p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
      p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
      p.once('error', reject);
      p.once('close', code => code === 0 ? resolve(out) : reject(new Error(err)));
    });
    const st = JSON.parse(probeJson).streams[0];
    assert.equal(st.width, 320);
    assert.equal(st.height, 180);
    assert.equal(st.r_frame_rate, '30/1');
    assert.equal(Number(st.nb_read_frames), 6, 'tmix shutter blur must emit exact frame count');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
