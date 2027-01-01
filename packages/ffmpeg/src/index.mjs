import path from 'node:path';
import { spawn } from 'node:child_process';
import { access, mkdir, stat, writeFile } from 'node:fs/promises';

export { resolveMediaExecutable, probeMediaExecutableVersion, buildMediaBinaryCandidates } from './resolve.mjs';
import { resolveMediaExecutable } from './resolve.mjs';
// P3.3 deterministic audio-reactive analysis (frame-bound envelope contract).
export { analyzeAudioEnvelope, downsampleEnvelope, envelopeToChartData } from './audio-reactive.mjs';
// M1.3 platform export presets and safe subtitle-style helpers.
export { PLATFORM_EXPORT_PRESETS, resolvePlatformPreset, formatSubtitleForceStyle, validateSubtitleLanguage, validateBitrate, validateAudioSampleRate, validatePixelFormat, buildColorGradeFilter } from './presets.mjs';
export { VOICE_MASTERING_PRESETS, getVoiceMasteringFilterChain, splitAudioCue, trimAudioCue } from './audio-chain.mjs';
import { buildColorGradeFilter, formatSubtitleForceStyle, validateAudioSampleRate, validateBitrate, validatePixelFormat } from './presets.mjs';

function assertSafePath(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + ' must be a non-empty path.');
  if (value.includes('\0')) throw new Error(label + ' contains a null byte.');
  // Line-based consumers (e.g. the concat demuxer list file) treat a control
  // character as a directive boundary — reject them before any escaping.
  if (/[\n\r\u2028\u2029]/.test(value)) throw new Error(label + ' contains a line-break control character.');
  return path.resolve(value);
}

export function buildTranscodePlan({ input, output, width, height, fps, videoCodec = 'libx264', audioCodec = 'aac', crf = 18 } = {}) {
  const source = assertSafePath(input, 'input');
  const target = assertSafePath(output, 'output');
  if (source === target) throw new Error('Input and output paths must differ.');
  if (![width, height, fps, crf].every(Number.isFinite) || width <= 0 || height <= 0 || fps <= 0 || crf < 0 || crf > 51) throw new Error('Invalid transcode settings.');
  const args = ['-hide_banner', '-y', '-i', source, '-vf', 'scale=' + Math.round(width) + ':' + Math.round(height) + ',fps=' + fps, '-c:v', videoCodec, '-crf', String(Math.round(crf)), '-c:a', audioCodec, '-movflags', '+faststart', target];
  return { executable: 'ffmpeg', args, input: source, output: target, expected: { width: Math.round(width), height: Math.round(height), fps, videoCodec, audioCodec } };
}

export function buildProbePlan({ input } = {}) {
  const source = assertSafePath(input, 'input');
  return { executable: 'ffprobe', args: ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', source], input: source };
}

export function parseProbeOutput(text) {
  const value = JSON.parse(text);
  const video = (value.streams || []).find(stream => stream.codec_type === 'video');
  const audio = (value.streams || []).find(stream => stream.codec_type === 'audio');
  if (!video) throw new Error('No video stream found.');
  const pixFmt = video.pix_fmt || null;
  const hasAlpha = pixFmt ? /^(rgba|argb|bgra|abgr|rgba64|yuva|ya\d|pal8|gbrap)/i.test(pixFmt) : false;
  const videoBitRate = Number.isFinite(Number(video.bit_rate)) ? Number(video.bit_rate) : null;
  const audioSampleRate = Number.isFinite(Number(audio?.sample_rate)) ? Number(audio.sample_rate) : null;
  const audioChannels = Number.isInteger(audio?.channels) ? audio.channels : null;
  const audioBitRate = Number.isFinite(Number(audio?.bit_rate)) ? Number(audio.bit_rate) : null;
  return {
    durationSeconds: Number(value.format?.duration || video.duration || 0),
    width: video.width,
    height: video.height,
    frameRate: video.avg_frame_rate || video.r_frame_rate,
    videoCodec: video.codec_name,
    pixFmt,
    colorSpace: video.color_space || null,
    colorPrimaries: video.color_primaries || null,
    colorTransfer: video.color_transfer || null,
    hasAlpha,
    videoBitRate,
    audioCodec: audio?.codec_name || null,
    hasAudio: Boolean(audio),
    audioSampleRate,
    audioChannels,
    audioBitRate
  };
}

const SAFE_VIDEO_CODECS = new Set(['libx264', 'libx265', 'prores_ks', 'libvpx-vp9']);
const SAFE_AUDIO_CODECS = new Set(['aac', 'libmp3lame', 'libopus', 'pcm_s16le']);

// Roadmap M1.3 overlays: approved logos/watermarks and timed end cards burned
// into the delivered master/variants by the same single verified transcode
// path. Positions are box-or-preset; timed overlays use the enable window.
const OVERLAY_POSITIONS = {
  'top-left': (width, height, margin) => ({ x: margin, y: margin }),
  'top-right': (width, height, margin) => ({ x: width - margin, y: margin }),
  'bottom-left': (width, height, margin) => ({ x: margin, y: height - margin }),
  'bottom-right': (width, height, margin) => ({ x: width - margin, y: height - margin })
};

function normalizeOverlays(overlays, { width, height, fps }) {
  if (overlays === undefined) return [];
  if (!Array.isArray(overlays)) throw new Error('overlays must be an array of { path, box|position, ... } overlay specs.');
  const margin = Math.max(8, Math.round(Math.min(width, height) * 0.04));
  return overlays.map((source, index) => {
    if (!source || typeof source !== 'object') throw new Error('overlays[' + index + '] must be an object with a path.');
    const file = assertSafePath(source.path, 'overlays[' + index + '].path');
    const opacity = Number(source.opacity ?? 1);
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error('overlays[' + index + '].opacity must be between 0 and 1.');
    let box;
    if (source.box !== undefined) {
      const b = source.box;
      if (!b || typeof b !== 'object') throw new Error('overlays[' + index + '].box must be an object { x, y, width, height }.');
      const x = Math.round(Number(b.x)), y = Math.round(Number(b.y)), w = Math.round(Number(b.width)), h = Math.round(Number(b.height));
      if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > width || y + h > height) throw new Error('overlays[' + index + '].box must fit inside the ' + width + 'x' + height + ' canvas.');
      box = { x, y, width: w, height: h };
    } else {
      const position = String(source.position || 'bottom-right');
      if (!OVERLAY_POSITIONS[position]) throw new Error('overlays[' + index + '].position must be one of ' + Object.keys(OVERLAY_POSITIONS).join(', ') + ' when no box is given.');
      const boxWidth = Math.round(Number(source.width ?? Math.round(width * 0.18))), boxHeight = Math.round(Number(source.height ?? Math.round(height * 0.18)));
      if (![boxWidth, boxHeight].every(Number.isFinite) || boxWidth <= 0 || boxHeight <= 0) throw new Error('overlays[' + index + '] width/height must be positive finite numbers.');
      const anchor = OVERLAY_POSITIONS[position](width, height, margin);
      box = { x: Math.max(0, Math.min(anchor.x - (position.includes('right') ? boxWidth : 0), width - boxWidth)), y: Math.max(0, Math.min(anchor.y - (position.includes('top') ? 0 : boxHeight), height - boxHeight)), width: boxWidth, height: boxHeight };
    }
    const startSeconds = source.startSeconds === undefined ? null : Number(source.startSeconds);
    const endSeconds = source.endSeconds === undefined ? null : Number(source.endSeconds);
    if (startSeconds !== null && (!Number.isFinite(startSeconds) || startSeconds < 0)) throw new Error('overlays[' + index + '].startSeconds must be a non-negative finite number.');
    if (endSeconds !== null && (!Number.isFinite(endSeconds) || endSeconds <= 0)) throw new Error('overlays[' + index + '].endSeconds must be a positive finite number.');
    if (startSeconds !== null && endSeconds !== null && endSeconds <= startSeconds) throw new Error('overlays[' + index + '].endSeconds must be greater than startSeconds.');
    return {
      path: file, box, opacity,
      kind: ['logo', 'overlay', 'endcard'].includes(source.kind) ? source.kind : 'overlay',
      ...(startSeconds !== null ? { startSeconds } : {}),
      ...(endSeconds !== null ? { endSeconds } : {})
    };
  });
}

function buildOverlayChain(overlays, baseLabel, width, height) {
  const filters = [];
  let current = baseLabel;
  overlays.forEach((overlay, index) => {
    const inputIndex = index + 1;
    const prepared = 'ov' + index + 'pre';
    const chain = ['scale=' + overlay.box.width + ':' + overlay.box.height + ':force_original_aspect_ratio=decrease', 'format=rgba'];
    if (overlay.opacity < 1) chain.push('colorchannelmixer=aa=' + overlay.opacity.toFixed(3));
    filters.push('[' + inputIndex + ':v]' + chain.join(',') + '[' + prepared + ']');
    const window = overlay.startSeconds !== undefined && overlay.endSeconds !== undefined
      ? ':enable=\'between(t,' + overlay.startSeconds.toFixed(3) + ',' + overlay.endSeconds.toFixed(3) + ')\''
      : overlay.startSeconds !== undefined
        ? ':enable=\'gte(t,' + overlay.startSeconds.toFixed(3) + ')\''
        : overlay.endSeconds !== undefined
          ? ':enable=\'lte(t,' + overlay.endSeconds.toFixed(3) + ')\''
          : '';
    const out = index === overlays.length - 1 ? 'vout' : 'ov' + index;
    filters.push('[' + current + '][' + prepared + ']overlay=x=' + overlay.box.x + ':y=' + overlay.box.y + ':eof_action=repeat' + window + '[' + out + ']');
    current = out;
  });
  return { filters, finalLabel: current };
}

export function buildFinalizationPlan({ input, output, width, height, fps, durationSeconds, videoCodec = 'libx264', audioCodec = 'aac', crf = 18, videoBitrate, maxrate, bufsize, audioBitrate, audioSampleRate, pixelFormat, audioInputs = [], subtitlePath, burnSubtitles = false, subtitleStyle = null, colorGrade = null, audioRequired = false, overlays = [] } = {}) {
  const base = buildTranscodePlan({ input, output, width, height, fps, videoCodec, audioCodec, crf });
  if (durationSeconds !== undefined && (!Number.isFinite(durationSeconds) || durationSeconds <= 0)) throw new Error('durationSeconds must be a positive finite number.');
  if (!SAFE_VIDEO_CODECS.has(videoCodec) || !SAFE_AUDIO_CODECS.has(audioCodec)) throw new Error('Codec is not in the delivery allowlist.');
  const safeVideoBitrate = validateBitrate(videoBitrate, 'videoBitrate');
  const safeMaxrate = validateBitrate(maxrate, 'maxrate');
  const safeBufsize = validateBitrate(bufsize, 'bufsize');
  const safeAudioBitrate = validateBitrate(audioBitrate, 'audioBitrate');
  const safeAudioSampleRate = validateAudioSampleRate(audioSampleRate);
  const safePixelFormat = validatePixelFormat(pixelFormat);
  const forceStyle = burnSubtitles ? formatSubtitleForceStyle(subtitleStyle) : null;
  const colorGradeFilter = buildColorGradeFilter(colorGrade);
  const lutPath = colorGrade?.lutPath ? assertSafePath(colorGrade.lutPath, 'colorGrade.lutPath') : null;
  if (!Array.isArray(audioInputs)) throw new Error('audioInputs must be an array.');
  const normalizedAudio = audioInputs.map((source, index) => {
    const file = assertSafePath(source.path, 'audio input ' + index);
    const offset = Number(source.offsetSeconds || 0), sourceIn = Number(source.sourceInSeconds || 0), volume = Number(source.volume ?? 1);
    const duration = source.durationSeconds === undefined ? null : Number(source.durationSeconds);
    const fadeIn = Number(source.fadeInSeconds || 0), fadeOut = Number(source.fadeOutSeconds || 0);
    if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(sourceIn) || sourceIn < 0 || !Number.isFinite(volume) || volume < 0 || volume > 4 || duration !== null && (!Number.isFinite(duration) || duration <= 0) || !Number.isFinite(fadeIn) || fadeIn < 0 || !Number.isFinite(fadeOut) || fadeOut < 0 || fadeOut && duration === null || duration !== null && fadeIn + fadeOut > duration) throw new Error('Invalid audio offset, gain, cue duration or fade range.');
    if (source.duckAgainstNarration !== undefined && typeof source.duckAgainstNarration !== 'boolean') throw new Error('duckAgainstNarration must be boolean.');
    return { path: file, offset, sourceIn, volume, duration, fadeIn, fadeOut, duckAgainstNarration: source.duckAgainstNarration === true, label: ['narration', 'music', 'sfx', 'ambience'].includes(source.kind) ? source.kind : 'audio' };
  });
  if (audioRequired && !normalizedAudio.length) throw new Error('This delivery requires audio, but no audio inputs were supplied.');
  const normalizedOverlays = normalizeOverlays(overlays, { width: Math.round(width), height: Math.round(height), fps });
  const target = assertSafePath(output, 'output');
  const inputs = [assertSafePath(input, 'input')];
  const args = ['-hide_banner', '-y', '-i', inputs[0]];
  for (const source of normalizedAudio) { args.push('-i', source.path); inputs.push(source.path); }
  for (const overlay of normalizedOverlays) { args.push('-i', overlay.path); inputs.push(overlay.path); }
  const filters = ['[0:v]scale=' + Math.round(width) + ':' + Math.round(height) + ':force_original_aspect_ratio=decrease,pad=' + Math.round(width) + ':' + Math.round(height) + ':(ow-iw)/2:(oh-ih)/2,fps=' + fps + '[vbase]'];
  let videoLabel = 'vbase';
  if (colorGradeFilter) {
    filters.push('[' + videoLabel + ']' + colorGradeFilter + '[vgrade]');
    videoLabel = 'vgrade';
  }
  if (subtitlePath && burnSubtitles) {
    const escaped = assertSafePath(subtitlePath, 'subtitle').replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
    const styleOption = forceStyle ? ":force_style='" + forceStyle + "'" : '';
    filters.push("[vbase]subtitles='" + escaped + "'" + styleOption + '[vsub]');
    videoLabel = 'vsub';
  } else if (subtitlePath) {
    // Subtitles are packaged as sidecar files unless burnSubtitles is set.
  }
  if (normalizedOverlays.length) {
    const overlayChain = buildOverlayChain(normalizedOverlays, videoLabel, Math.round(width), Math.round(height));
    filters.push(...overlayChain.filters);
  } else {
    filters.push('[' + videoLabel + ']null[vout]');
  }
  if (normalizedAudio.length) {
    normalizedAudio.forEach((a, i) => {
      const chain = ['volume=' + a.volume];
      if (a.sourceIn > 0 && a.duration !== null) chain.push('atrim=start=' + a.sourceIn.toFixed(6) + ':duration=' + a.duration.toFixed(6), 'asetpts=PTS-STARTPTS');
      else if (a.sourceIn > 0) chain.push('atrim=start=' + a.sourceIn.toFixed(6), 'asetpts=PTS-STARTPTS');
      else if (a.duration !== null) chain.push('atrim=duration=' + a.duration.toFixed(6), 'asetpts=PTS-STARTPTS');
      if (a.fadeIn) chain.push('afade=t=in:st=0:d=' + a.fadeIn.toFixed(6));
      if (a.fadeOut) chain.push('afade=t=out:st=' + (a.duration - a.fadeOut).toFixed(6) + ':d=' + a.fadeOut.toFixed(6));
      const delay = Math.round(a.offset * 1000);
      chain.push('adelay=' + delay + '|' + delay);
      filters.push('[' + (i + 1) + ':a]' + chain.join(',') + '[a' + i + ']');
    });
    const narration = normalizedAudio.findIndex(a => a.label === 'narration');
    const duckedIndices = normalizedAudio.map((a, i) => a.duckAgainstNarration ? i : -1).filter(i => i >= 0);
    if (duckedIndices.length && narration < 0) throw new Error('Audio ducking requires at least one narration track.');
    if (duckedIndices.includes(narration)) throw new Error('Narration cannot be ducked against itself.');
    const sidechainLabels = new Map();
    if (duckedIndices.length) {
      const labels = duckedIndices.map((_, index) => 'narrationduck' + index);
      labels.push('narrationmix');
      filters.push('[a' + narration + ']asplit=' + labels.length + labels.map(label => '[' + label + ']').join(''));
      duckedIndices.forEach((index, duckIndex) => sidechainLabels.set(index, labels[duckIndex]));
    }
    const ducked = normalizedAudio.map((a, i) => {
      if (!a.duckAgainstNarration) return '[' + (i === narration && duckedIndices.length ? 'narrationmix' : 'a' + i) + ']';
      const out = 'duck' + i;
      filters.push('[a' + i + '][' + sidechainLabels.get(i) + ']sidechaincompress=threshold=0.035:ratio=8:attack=15:release=250:makeup=1[' + out + ']');
      return '[' + out + ']';
    });
    const audioPadding = durationSeconds === undefined ? '' : ',apad=whole_dur=' + durationSeconds.toFixed(6);
    filters.push(ducked.join('') + 'amix=inputs=' + ducked.length + ':duration=longest:normalize=0' + audioPadding + '[aout]');
  }
  args.push('-filter_complex', filters.join(';'), '-map', '[vout]');
  if (normalizedAudio.length) args.push('-map', '[aout]'); else args.push('-map', '0:a?');
  args.push('-c:v', videoCodec);
  if (videoCodec === 'prores_ks') args.push('-profile:v', '3', '-pix_fmt', safePixelFormat || 'yuv422p10le');
  else if (videoCodec === 'libvpx-vp9') {
    args.push('-crf', String(Math.round(crf)), '-b:v', safeVideoBitrate || '0', '-pix_fmt', safePixelFormat || 'yuv420p');
  } else {
    args.push('-crf', String(Math.round(crf)));
    if (safeMaxrate) args.push('-maxrate', safeMaxrate);
    if (safeBufsize) args.push('-bufsize', safeBufsize);
    if (safeVideoBitrate && !safeMaxrate) args.push('-b:v', safeVideoBitrate);
    args.push('-pix_fmt', safePixelFormat || 'yuv420p');
  }
  args.push('-c:a', audioCodec);
  if (safeAudioBitrate && audioCodec !== 'pcm_s16le') args.push('-b:a', safeAudioBitrate);
  else if (audioCodec === 'aac') args.push('-b:a', '192k');
  if (safeAudioSampleRate) args.push('-ar', String(safeAudioSampleRate));
  if (durationSeconds !== undefined) args.push('-t', Number(durationSeconds).toFixed(6));
  if (!target.toLowerCase().endsWith('.webm')) args.push('-movflags', '+faststart');
  args.push(target);
  return { executable: 'ffmpeg', args, input: inputs[0], inputs, output: target, expected: { width: Math.round(width), height: Math.round(height), fps, durationSeconds, videoCodec, audioCodec, audioBitrate: safeAudioBitrate || (audioCodec === 'aac' ? '192k' : null), audioSampleRate: safeAudioSampleRate || null, pixelFormat: safePixelFormat || (videoCodec === 'prores_ks' ? 'yuv422p10le' : 'yuv420p'), videoBitrate: safeVideoBitrate || null, maxrate: safeMaxrate || null, audioRequired, hasAudio: normalizedAudio.length > 0 }, audio: normalizedAudio, overlays: normalizedOverlays, subtitlePath: subtitlePath ? assertSafePath(subtitlePath, 'subtitle') : null, subtitleStyle: forceStyle, colorGrade: colorGradeFilter, lutPath };
}

export function runMediaCommand(executable, args, { cwd, signal, onProgress = () => {}, env = process.env } = {}) {
  if (!['ffmpeg', 'ffprobe'].includes(executable)) throw new Error('Only FFmpeg and FFprobe commands are permitted.');
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) throw new Error('Media command arguments must be safe strings.');
  const resolved = resolveMediaExecutable(executable, { env });
  const command = resolved.found ? resolved.executable : executable;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; onProgress({ stream: 'stdout', text: chunk }); });
    child.stderr.on('data', chunk => { stderr += chunk; onProgress({ stream: 'stderr', text: chunk }); });
    child.once('error', err => {
      if (err?.code === 'ENOENT' && !resolved.found) {
        reject(new Error(`${resolved.hint || `${executable} is unavailable.`}`));
      } else {
        reject(err);
      }
    });
    child.once('close', code => code === 0 ? resolve({ code, stdout, stderr }) : reject(new Error(executable + ' failed with exit code ' + code + '\n' + (stderr || stdout).slice(-8000))));
  });
}

export async function probeMedia(input, options = {}) {
  const plan = buildProbePlan({ input });
  const result = await runMediaCommand(plan.executable, plan.args, options);
  return parseProbeOutput(result.stdout);
}

export function inspectMedia(media, expected = {}) {
  const failures = [];
  if (!media?.width || !media?.height || !media?.videoCodec || !(media.durationSeconds > 0)) failures.push({ code: 'MEDIA_VIDEO_STREAM_INVALID', message: 'Output has no valid video stream or duration.' });
  if (expected.width && media.width !== expected.width) failures.push({ code: 'MEDIA_WIDTH_MISMATCH', expected: expected.width, actual: media.width });
  if (expected.height && media.height !== expected.height) failures.push({ code: 'MEDIA_HEIGHT_MISMATCH', expected: expected.height, actual: media.height });
  if (expected.fps) { const [n, d = '1'] = String(media.frameRate).split('/'); if (!Number.isFinite(Number(n) / Number(d)) || Math.abs(Number(n) / Number(d) - expected.fps) >= 0.001) failures.push({ code: 'MEDIA_FRAME_RATE_MISMATCH', expected: expected.fps, actual: media.frameRate }); }
  if (expected.audioRequired && !media.hasAudio) failures.push({ code: 'MEDIA_AUDIO_MISSING', message: 'Delivery contract requires an audio stream.' });
  if (expected.durationSeconds && Math.abs(media.durationSeconds - expected.durationSeconds) > (expected.durationToleranceSeconds ?? 0.05)) failures.push({ code: 'MEDIA_DURATION_MISMATCH', expected: expected.durationSeconds, actual: media.durationSeconds });
  return { passed: failures.length === 0, failures, media };
}

export async function finalizeMedia(options = {}) {
  const plan = buildFinalizationPlan(options);
  await access(plan.input);
  for (const input of plan.inputs.slice(1)) await access(input);
  if (plan.subtitlePath) await access(plan.subtitlePath);
  if (plan.lutPath) await access(plan.lutPath);
  await mkdir(path.dirname(plan.output), { recursive: true });
  await runMediaCommand(plan.executable, plan.args, options);
  const outputStat = await stat(plan.output);
  if (!outputStat.isFile() || outputStat.size === 0) throw new Error('FFmpeg returned without a non-empty output file.');
  const media = await probeMedia(plan.output, options);
  const result = inspectMedia(media, { width: plan.expected.width, height: plan.expected.height, fps: plan.expected.fps, durationSeconds: plan.expected.durationSeconds, durationToleranceSeconds: 1 / plan.expected.fps + 0.02, audioRequired: plan.expected.audioRequired });
  const receipt = { output: plan.output, bytes: outputStat.size, verified: result.passed, media: result.media, checks: result, createdAt: new Date().toISOString(), input: plan.input, audio: plan.audio, overlays: plan.overlays, subtitlePath: plan.subtitlePath, subtitleStyle: plan.subtitleStyle, colorGrade: plan.colorGrade };
  if (!result.passed) throw Object.assign(new Error('Final media failed independent FFprobe inspection.'), { receipt });
  return receipt;
}

// Assembly-time audio cues (P3.3): narration/SFX mixed into the assembled
// master. Frame-agnostic by contract — offsets/durations/fades arrive in
// seconds, computed by the caller. Same fail-closed normalization rules as
// finalizeMedia, plus an optional `duckAgainst` path that must reference
// another input in the same list (sidechaincompress source). Idempotent: the
// normalized output is itself valid input, so callers may pre-normalize (e.g.
// render-manager fail-fast validation) and pass the result on.
export function normalizeAssemblyAudioInputs(audioInputs) {
  if (audioInputs === undefined) return [];
  if (!Array.isArray(audioInputs)) throw new Error('audioInputs must be an array of { path, offsetSeconds, ... } audio cues.');
  const normalized = audioInputs.map((source, index) => {
    if (!source || typeof source !== 'object') throw new Error('audioInputs[' + index + '] must be an object with a path.');
    const file = assertSafePath(source.path, 'audioInputs[' + index + '].path');
    const offset = Number(source.offsetSeconds || 0), volume = Number(source.volume ?? 1);
    const duration = source.durationSeconds === undefined ? null : Number(source.durationSeconds);
    const fadeIn = Number(source.fadeInSeconds || 0), fadeOut = Number(source.fadeOutSeconds || 0);
    if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(volume) || volume < 0 || volume > 4 || duration !== null && (!Number.isFinite(duration) || duration <= 0) || !Number.isFinite(fadeIn) || fadeIn < 0 || !Number.isFinite(fadeOut) || fadeOut < 0 || fadeOut && duration === null || duration !== null && fadeIn + fadeOut > duration) throw new Error('Invalid audio offset, gain, cue duration or fade range for audioInputs[' + index + '].');
    if (source.duckAgainst !== undefined && source.duckAgainst !== null && (typeof source.duckAgainst !== 'string' || !source.duckAgainst.trim())) throw new Error('audioInputs[' + index + '].duckAgainst must be the path of another audio input when provided.');
    const duckAgainst = source.duckAgainst === undefined || source.duckAgainst === null ? null : assertSafePath(source.duckAgainst, 'audioInputs[' + index + '].duckAgainst');
    return {
      path: file, offsetSeconds: offset, volume,
      ...(duration !== null ? { durationSeconds: duration } : {}),
      fadeInSeconds: fadeIn, fadeOutSeconds: fadeOut,
      ...(duckAgainst !== null ? { duckAgainst } : {})
    };
  });
  const byPath = new Map(normalized.map(cue => [cue.path, cue]));
  for (const [index, cue] of normalized.entries()) {
    if (cue.duckAgainst === undefined) continue;
    const target = byPath.get(cue.duckAgainst);
    if (!target) throw new Error('audioInputs[' + index + '].duckAgainst must reference another audio input path; no audio input resolves to ' + cue.duckAgainst + '.');
    if (target === cue) throw new Error('audioInputs[' + index + '] cannot duck against itself.');
  }
  return normalized;
}

// Mixing graph for assembly audio: per-cue volume/trim/fade chains ending in an
// adelay offset, then one amix padded/trimmed to the concat timeline length.
// Ducking mirrors finalizeMedia: each duck-against target is split so one copy
// feeds the sidechain of every input that ducks against it and one copy
// reaches the final mix.
export function buildAssemblyAudioMixGraph(audioInputs, totalSeconds) {
  const filters = [];
  audioInputs.forEach((cue, index) => {
    const duration = cue.durationSeconds === undefined ? null : cue.durationSeconds;
    const chain = ['volume=' + cue.volume];
    if (duration !== null) chain.push('atrim=duration=' + duration.toFixed(6), 'asetpts=PTS-STARTPTS');
    if (cue.fadeInSeconds) chain.push('afade=t=in:st=0:d=' + cue.fadeInSeconds.toFixed(6));
    if (cue.fadeOutSeconds) chain.push('afade=t=out:st=' + (duration - cue.fadeOutSeconds).toFixed(6) + ':d=' + cue.fadeOutSeconds.toFixed(6));
    const delay = Math.round(cue.offsetSeconds * 1000);
    chain.push('adelay=' + delay + '|' + delay);
    filters.push('[' + (index + 1) + ':a]' + chain.join(',') + '[a' + index + ']');
  });
  const targetByDucked = new Map(), duckersByTarget = new Map();
  for (const [index, cue] of audioInputs.entries()) {
    if (cue.duckAgainst === undefined) continue;
    const targetIndex = audioInputs.findIndex(item => item.path === cue.duckAgainst);
    targetByDucked.set(index, targetIndex);
    if (!duckersByTarget.has(targetIndex)) duckersByTarget.set(targetIndex, []);
    duckersByTarget.get(targetIndex).push(index);
  }
  const sidechainLabelByDucked = new Map();
  for (const [targetIndex, duckedIndices] of duckersByTarget) {
    const labels = duckedIndices.map((_, position) => 'sidechain' + targetIndex + 'x' + position);
    labels.push('targetmix' + targetIndex);
    filters.push('[a' + targetIndex + ']asplit=' + labels.length + labels.map(label => '[' + label + ']').join(''));
    duckedIndices.forEach((duckedIndex, position) => sidechainLabelByDucked.set(duckedIndex, labels[position]));
  }
  for (const [duckedIndex] of targetByDucked) {
    filters.push('[a' + duckedIndex + '][' + sidechainLabelByDucked.get(duckedIndex) + ']sidechaincompress=threshold=0.035:ratio=8:attack=15:release=250:makeup=1[duck' + duckedIndex + ']');
  }
  const mixInputs = audioInputs.map((_, index) => targetByDucked.has(index) ? '[duck' + index + ']' : duckersByTarget.has(index) ? '[targetmix' + index + ']' : '[a' + index + ']');
  filters.push(mixInputs.join('') + 'amix=inputs=' + audioInputs.length + ':duration=longest:normalize=0,apad=whole_dur=' + totalSeconds.toFixed(6) + '[aout]');
  return filters.join(';');
}

// Mux normalized audio cues into an existing video MP4 without re-encoding video.
export async function muxAudioIntoVideo({ videoPath, outputPath, audioInputs, durationSeconds, audioBitrate = '192k', sampleRate = 48000, channels = 2, signal } = {}) {
  const srcVideo = assertSafePath(videoPath, 'videoPath');
  const outVideo = assertSafePath(outputPath, 'outputPath');
  const normalized = normalizeAssemblyAudioInputs(audioInputs);
  if (!normalized.length) throw new Error('muxAudioIntoVideo requires at least one audio input.');
  const totalSeconds = Number(durationSeconds);
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) throw new Error('muxAudioIntoVideo requires a positive durationSeconds.');
  const filterGraph = buildAssemblyAudioMixGraph(normalized, totalSeconds);
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', srcVideo];
  for (const cue of normalized) args.push('-i', cue.path);
  args.push(
    '-filter_complex', filterGraph,
    '-map', '0:v:0', '-map', '[aout]',
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', audioBitrate, '-ar', String(sampleRate), '-ac', String(channels),
    '-t', totalSeconds.toFixed(6),
    '-movflags', '+faststart',
    outVideo
  );
  await mkdir(path.dirname(outVideo), { recursive: true });
  await runMediaCommand('ffmpeg', args, { signal });
  return probeMedia(outVideo, { signal });
}

// Scene assembly (v2 master refresh path): concat per-scene MP4 segments in
// exact IR scene order through the FFmpeg concat demuxer with a deterministic
// re-encode. Every segment is probed before encoding and the assembled master
// is probed afterwards; any mismatch fails closed with a receipt attached.
// With audioInputs the cues are mixed into the concat output (aac); without
// them the args stay exactly the video-only contract (-an).
export function buildSceneAssemblyPlan({ sceneFiles, fps, output, videoCodec = 'libx264', crf = 18, width, height, audioInputs } = {}) {
  if (!Array.isArray(sceneFiles) || !sceneFiles.length) throw new Error('Scene assembly requires a non-empty sceneFiles array.');
  const numerator = Number(fps?.numerator), denominator = Number(fps?.denominator);
  if (!Number.isInteger(numerator) || numerator <= 0 || !Number.isInteger(denominator) || denominator <= 0) throw new Error('Scene assembly requires a positive integer rational fps.');
  if (!SAFE_VIDEO_CODECS.has(videoCodec)) throw new Error('Video codec is not in the delivery allowlist.');
  if (!Number.isFinite(crf) || crf < 0 || crf > 51) throw new Error('Invalid crf.');
  const target = assertSafePath(output, 'output');
  const segments = sceneFiles.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error('sceneFiles[' + index + '] must be an object with path and durationFrames.');
    const segmentPath = assertSafePath(entry.path, 'sceneFiles[' + index + '].path');
    if (!Number.isInteger(entry.durationFrames) || entry.durationFrames <= 0) throw new Error('sceneFiles[' + index + '].durationFrames must be a positive integer.');
    return { path: segmentPath, durationFrames: entry.durationFrames };
  });
  let expectedWidth = null, expectedHeight = null;
  if (width !== undefined || height !== undefined) {
    expectedWidth = Number(width); expectedHeight = Number(height);
    if (!Number.isInteger(expectedWidth) || expectedWidth <= 0 || !Number.isInteger(expectedHeight) || expectedHeight <= 0) throw new Error('Scene assembly target dimensions must be positive integers when provided.');
  }
  const fpsArgument = denominator === 1 ? String(numerator) : numerator + '/' + denominator;
  const listPath = path.join(path.dirname(target), path.basename(target) + '.concat-list.txt');
  // Concat demuxer list entries: absolute paths, quoted, with ffmpeg's single-
  // quote escaping; forward slashes keep Windows paths parseable.
  const listEntries = segments.map(segment => "file '" + segment.path.replace(/\\/g, '/').replace(/'/g, "'\\''") + "'");
  const audio = normalizeAssemblyAudioInputs(audioInputs);
  const frameCount = segments.reduce((sum, segment) => sum + segment.durationFrames, 0);
  const totalSeconds = frameCount * denominator / numerator;
  const args = ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', listPath];
  for (const cue of audio) args.push('-i', cue.path);
  if (audio.length) args.push('-map', '0:v', '-filter_complex', buildAssemblyAudioMixGraph(audio, totalSeconds), '-map', '[aout]');
  args.push('-c:v', videoCodec);
  if (videoCodec === 'prores_ks') args.push('-profile:v', '3', '-pix_fmt', 'yuv422p10le');
  else if (videoCodec === 'libvpx-vp9') args.push('-crf', String(Math.round(crf)), '-b:v', '0', '-pix_fmt', 'yuv420p');
  else args.push('-crf', String(Math.round(crf)), '-pix_fmt', 'yuv420p');
  // Re-encode at the exact rational fps. Audio is dropped (-an) unless cues
  // were supplied; then the mix is encoded as aac and hard-trimmed to the
  // concat timeline so the master duration stays frame-authoritative.
  args.push('-r', fpsArgument);
  if (audio.length) args.push('-c:a', 'aac', '-b:a', '192k', '-t', totalSeconds.toFixed(6));
  else args.push('-an');
  if (!target.toLowerCase().endsWith('.webm')) args.push('-movflags', '+faststart');
  args.push(target);
  return { executable: 'ffmpeg', args, listPath, listEntries, output: target, sceneFiles: segments, fps: { numerator, denominator }, fpsArgument, audioInputs: audio, expected: { width: expectedWidth, height: expectedHeight, fps: numerator / denominator, frameCount, videoCodec, crf: Math.round(crf), hasAudio: audio.length > 0 } };
}

export async function countVideoFrames(input, options = {}) {
  const source = assertSafePath(input, 'input');
  const result = await runMediaCommand('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'json', source], options);
  const count = Number(JSON.parse(result.stdout).streams?.[0]?.nb_read_frames);
  if (!Number.isInteger(count) || count < 0) throw new Error('FFprobe could not count decoded video frames for ' + source + '.');
  return count;
}

function rationalFrameRateValue(frameRate) {
  const [n, d = '1'] = String(frameRate).split('/');
  const value = Number(n) / Number(d);
  return Number.isFinite(value) ? value : NaN;
}

export async function assembleScenes(options = {}) {
  const plan = buildSceneAssemblyPlan(options);
  const fpsValue = plan.expected.fps;
  // One frame of container-rounding slack, matching render-manager's
  // durationWithinOneFrame convention.
  const frameTolerance = 1 / fpsValue + 0.02;
  const timeoutMs = options.timeoutMs === undefined ? null : Number(options.timeoutMs);
  if (timeoutMs !== null && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) throw new Error('timeoutMs must be a positive number when provided.');
  const timeoutController = timeoutMs !== null ? new AbortController() : null;
  const signals = [options.signal, timeoutController?.signal].filter(Boolean);
  const commandSignal = signals.length ? AbortSignal.any(signals) : undefined;
  const timer = timeoutController ? setTimeout(() => timeoutController.abort(), timeoutMs) : null;
  try {
    // Fail closed before encoding: every segment must exist and match the
    // target dimensions, frame rate and declared frame duration.
    const segments = [];
    let targetWidth = plan.expected.width, targetHeight = plan.expected.height;
    for (const [index, segment] of plan.sceneFiles.entries()) {
      try { await access(segment.path); }
      catch { throw new Error('Scene segment file is missing: ' + segment.path); }
      const media = await probeMedia(segment.path, { signal: commandSignal });
      if (targetWidth === null) { targetWidth = media.width; targetHeight = media.height; }
      const mismatches = [];
      if (media.width !== targetWidth || media.height !== targetHeight) mismatches.push({ code: 'SCENE_DIMENSION_MISMATCH', expected: { width: targetWidth, height: targetHeight }, actual: { width: media.width, height: media.height } });
      if (Math.abs(rationalFrameRateValue(media.frameRate) - fpsValue) >= 0.001) mismatches.push({ code: 'SCENE_FRAME_RATE_MISMATCH', expected: fpsValue, actual: media.frameRate });
      const expectedSeconds = segment.durationFrames / fpsValue;
      if (Math.abs(media.durationSeconds - expectedSeconds) > frameTolerance) mismatches.push({ code: 'SCENE_DURATION_MISMATCH', expectedFrames: segment.durationFrames, expectedSeconds, actualSeconds: media.durationSeconds });
      if (mismatches.length) throw Object.assign(new Error('Scene segment ' + index + ' failed pre-assembly verification: ' + mismatches.map(item => item.code).join(', ') + ' (' + segment.path + ')'), { mismatches, segmentPath: segment.path });
      segments.push({ path: segment.path, durationFrames: segment.durationFrames, durationSeconds: media.durationSeconds, width: media.width, height: media.height, frameRate: media.frameRate });
    }
    // Same fail-closed rule for assembly audio: every cue file must exist
    // before the encode starts.
    for (const cue of plan.audioInputs) {
      try { await access(cue.path); }
      catch { throw new Error('Audio input file is missing: ' + cue.path); }
    }
    await mkdir(path.dirname(plan.output), { recursive: true });
    await writeFile(plan.listPath, plan.listEntries.join('\n') + '\n', 'utf8');
    try { await runMediaCommand(plan.executable, plan.args, { signal: commandSignal, onProgress: options.onLine }); }
    catch (error) {
      if (timeoutController?.signal.aborted) throw new Error('Scene assembly timed out after ' + timeoutMs + 'ms.');
      throw error;
    }
    const outputStat = await stat(plan.output);
    if (!outputStat.isFile() || outputStat.size === 0) throw new Error('FFmpeg returned without a non-empty assembled master at ' + plan.output);
    const media = await probeMedia(plan.output, { signal: commandSignal });
    const frameCount = await countVideoFrames(plan.output, { signal: commandSignal });
    const expectedAudioSeconds = plan.expected.hasAudio ? plan.expected.frameCount / fpsValue : null;
    const checks = {
      widthMatches: media.width === targetWidth,
      heightMatches: media.height === targetHeight,
      frameRateMatch: Math.abs(rationalFrameRateValue(media.frameRate) - fpsValue) < 0.001,
      frameCountMatchesTimeline: frameCount === plan.expected.frameCount,
      audioStreamPresent: !plan.expected.hasAudio || (media.hasAudio === true && media.audioCodec === 'aac'),
      audioDurationMatchesTimeline: !plan.expected.hasAudio || Math.abs(media.durationSeconds - expectedAudioSeconds) <= frameTolerance,
      nonEmpty: outputStat.size > 0
    };
    const receipt = {
      output: plan.output, bytes: outputStat.size, verified: Object.values(checks).every(Boolean),
      checks, media, frameCount, expectedFrameCount: plan.expected.frameCount,
      sceneCount: plan.sceneFiles.length, totalDurationFrames: plan.expected.frameCount,
      fps: fpsValue, fpsRational: plan.fpsArgument, videoCodec: plan.expected.videoCodec,
      audio: plan.expected.hasAudio ? 'aac' : 'none', audioInputs: plan.audioInputs,
      listPath: plan.listPath, segments, createdAt: new Date().toISOString()
    };
    if (!receipt.verified) throw Object.assign(new Error('Assembled master failed independent FFprobe verification: ' + Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name).join(', ')), { receipt });
    return receipt;
  } finally { if (timer) clearTimeout(timer); }
}

// Phase 2 (P2.3) deterministic solid-color slate segment: fills explicit
// timeline gaps and serves as a background base for standalone alpha-sequence
// scenes (e.g. transparent Three.js scenes). Exact integer frame count and
// rational fps matching the assembly segment contract.
export function buildSolidBasePlan({ output, width, height, fps, durationFrames, color = '#000000', videoCodec = 'libx264', crf = 18 } = {}) {
  const target = assertSafePath(output, 'output');
  const w = Number(width), h = Number(height);
  const numerator = Number(fps?.numerator), denominator = Number(fps?.denominator);
  if (!Number.isInteger(w) || w <= 0 || !Number.isInteger(h) || h <= 0) throw new Error('Solid base dimensions must be positive integers.');
  if (!Number.isInteger(numerator) || numerator <= 0 || !Number.isInteger(denominator) || denominator <= 0) throw new Error('Solid base requires a positive integer rational fps.');
  if (!Number.isInteger(durationFrames) || durationFrames <= 0) throw new Error('Solid base durationFrames must be a positive integer.');
  if (!SAFE_VIDEO_CODECS.has(videoCodec)) throw new Error('Video codec is not in the delivery allowlist.');
  if (!Number.isFinite(crf) || crf < 0 || crf > 51) throw new Error('Invalid crf.');
  const hex = String(color || '#000000').trim();
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('Solid base color must be a #RRGGBB hex value.');
  const fpsArgument = denominator === 1 ? String(numerator) : numerator + '/' + denominator;
  const durationSeconds = durationFrames * denominator / numerator;
  const args = [
    '-hide_banner', '-y',
    '-f', 'lavfi', '-i', `color=c=0x${hex.slice(1)}:s=${w}x${h}:r=${fpsArgument}`,
    '-frames:v', String(durationFrames),
    '-c:v', videoCodec,
    ...(videoCodec === 'prores_ks' ? ['-profile:v', '3', '-pix_fmt', 'yuv422p10le'] : videoCodec === 'libvpx-vp9' ? ['-crf', String(Math.round(crf)), '-b:v', '0', '-pix_fmt', 'yuv420p'] : ['-crf', String(Math.round(crf)), '-pix_fmt', 'yuv420p']),
    '-r', fpsArgument, '-an',
    ...(!target.toLowerCase().endsWith('.webm') ? ['-movflags', '+faststart'] : []),
    target
  ];
  return { executable: 'ffmpeg', args, output: target, expected: { width: w, height: h, fps: numerator / denominator, fpsArgument, durationFrames, durationSeconds, color: hex, videoCodec } };
}

export async function renderSolidBase(options = {}) {
  const plan = buildSolidBasePlan(options);
  await mkdir(path.dirname(plan.output), { recursive: true });
  await runMediaCommand(plan.executable, plan.args, { signal: options.signal, onProgress: options.onLine });
  const outputStat = await stat(plan.output);
  if (!outputStat.isFile() || outputStat.size === 0) throw new Error('FFmpeg did not produce a non-empty solid base segment at ' + plan.output);
  const media = await probeMedia(plan.output, { signal: options.signal });
  const frameCount = await countVideoFrames(plan.output, { signal: options.signal });
  const checks = {
    widthMatches: media.width === plan.expected.width,
    heightMatches: media.height === plan.expected.height,
    frameRateMatch: Math.abs(rationalFrameRateValue(media.frameRate) - plan.expected.fps) < 0.001,
    frameCountMatches: frameCount === plan.expected.durationFrames,
    nonEmpty: outputStat.size > 0
  };
  const receipt = { output: plan.output, bytes: outputStat.size, verified: Object.values(checks).every(Boolean), checks, media, frameCount, expected: plan.expected, createdAt: new Date().toISOString() };
  if (!receipt.verified) throw Object.assign(new Error('Solid base segment failed FFprobe verification.'), { receipt });
  return receipt;
}

// Phase 2 (P2.3) single-scene multi-engine compositing: overlays one or more
// RGBA PNG sequences (Blender/Three.js alpha outputs) or video clips onto a
// verified opaque base video segment in declared layer order.
export function buildLayerCompositePlan({ baseVideo, overlays, output, width, height, fps, durationFrames, videoCodec = 'libx264', crf = 18 } = {}) {
  const base = assertSafePath(baseVideo, 'baseVideo');
  const target = assertSafePath(output, 'output');
  if (!Array.isArray(overlays) || !overlays.length) throw new Error('Layer compositing requires at least one overlay.');
  const w = Number(width), h = Number(height);
  const numerator = Number(fps?.numerator), denominator = Number(fps?.denominator);
  if (!Number.isInteger(w) || w <= 0 || !Number.isInteger(h) || h <= 0) throw new Error('Composite dimensions must be positive integers.');
  if (!Number.isInteger(numerator) || numerator <= 0 || !Number.isInteger(denominator) || denominator <= 0) throw new Error('Composite requires a positive integer rational fps.');
  if (!Number.isInteger(durationFrames) || durationFrames <= 0) throw new Error('Composite durationFrames must be a positive integer.');
  if (!SAFE_VIDEO_CODECS.has(videoCodec)) throw new Error('Video codec is not in the delivery allowlist.');
  if (!Number.isFinite(crf) || crf < 0 || crf > 51) throw new Error('Invalid crf.');
  const fpsArgument = denominator === 1 ? String(numerator) : numerator + '/' + denominator;
  const fpsValue = numerator / denominator;
  const args = ['-hide_banner', '-y', '-i', base];
  const normalizedOverlays = overlays.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error('overlays[' + index + '] must be an object.');
    const opacity = Number(entry.opacity ?? 1);
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error('overlays[' + index + '].opacity must be between 0 and 1.');
    const offsetFrames = Number(entry.offsetFrames ?? 0);
    if (!Number.isInteger(offsetFrames) || offsetFrames < 0 || offsetFrames >= durationFrames) throw new Error('overlays[' + index + '].offsetFrames must be an integer inside the scene duration.');
    if (entry.framesDirectory !== undefined) {
      const dir = assertSafePath(entry.framesDirectory, 'overlays[' + index + '].framesDirectory');
      const patternName = String(entry.framePattern || 'frame_%04d.png');
      if (!/^[a-zA-Z0-9_%-]+\.png$/i.test(patternName)) throw new Error('overlays[' + index + '].framePattern must be a safe PNG printf pattern.');
      const startNumber = Number(entry.startNumber ?? 0);
      if (!Number.isInteger(startNumber) || startNumber < 0) throw new Error('overlays[' + index + '].startNumber must be a non-negative integer.');
      args.push('-framerate', fpsArgument, '-start_number', String(startNumber), '-i', path.join(dir, patternName));
      return { kind: 'png-sequence', framesDirectory: dir, framePattern: patternName, startNumber, offsetFrames, opacity };
    }
    const videoPath = assertSafePath(entry.path, 'overlays[' + index + '].path');
    args.push('-i', videoPath);
    return { kind: 'video', path: videoPath, offsetFrames, opacity };
  });

  const filters = ['[0:v]scale=' + w + ':' + h + ',fps=' + fpsArgument + ',format=rgba[cbase]'];
  let current = 'cbase';
  normalizedOverlays.forEach((overlay, index) => {
    const inputIdx = index + 1;
    const pre = 'cov' + index;
    const chain = ['scale=' + w + ':' + h + ':force_original_aspect_ratio=decrease', 'format=rgba'];
    if (overlay.opacity < 1) chain.push('colorchannelmixer=aa=' + overlay.opacity.toFixed(3));
    if (overlay.offsetFrames > 0) chain.push('setpts=PTS-STARTPTS+' + (overlay.offsetFrames / fpsValue).toFixed(6) + '/TB');
    filters.push('[' + inputIdx + ':v]' + chain.join(',') + '[' + pre + ']');
    const out = index === normalizedOverlays.length - 1 ? 'vout' : 'cmix' + index;
    const enable = overlay.offsetFrames > 0 ? ':enable=\'gte(t,' + (overlay.offsetFrames / fpsValue).toFixed(6) + ')\'' : '';
    filters.push('[' + current + '][' + pre + ']overlay=(W-w)/2:(H-h)/2:eof_action=pass:format=auto' + enable + '[' + out + ']');
    current = out;
  });
  args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-frames:v', String(durationFrames), '-c:v', videoCodec);
  if (videoCodec === 'prores_ks') args.push('-profile:v', '3', '-pix_fmt', 'yuv422p10le');
  else if (videoCodec === 'libvpx-vp9') args.push('-crf', String(Math.round(crf)), '-b:v', '0', '-pix_fmt', 'yuv420p');
  else args.push('-crf', String(Math.round(crf)), '-pix_fmt', 'yuv420p');
  args.push('-r', fpsArgument, '-an');
  if (!target.toLowerCase().endsWith('.webm')) args.push('-movflags', '+faststart');
  args.push(target);
  return { executable: 'ffmpeg', args, baseVideo: base, overlays: normalizedOverlays, output: target, expected: { width: w, height: h, fps: fpsValue, fpsArgument, durationFrames, videoCodec } };
}

export async function compositeEngineLayers(options = {}) {
  const plan = buildLayerCompositePlan(options);
  await access(plan.baseVideo);
  for (const overlay of plan.overlays) {
    await access(overlay.kind === 'png-sequence' ? overlay.framesDirectory : overlay.path);
  }
  await mkdir(path.dirname(plan.output), { recursive: true });
  await runMediaCommand(plan.executable, plan.args, { signal: options.signal, onProgress: options.onLine });
  const outputStat = await stat(plan.output);
  if (!outputStat.isFile() || outputStat.size === 0) throw new Error('FFmpeg did not produce a non-empty composited segment at ' + plan.output);
  const media = await probeMedia(plan.output, { signal: options.signal });
  const frameCount = await countVideoFrames(plan.output, { signal: options.signal });
  const checks = {
    widthMatches: media.width === plan.expected.width,
    heightMatches: media.height === plan.expected.height,
    frameRateMatch: Math.abs(rationalFrameRateValue(media.frameRate) - plan.expected.fps) < 0.001,
    frameCountMatches: frameCount === plan.expected.durationFrames,
    nonEmpty: outputStat.size > 0
  };
  const receipt = { output: plan.output, bytes: outputStat.size, verified: Object.values(checks).every(Boolean), checks, media, frameCount, expected: plan.expected, overlayCount: plan.overlays.length, createdAt: new Date().toISOString() };
  if (!receipt.verified) throw Object.assign(new Error('Composited segment failed FFprobe verification: ' + Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name).join(', ')), { receipt });
  return receipt;
}

// M1.3 audio stems and alternate mixdown exports: isolates individual track
// families (narration, music, sfx, ambience) plus music-and-sfx (M&E /
// instrumental) and full mix into verified standalone audio files.
const ALLOWED_STEM_KINDS = new Set(['narration', 'music', 'sfx', 'ambience', 'music-and-sfx', 'mix']);
const STEM_EXT_BY_CODEC = { pcm_s16le: 'wav', aac: 'm4a', libmp3lame: 'mp3', libopus: 'ogg' };

function selectStemInputs(audioInputs, kind) {
  if (!ALLOWED_STEM_KINDS.has(kind)) throw new Error('Unsupported audio stem kind: ' + kind);
  return audioInputs.filter(entry => {
    const label = ['narration', 'music', 'sfx', 'ambience'].includes(entry?.kind) ? entry.kind : 'audio';
    if (kind === 'mix') return true;
    if (kind === 'music-and-sfx') return label !== 'narration';
    return label === kind;
  });
}

export function buildAudioStemPlan({ audioInputs, output, kind = 'mix', durationSeconds, audioCodec = 'pcm_s16le', audioSampleRate = 48000, audioBitrate } = {}) {
  if (!Array.isArray(audioInputs) || !audioInputs.length) throw new Error('Audio stem export requires a non-empty audioInputs array.');
  if (!ALLOWED_STEM_KINDS.has(kind)) throw new Error('Unsupported audio stem kind: ' + kind);
  if (!SAFE_AUDIO_CODECS.has(audioCodec)) throw new Error('Audio codec is not in the delivery allowlist.');
  if (durationSeconds === undefined || !Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Error('durationSeconds must be a positive finite number.');
  const safeSampleRate = validateAudioSampleRate(audioSampleRate) || 48000;
  const safeAudioBitrate = validateBitrate(audioBitrate, 'audioBitrate');
  const selected = selectStemInputs(audioInputs, kind);
  if (!selected.length) throw new Error('No audio inputs match stem kind "' + kind + '".');
  const target = assertSafePath(output, 'output');
  const normalized = selected.map((source, index) => {
    const file = assertSafePath(source.path, 'stem input ' + index);
    const offset = Number(source.offsetSeconds || 0), volume = Number(source.volume ?? 1);
    const duration = source.durationSeconds === undefined ? null : Number(source.durationSeconds);
    const fadeIn = Number(source.fadeInSeconds || 0), fadeOut = Number(source.fadeOutSeconds || 0);
    if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(volume) || volume < 0 || volume > 4 || duration !== null && (!Number.isFinite(duration) || duration <= 0) || !Number.isFinite(fadeIn) || fadeIn < 0 || !Number.isFinite(fadeOut) || fadeOut < 0 || fadeOut && duration === null || duration !== null && fadeIn + fadeOut > duration) {
      throw new Error('Invalid audio offset, gain, cue duration or fade range.');
    }
    return { path: file, offset, volume, duration, fadeIn, fadeOut, duckAgainstNarration: source.duckAgainstNarration === true, label: ['narration', 'music', 'sfx', 'ambience'].includes(source.kind) ? source.kind : 'audio' };
  });
  const args = ['-hide_banner', '-y'];
  for (const source of normalized) args.push('-i', source.path);
  const filters = [];
  normalized.forEach((a, i) => {
    const chain = ['volume=' + a.volume];
    if (a.duration !== null) chain.push('atrim=duration=' + a.duration.toFixed(6), 'asetpts=PTS-STARTPTS');
    if (a.fadeIn) chain.push('afade=t=in:st=0:d=' + a.fadeIn.toFixed(6));
    if (a.fadeOut) chain.push('afade=t=out:st=' + (a.duration - a.fadeOut).toFixed(6) + ':d=' + a.fadeOut.toFixed(6));
    const delay = Math.round(a.offset * 1000);
    chain.push('adelay=' + delay + '|' + delay);
    filters.push('[' + i + ':a]' + chain.join(',') + '[s' + i + ']');
  });
  // Preserve narration sidechain ducking only on the full mix; isolated stems
  // and M&E mixdowns intentionally omit narration.
  const applyDucking = kind === 'mix';
  const narration = applyDucking ? normalized.findIndex(a => a.label === 'narration') : -1;
  const duckedIndices = applyDucking && narration >= 0 ? normalized.map((a, i) => a.duckAgainstNarration && i !== narration ? i : -1).filter(i => i >= 0) : [];
  const sidechainLabels = new Map();
  if (duckedIndices.length) {
    const labels = duckedIndices.map((_, index) => 'snarrduck' + index);
    labels.push('snarrmix');
    filters.push('[s' + narration + ']asplit=' + labels.length + labels.map(label => '[' + label + ']').join(''));
    duckedIndices.forEach((index, duckIndex) => sidechainLabels.set(index, labels[duckIndex]));
  }
  const mixInputs = normalized.map((a, i) => {
    if (!sidechainLabels.has(i)) return '[' + (i === narration && duckedIndices.length ? 'snarrmix' : 's' + i) + ']';
    const out = 'sduck' + i;
    filters.push('[s' + i + '][' + sidechainLabels.get(i) + ']sidechaincompress=threshold=0.035:ratio=8:attack=15:release=250:makeup=1[' + out + ']');
    return '[' + out + ']';
  });
  filters.push(mixInputs.join('') + 'amix=inputs=' + mixInputs.length + ':duration=longest:normalize=0,apad=whole_dur=' + durationSeconds.toFixed(6) + '[aout]');
  args.push('-filter_complex', filters.join(';'), '-map', '[aout]', '-vn', '-c:a', audioCodec, '-ar', String(safeSampleRate));
  if (safeAudioBitrate && audioCodec !== 'pcm_s16le') args.push('-b:a', safeAudioBitrate);
  else if (audioCodec === 'aac') args.push('-b:a', '192k');
  args.push('-t', Number(durationSeconds).toFixed(6), target);
  return { executable: 'ffmpeg', args, kind, inputs: normalized.map(item => item.path), inputCount: normalized.length, output: target, expected: { durationSeconds, audioCodec, audioSampleRate: safeSampleRate, audioBitrate: safeAudioBitrate || null } };
}

export async function exportAudioStems({ audioInputs = [], outputDir, durationSeconds, stemKinds, audioCodec = 'pcm_s16le', audioSampleRate = 48000, audioBitrate, signal } = {}) {
  if (!Array.isArray(audioInputs) || !audioInputs.length) return { stems: [], verified: true };
  const dir = assertSafePath(outputDir, 'outputDir');
  await mkdir(dir, { recursive: true });
  const ext = STEM_EXT_BY_CODEC[audioCodec];
  if (!ext) throw new Error('Audio codec is not in the delivery allowlist.');
  let kinds = Array.isArray(stemKinds) && stemKinds.length ? stemKinds : null;
  if (!kinds) {
    const present = new Set(audioInputs.map(entry => ['narration', 'music', 'sfx', 'ambience'].includes(entry?.kind) ? entry.kind : 'audio'));
    kinds = ['narration', 'music', 'sfx', 'ambience'].filter(kind => present.has(kind));
    if (present.has('narration') && [...present].some(kind => kind !== 'narration')) kinds.push('music-and-sfx');
    if (audioInputs.length > 1) kinds.push('mix');
    if (!kinds.length) kinds = ['mix'];
  }
  const stems = [];
  for (const kind of kinds) {
    const plan = buildAudioStemPlan({ audioInputs, output: path.join(dir, kind + '.' + ext), kind, durationSeconds, audioCodec, audioSampleRate, audioBitrate });
    for (const input of plan.inputs) await access(input);
    await runMediaCommand(plan.executable, plan.args, { signal });
    const info = await stat(plan.output);
    if (!info.isFile() || info.size === 0) throw new Error('FFmpeg produced an empty audio stem for ' + kind + '.');
    const probe = await runMediaCommand('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', plan.output], { signal });
    const parsed = JSON.parse(probe.stdout);
    const audio = (parsed.streams || []).find(stream => stream.codec_type === 'audio');
    const actualDuration = Number(parsed.format?.duration || audio?.duration || 0);
    const actualSampleRate = Number.isFinite(Number(audio?.sample_rate)) ? Number(audio.sample_rate) : null;
    const checks = {
      hasAudio: Boolean(audio),
      sampleRateMatch: actualSampleRate === plan.expected.audioSampleRate,
      durationMatch: Math.abs(actualDuration - durationSeconds) <= 0.1,
      nonEmpty: info.size > 0
    };
    const verified = Object.values(checks).every(Boolean);
    if (!verified) throw Object.assign(new Error('Audio stem ' + kind + ' failed independent FFprobe verification.'), { checks, kind, output: plan.output });
    stems.push({ kind, output: plan.output, bytes: info.size, inputCount: plan.inputCount, codec: audio.codec_name || audioCodec, sampleRate: actualSampleRate, channels: audio.channels ?? null, durationSeconds: actualDuration, verified, checks });
  }
  return { stems, verified: stems.every(stem => stem.verified) };
}

function timestamp(seconds, decimalSeparator) {
  const millis = Math.max(0, Math.round(Number(seconds) * 1000));
  const h = Math.floor(millis / 3600000), m = Math.floor(millis % 3600000 / 60000), s = Math.floor(millis % 60000 / 1000), ms = millis % 1000;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + decimalSeparator + String(ms).padStart(3, '0');
}

export function renderCaptions(cues, frameRate, format = 'srt') {
  validateCaptionTimeline(cues, frameRate);
  const fps = frameRate.numerator / frameRate.denominator;
  const ordered = [...cues].sort((a, b) => a.startFrame - b.startFrame);
  const sep = format === 'srt' ? ',' : '.';
  const blocks = ordered.map((cue, index) => {
    const start = timestamp(cue.startFrame / fps, sep), end = timestamp(cue.endFrame / fps, sep);
    return (format === 'srt' ? String(index + 1) + '\n' + start + ' --> ' + end + '\n' + cue.text.trim() : start + ' --> ' + end + '\n' + cue.text.trim());
  });
  if (format === 'vtt') return 'WEBVTT\n\n' + blocks.join('\n\n') + (blocks.length ? '\n' : '');
  if (format !== 'srt') throw new Error('Caption format must be srt or vtt.');
  return blocks.join('\n\n') + (blocks.length ? '\n' : '');
}

export function validateCaptionTimeline(cues, frameRate, totalDurationFrames) {
  if (!Array.isArray(cues) || !Number.isInteger(frameRate?.numerator) || !Number.isInteger(frameRate?.denominator) || frameRate.numerator <= 0 || frameRate.denominator <= 0) throw new Error('Caption cues and rational frameRate are required.');
  if (totalDurationFrames !== undefined && (!Number.isInteger(totalDurationFrames) || totalDurationFrames <= 0)) throw new Error('Caption validation requires a positive integer project duration in frames.');
  const ordered = [...cues].sort((a, b) => a.startFrame - b.startFrame);
  let previousStart = -1;
  const fps = frameRate.numerator / frameRate.denominator;
  for (const [index, cue] of ordered.entries()) {
    if (!Number.isInteger(cue.startFrame) || !Number.isInteger(cue.endFrame) || cue.startFrame < 0 || cue.endFrame <= cue.startFrame || typeof cue.text !== 'string' || !cue.text.trim()) throw new Error('Caption ' + (index + 1) + ' requires non-empty text and a valid integer frame range.');
    if (cue.startFrame < previousStart) throw new Error('Caption cues must be ordered monotonically by start frame.');
    if (totalDurationFrames !== undefined && cue.endFrame > totalDurationFrames) throw new Error('Caption ' + (index + 1) + ' extends beyond the project duration.');
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(cue.text)) throw new Error('Caption ' + (index + 1) + ' contains invalid UTF-8 text or unsupported control characters.');
    for (const frame of [cue.startFrame, cue.endFrame]) {
      const milliseconds = Math.round(frame / fps * 1000);
      const roundTripFrame = Math.round(milliseconds / 1000 * fps);
      if (Math.abs(roundTripFrame - frame) > 0.5) throw new Error('Caption ' + (index + 1) + ' timing cannot be represented at millisecond caption precision.');
    }
    previousStart = cue.startFrame;
  }
  return { valid: true, cueCount: ordered.length, frameRate: { ...frameRate }, totalDurationFrames: totalDurationFrames ?? null, timingPrecision: 'milliseconds' };
}

export function buildSsimPsnrPlan({ reference, candidate } = {}) {
  const refPath = assertSafePath(reference, 'reference');
  const candPath = assertSafePath(candidate, 'candidate');
  return {
    executable: 'ffmpeg',
    args: [
      '-hide_banner', '-nostats',
      '-i', refPath,
      '-i', candPath,
      '-lavfi', '[0:v][1:v]ssim;[0:v][1:v]psnr',
      '-an', '-f', 'null', '-'
    ],
    reference: refPath,
    candidate: candPath
  };
}

export function parseSsimPsnrLogs(stderrText) {
  const text = String(stderrText || '');
  const ssimLine = (text.match(/SSIM\s+[^\r\n]+/) || [null])[0];
  const psnrLine = (text.match(/PSNR\s+[^\r\n]+/) || [null])[0];
  const ssimMatch = ssimLine ? /All:([0-9.]+)/.exec(ssimLine) : null;
  const psnrMatch = psnrLine ? /average:(inf|[0-9.]+)/i.exec(psnrLine) : null;
  const ssim = ssimMatch ? Number(ssimMatch[1]) : null;
  let psnrDb = null;
  let identical = false;
  if (psnrMatch) {
    if (psnrMatch[1].toLowerCase() === 'inf') {
      psnrDb = null;
      identical = ssim === null || ssim >= 1;
    } else {
      psnrDb = Number(psnrMatch[1]);
    }
  }
  return {
    ssim: Number.isFinite(ssim) ? ssim : null,
    psnrDb: Number.isFinite(psnrDb) ? psnrDb : null,
    identical: identical || (ssim === 1 && psnrDb === null),
    raw: { ssimLine, psnrLine }
  };
}
