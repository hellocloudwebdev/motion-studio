import { spawn } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { resolveMediaExecutable } from '../../ffmpeg/src/resolve.mjs';

// Reference-video intake analyzer (ROADMAP M1.1 §1–2). Treats all embedded
// media metadata and stream tags as untrusted input; outputs bounded,
// numeric pacing/visual guidance only (never prompt instructions).

function runMedia(executable, args, { signal } = {}) {
  if (!['ffmpeg', 'ffprobe'].includes(executable)) throw new Error('Only ffmpeg/ffprobe are allowed.');
  const actual = resolveMediaExecutable(executable).executable || executable;
  return new Promise((resolve, reject) => {
    const child = spawn(actual, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(executable + ' exited ' + code + ': ' + stderr.slice(-1000))));
  });
}

function gcd(a, b) {
  let x = Math.abs(Math.round(a)), y = Math.abs(Math.round(b));
  while (y) { const t = y; y = x % y; x = t; }
  return x || 1;
}

export function classifyPacing(avgShotSeconds) {
  if (!Number.isFinite(avgShotSeconds) || avgShotSeconds <= 0) return 'unknown';
  if (avgShotSeconds < 2.0) return 'fast';
  if (avgShotSeconds <= 4.5) return 'moderate';
  return 'measured';
}

export async function analyzeReferenceVideo(videoPath, { sourceRoot, sceneThreshold = 0.35, signal } = {}) {
  if (typeof videoPath !== 'string' || !videoPath.trim() || videoPath.includes('\0')) {
    throw new Error('videoPath must be a non-empty safe path.');
  }
  if (!Number.isFinite(sceneThreshold) || sceneThreshold <= 0.05 || sceneThreshold >= 0.99) {
    throw new Error('sceneThreshold must be between 0.05 and 0.99.');
  }
  const resolved = await realpath(path.resolve(videoPath));
  if (sourceRoot) {
    const realRoot = await realpath(path.resolve(sourceRoot));
    const rel = path.relative(realRoot, resolved);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Reference video escapes the approved sourceRoot.');
    }
  }
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error('Reference video must be a regular file.');

  const probeRes = await runMedia('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', resolved], { signal });
  const parsed = JSON.parse(probeRes.stdout);
  const video = (parsed.streams || []).find(s => s.codec_type === 'video');
  const audio = (parsed.streams || []).find(s => s.codec_type === 'audio');
  if (!video || !(video.width > 0 && video.height > 0)) throw new Error('Reference video contains no valid video stream.');

  const durationSeconds = Number(parsed.format?.duration || video.duration || 0);
  const div = gcd(video.width, video.height);
  const aspectRatio = `${Math.round(video.width / div)}:${Math.round(video.height / div)}`;

  const cutRes = await runMedia('ffmpeg', [
    '-hide_banner', '-nostats', '-i', resolved,
    '-vf', `select='gt(scene,${sceneThreshold.toFixed(2)})',showinfo`,
    '-an', '-f', 'null', '-'
  ], { signal });
  const cutTimestamps = [...cutRes.stderr.matchAll(/pts_time:([0-9.]+)/g)]
    .map(m => Number(Number(m[1]).toFixed(3)))
    .filter(t => Number.isFinite(t) && t > 0 && t < durationSeconds);

  const lumaRes = await runMedia('ffmpeg', [
    '-hide_banner', '-nostats', '-i', resolved,
    '-vf', 'fps=1,signalstats,metadata=print:file=-',
    '-an', '-f', 'null', '-'
  ], { signal });
  const yavgs = [...lumaRes.stdout.matchAll(/YAVG=([\d.]+)/g)].map(m => Number(m[1])).filter(Number.isFinite);
  const ymins = [...lumaRes.stdout.matchAll(/YMIN=([\d.]+)/g)].map(m => Number(m[1])).filter(Number.isFinite);
  const ymaxs = [...lumaRes.stdout.matchAll(/YMAX=([\d.]+)/g)].map(m => Number(m[1])).filter(Number.isFinite);
  const avgBrightness = yavgs.length ? Number((yavgs.reduce((a, b) => a + b, 0) / yavgs.length / 255).toFixed(3)) : null;
  const avgContrast = ymins.length && ymaxs.length
    ? Number((ymins.map((min, i) => ((ymaxs[i] ?? min) - min) / 255).reduce((a, b) => a + b, 0) / ymins.length).toFixed(3))
    : null;

  const shotCount = cutTimestamps.length + 1;
  const averageShotSeconds = durationSeconds > 0 ? Number((durationSeconds / shotCount).toFixed(2)) : null;
  return {
    sourceFile: path.basename(resolved),
    width: video.width,
    height: video.height,
    aspectRatio,
    frameRate: video.avg_frame_rate || video.r_frame_rate || null,
    durationSeconds: Number(durationSeconds.toFixed(3)),
    videoCodec: video.codec_name || null,
    hasAudio: Boolean(audio),
    cutCount: cutTimestamps.length,
    cutTimestamps: cutTimestamps.slice(0, 50),
    shotCount,
    averageShotSeconds,
    pacing: classifyPacing(averageShotSeconds),
    visualTone: {
      avgBrightness,
      avgContrast,
      look: avgBrightness === null ? 'unknown' : avgBrightness < 0.35 ? 'dark' : avgBrightness > 0.65 ? 'bright' : 'balanced'
    },
    untrustedMetadataIgnored: true
  };
}
