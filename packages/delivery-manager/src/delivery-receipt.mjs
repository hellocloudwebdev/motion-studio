// Phase 7: Verified DeliveryReceipt builder.
// Verifies a rendered media artifact actually exists, is non-empty, probes
// cleanly with FFprobe, optionally decodes frames with FFmpeg, and returns a
// checksummed DeliveryReceipt. Prevents false "completed" states when media
// is missing, corrupt, zero-duration, or unplayable.

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { runMediaCommand } from '../../ffmpeg/src/index.mjs';

function parseRationalFps(raw) {
  if (!raw || typeof raw !== 'string') return null;
  if (/^\d+\/\d+$/.test(raw)) {
    const [n, d] = raw.split('/').map(Number);
    return d > 0 ? Number((n / d).toFixed(3)) : null;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(3)) : null;
}

export async function verifyAndBuildDeliveryReceipt({
  filePath,
  runId = null,
  projectId = null,
  qaResult = null,
  verifyDecode = false,
  runCommandImpl = runMediaCommand,
  signal
} = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('filePath is required to verify a DeliveryReceipt.');
  }
  const resolved = path.resolve(filePath);
  const info = await stat(resolved).catch(() => null);
  if (!info || !info.isFile() || info.size === 0) {
    throw new Error(`Delivery artifact is missing or empty: ${resolved}`);
  }
  const bytes = await readFile(resolved);
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  const probe = await runCommandImpl('ffprobe', [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', resolved
  ], { signal });
  let parsed;
  try { parsed = JSON.parse(probe.stdout || '{}'); }
  catch { throw new Error(`FFprobe returned invalid JSON for ${resolved}.`); }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find(s => s.codec_type === 'video') || null;
  const audio = streams.find(s => s.codec_type === 'audio') || null;
  const durationSeconds = Number(parsed.format?.duration ?? video?.duration ?? 0);
  if (!video || !Number.isInteger(video.width) || !Number.isInteger(video.height) || video.width <= 0 || video.height <= 0) {
    throw new Error(`Delivery artifact has no valid video stream: ${resolved}`);
  }
  if (!(durationSeconds > 0)) {
    throw new Error(`Delivery artifact has zero or invalid duration: ${resolved}`);
  }

  let decodeVerified = false;
  if (verifyDecode) {
    await runCommandImpl('ffmpeg', ['-v', 'error', '-i', resolved, '-f', 'null', '-'], { signal });
    decodeVerified = true;
  }

  return {
    schemaVersion: '1.0.0',
    runId,
    projectId,
    verified: true,
    playable: true,
    decodeVerified,
    path: resolved,
    sha256,
    byteSize: info.size,
    durationSeconds: Number(durationSeconds.toFixed(3)),
    width: video.width,
    height: video.height,
    fps: parseRationalFps(video.avg_frame_rate || video.r_frame_rate),
    container: parsed.format?.format_name || path.extname(resolved).slice(1).toLowerCase() || null,
    videoCodec: video.codec_name || null,
    hasAudio: Boolean(audio),
    audioCodec: audio?.codec_name || null,
    audioSampleRate: audio?.sample_rate ? Number(audio.sample_rate) : null,
    audioChannels: audio?.channels ? Number(audio.channels) : null,
    qaResult: qaResult || null,
    verifiedAt: new Date().toISOString()
  };
}
