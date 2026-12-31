// Pure-JS Video Scopes (Waveform, RGB Parade, Vectorscope, Histogram & Levels).
// Adapted from Phantom-Con-Artist/jatraa `src/film/draw/scopes.ts` (MIT License).
// Zero npm dependencies; decodes PNG/video frames via fixed-argv FFmpeg (`shell: false`).

import { spawn } from 'node:child_process';
import { resolveMediaExecutable } from '../../ffmpeg/src/resolve.mjs';

const COLUMNS = 256;
const SHARES = [0.005, 0.05, 0.5, 0.95, 0.995];
// Rec.709 skin-tone line angle in Cb/Cr vectorscope space (~123°).
const SKIN_ANGLE_DEG = 123;

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function quantiles(hist, total) {
  if (total <= 0) return SHARES.map(() => 0);
  const out = [];
  let acc = 0;
  let si = 0;
  for (let level = 0; level < 256 && si < SHARES.length; level += 1) {
    acc += hist[level];
    while (si < SHARES.length && acc >= total * SHARES[si]) {
      out.push(Number(((level / 255) * 100).toFixed(1)));
      si += 1;
    }
  }
  while (out.length < SHARES.length) out.push(100);
  return out;
}

/**
 * Computes broadcast waveform, RGB parade, vectorscope, histogram, shadow/highlight
 * RGB balance, clipping ratios, and Rec.709 skin-tone statistics from raw RGBA bytes.
 */
export function scopesOf(rgbaBytes, width, height) {
  const w = Math.max(1, Math.floor(Number(width)));
  const h = Math.max(1, Math.floor(Number(height)));
  const cols = Math.min(COLUMNS, w);
  const waves = new Uint32Array(4 * cols * 256);
  const steps = new Uint32Array(4 * 256);
  const vectors = new Uint32Array(256 * 256);

  let blackCount = 0;
  let whiteCount = 0;
  let count = 0;
  let satSum = 0;
  let satMax = 0;
  let skinCount = 0;
  let skinOffSum = 0;
  const shadowSum = [0, 0, 0];
  let shadowCount = 0;
  const lightSum = [0, 0, 0];
  let lightCount = 0;

  for (let y = 0; y < h; y += 1) {
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x += 1) {
      const idx = rowOff + x * 4;
      const r = rgbaBytes[idx];
      const g = rgbaBytes[idx + 1];
      const b = rgbaBytes[idx + 2];
      const a = rgbaBytes[idx + 3];
      if (a === 0) continue;

      const lum = Math.min(255, Math.max(0, Math.round(luma(r, g, b))));
      const col = Math.min(cols - 1, Math.floor((x / w) * cols));

      waves[0 * cols * 256 + col * 256 + lum] += 1;
      waves[1 * cols * 256 + col * 256 + r] += 1;
      waves[2 * cols * 256 + col * 256 + g] += 1;
      waves[3 * cols * 256 + col * 256 + b] += 1;

      steps[0 * 256 + lum] += 1;
      steps[1 * 256 + r] += 1;
      steps[2 * 256 + g] += 1;
      steps[3 * 256 + b] += 1;

      if (r <= 1 && g <= 1 && b <= 1) blackCount += 1;
      if (r >= 254 && g >= 254 && b >= 254) whiteCount += 1;

      if (lum <= 64) {
        shadowSum[0] += r; shadowSum[1] += g; shadowSum[2] += b; shadowCount += 1;
      } else if (lum >= 192) {
        lightSum[0] += r; lightSum[1] += g; lightSum[2] += b; lightCount += 1;
      }

      // Rec.709 Cb / Cr mapped to [0, 255] centered at 128.
      const rn = r / 255, gn = g / 255, bn = b / 255;
      const yy = luma(rn, gn, bn);
      const cb = (bn - yy) / 1.8556;
      const cr = (rn - yy) / 1.5748;
      const vx = Math.min(255, Math.max(0, Math.round(128 + cb * 255)));
      const vy = Math.min(255, Math.max(0, Math.round(128 - cr * 255)));
      vectors[vy * 256 + vx] += 1;

      const sat = Math.hypot(cb, cr) * 200;
      satSum += sat;
      if (sat > satMax) satMax = sat;

      // Approximate skin-tone wedge (Rec.709 vectorscope hue 103°..143°, moderate chroma & luma)
      if (sat >= 10 && sat <= 70 && yy >= 0.12 && yy <= 0.9) {
        const deg = ((Math.atan2(cr, cb) * 180) / Math.PI + 360) % 360;
        const delta = deg - SKIN_ANGLE_DEG;
        if (Math.abs(delta) <= 20) {
          skinCount += 1;
          skinOffSum += delta;
        }
      }
      count += 1;
    }
  }

  const bias = (sums, n) => {
    if (!n) return [0, 0, 0];
    const avg = [sums[0] / n, sums[1] / n, sums[2] / n];
    const m = (avg[0] + avg[1] + avg[2]) / 3;
    return [Number((avg[0] - m).toFixed(2)), Number((avg[1] - m).toFixed(2)), Number((avg[2] - m).toFixed(2))];
  };

  return {
    columns: cols,
    count,
    waves,
    steps,
    vectors,
    levels: {
      light: quantiles(steps.subarray(0, 256), count),
      red: quantiles(steps.subarray(256, 512), count),
      green: quantiles(steps.subarray(512, 768), count),
      blue: quantiles(steps.subarray(768, 1024), count),
      black: count ? Number(((blackCount / count) * 100).toFixed(2)) : 0,
      white: count ? Number(((whiteCount / count) * 100).toFixed(2)) : 0,
      shadows: bias(shadowSum, shadowCount),
      lights: bias(lightSum, lightCount),
      strength: count ? Number((satSum / count).toFixed(1)) : 0,
      strongest: Number(satMax.toFixed(1)),
      skin: count ? Number(((skinCount / count) * 100).toFixed(2)) : 0,
      off: skinCount ? Number((skinOffSum / skinCount).toFixed(1)) : 0
    }
  };
}

/**
 * Decodes an image or single frame via FFmpeg to raw RGBA and computes scopes.
 * Defaults to a fast 320px-wide analysis proxy while preserving full color balance.
 */
export async function analyzeImageScopes(imagePath, { maxWidth = 320, seekSeconds = null } = {}) {
  const ffmpegExe = resolveMediaExecutable('ffmpeg').executable || 'ffmpeg';
  const ffprobeExe = resolveMediaExecutable('ffprobe').executable || 'ffprobe';

  // Read native aspect ratio to pick clean proxy dimensions.
  const probeArgs = ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', imagePath];
  const probeRaw = await new Promise((resolve, reject) => {
    const p = spawn(ffprobeExe, probeArgs, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.once('error', reject);
    p.once('close', code => code === 0 ? resolve(out) : reject(new Error(`ffprobe exited ${code}: ${err}`)));
  });
  const stream = JSON.parse(probeRaw).streams?.[0];
  if (!stream?.width || !stream?.height) throw new Error(`Could not determine dimensions of ${imagePath}`);

  const scaleW = Math.min(stream.width, Math.max(16, Math.round(Number(maxWidth) || 320)));
  const scaleH = Math.max(2, Math.round((stream.height * scaleW) / stream.width));

  const ffArgs = [
    '-hide_banner', '-loglevel', 'error',
    ...(Number.isFinite(seekSeconds) && seekSeconds >= 0 ? ['-ss', String(seekSeconds)] : []),
    '-i', imagePath,
    '-frames:v', '1',
    '-vf', `scale=${scaleW}:${scaleH}`,
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'
  ];
  const buf = await new Promise((resolve, reject) => {
    const chunks = [];
    let err = '';
    const p = spawn(ffmpegExe, ffArgs, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', c => chunks.push(c));
    p.stderr.setEncoding('utf8'); p.stderr.on('data', d => err += d);
    p.once('error', reject);
    p.once('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg exited ${code}: ${err}`)));
  });
  const { levels, count, columns } = scopesOf(buf, scaleW, scaleH);
  return { width: scaleW, height: scaleH, pixelCount: count, columns, levels };
}
