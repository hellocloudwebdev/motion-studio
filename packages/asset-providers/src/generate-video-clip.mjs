import { rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { prepareWorkspaceOutput, run, sha256File } from './runtime.mjs';

export const VIDEO_CLIP_TERMS = 'Locally synthesized, no third-party material';
export const DEFAULT_VIDEO_PALETTE = ['#0F172A', '#1E3A8A', '#22C55E'];
const DIMENSION_RANGE = { min: 160, max: 3840 };
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const expandHex = hex => (hex.length === 4 ? '#' + [...hex.slice(1)].map(c => c + c).join('') : hex);

export function buildVideoClipPlan({
  width = 1280,
  height = 720,
  fps = { numerator: 30, denominator: 1 },
  durationFrames = 90,
  palette = DEFAULT_VIDEO_PALETTE,
  speed = 0.02,
  seed = 42,
  videoCodec = 'libx264',
  crf = 20
} = {}) {
  for (const [name, value] of [['width', width], ['height', height]]) {
    if (!Number.isInteger(value) || value < DIMENSION_RANGE.min || value > DIMENSION_RANGE.max) {
      throw new Error(name + ' must be an integer between ' + DIMENSION_RANGE.min + ' and ' + DIMENSION_RANGE.max + '.');
    }
  }
  const num = Number(fps?.numerator), den = Number(fps?.denominator);
  if (!Number.isInteger(num) || num <= 0 || !Number.isInteger(den) || den <= 0) {
    throw new Error('fps must be a positive integer rational { numerator, denominator }.');
  }
  if (!Number.isInteger(durationFrames) || durationFrames < 1 || durationFrames > 3600) {
    throw new Error('durationFrames must be an integer between 1 and 3600.');
  }
  if (!Array.isArray(palette) || palette.length < 2 || palette.length > 8) {
    throw new Error('palette must contain 2-8 hex colors.');
  }
  const colors = palette.map(color => {
    if (typeof color !== 'string' || !HEX_COLOR.test(color.trim())) {
      throw new Error('palette entries must be hex colors like #0F172A.');
    }
    return '0x' + expandHex(color.trim()).slice(1).toUpperCase();
  });
  if (!Number.isFinite(speed) || speed < 0 || speed > 0.5) throw new Error('speed must be a finite number between 0 and 0.5.');
  if (!Number.isInteger(seed) || seed < 0 || seed > 2 ** 32 - 1) throw new Error('seed must be an integer between 0 and 4294967295.');
  if (!['libx264', 'libvpx-vp9'].includes(videoCodec)) throw new Error('videoCodec must be libx264 or libvpx-vp9.');
  if (!Number.isFinite(crf) || crf < 0 || crf > 51) throw new Error('crf must be between 0 and 51.');

  const fpsArg = den === 1 ? String(num) : num + '/' + den;
  const durationSeconds = durationFrames * den / num;
  const source = 'gradients=s=' + width + 'x' + height +
    ':' + colors.map((c, i) => 'c' + i + '=' + c).join(':') +
    ':nb_colors=' + colors.length + ':seed=' + seed +
    ':speed=' + speed.toFixed(4) + ':rate=' + fpsArg + ':d=' + durationSeconds.toFixed(6);
  const ext = videoCodec === 'libvpx-vp9' ? '.webm' : '.mp4';
  const codecArgs = videoCodec === 'libvpx-vp9'
    ? ['-c:v', 'libvpx-vp9', '-crf', String(Math.round(crf)), '-b:v', '0', '-pix_fmt', 'yuv420p']
    : ['-c:v', 'libx264', '-crf', String(Math.round(crf)), '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  return {
    params: { width, height, fps: { numerator: num, denominator: den }, durationFrames, durationSeconds, palette: colors.map(c => '#' + c.slice(2)), speed, seed, videoCodec, crf: Math.round(crf) },
    args: ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', source, '-frames:v', String(durationFrames), '-r', fpsArg, '-an', ...codecArgs],
    extension: ext
  };
}

export async function generateVideoClip({ outputPath, projectRoot, signal, timeoutMs = 180_000, ...options } = {}) {
  const plan = buildVideoClipPlan(options);
  const { root, output, realDirectory } = await prepareWorkspaceOutput({ projectRoot, outputPath, label: 'Video clip output' });
  const temp = path.join(realDirectory, '.asset-video-' + process.pid + '-' + Date.now() + plan.extension);
  try {
    await run('ffmpeg', [...plan.args, temp], { cwd: realDirectory, signal, timeoutMs });
    const probe = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', temp], { cwd: realDirectory, signal, timeoutMs });
    const parsed = JSON.parse(probe.stdout);
    const video = (parsed.streams || []).find(s => s.codec_type === 'video');
    if (!video || video.width !== plan.params.width || video.height !== plan.params.height) {
      throw new Error('Generated video clip failed FFprobe dimension verification.');
    }
    const frameProbe = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'json', temp], { cwd: realDirectory, signal, timeoutMs });
    const frameCount = Number(JSON.parse(frameProbe.stdout).streams?.[0]?.nb_read_frames);
    if (frameCount !== plan.params.durationFrames) {
      throw new Error('Generated video clip frame count mismatch: expected ' + plan.params.durationFrames + ', got ' + frameCount + '.');
    }
    await rename(temp, output);
    const info = await stat(output);
    if (!info.isFile() || info.size === 0) throw new Error('Generated video clip output is empty.');
    return {
      provider: 'ffmpeg-lavfi',
      kind: 'video',
      variant: 'motion-gradient',
      params: plan.params,
      projectRoot: root,
      output,
      byteSize: info.size,
      sha256: await sha256File(output),
      media: {
        width: video.width,
        height: video.height,
        videoCodec: video.codec_name,
        frameRate: video.avg_frame_rate || video.r_frame_rate,
        frameCount,
        durationSeconds: Number(parsed.format?.duration || video.duration || 0),
        hasAudio: false
      },
      rightsStatus: 'generated',
      terms: VIDEO_CLIP_TERMS,
      verified: true
    };
  } finally {
    await rm(temp, { force: true });
  }
}
