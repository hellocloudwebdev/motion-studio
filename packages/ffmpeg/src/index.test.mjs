import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { buildTranscodePlan, buildProbePlan, buildFinalizationPlan, parseProbeOutput, renderCaptions, runMediaCommand, finalizeMedia, buildSceneAssemblyPlan, normalizeAssemblyAudioInputs, assembleScenes, countVideoFrames, buildSolidBasePlan, renderSolidBase, buildLayerCompositePlan, compositeEngineLayers, PLATFORM_EXPORT_PRESETS, resolvePlatformPreset, formatSubtitleForceStyle, validateSubtitleLanguage, buildColorGradeFilter, buildAudioStemPlan, exportAudioStems, resolveMediaExecutable } from './index.mjs';
const ffmpegBin = () => resolveMediaExecutable('ffmpeg').executable || 'ffmpeg';

test('transcode plan uses an argument array and explicit paths', () => {
  const plan = buildTranscodePlan({ input: 'source.mp4', output: 'final.mp4', width: 1920, height: 1080, fps: 30 });
  assert.equal(plan.executable, 'ffmpeg');
  assert.ok(Array.isArray(plan.args));
  assert.ok(plan.args.includes('-i'));
});
test('transcode plan rejects identical input and output paths', () => assert.throws(() => buildTranscodePlan({ input: 'same.mp4', output: 'same.mp4', width: 1920, height: 1080, fps: 30 }), /must differ/));
test('probe plan is safe and parseable', () => {
  assert.equal(buildProbePlan({ input: 'clip.mp4' }).executable, 'ffprobe');
  const parsed = parseProbeOutput(JSON.stringify({ format: { duration: '5' }, streams: [{ codec_type: 'video', width: 1280, height: 720, avg_frame_rate: '30/1', codec_name: 'h264' }] }));
  assert.equal(parsed.width, 1280);
  assert.equal(parsed.hasAudio, false);
});

test('finalization builds explicit safe audio mix and video mappings', () => {
  const plan = buildFinalizationPlan({ input: 'source.mp4', output: 'final.mp4', width: 1280, height: 720, fps: 30, durationSeconds: 4, audioInputs: [{ path: 'voice.wav', kind: 'narration', offsetSeconds: 0.5 }] });
  assert.equal(plan.executable, 'ffmpeg');
  assert.ok(plan.args.includes('[aout]'));
  assert.ok(plan.args.includes('[vout]'));
  assert.equal(plan.expected.hasAudio, true);
  assert.equal(plan.expected.durationSeconds, 4);
  assert.ok(plan.args.includes('4.000000'));
  const mix = buildFinalizationPlan({ input: 'picture.mp4', output: 'mixed.mp4', width: 1280, height: 720, fps: 30, durationSeconds: 4, audioInputs: [
    { path: 'voice.wav', kind: 'narration', durationSeconds: 3, fadeInSeconds: 0.1, fadeOutSeconds: 0.2 },
    { path: 'music.wav', kind: 'music', durationSeconds: 4, fadeInSeconds: 0.4, fadeOutSeconds: 0.5, duckAgainstNarration: true }
  ] });
  const filters = mix.args[mix.args.indexOf('-filter_complex') + 1];
  assert.match(filters, /afade=t=in:st=0:d=0\.400000/);
  assert.match(filters, /afade=t=out:st=3\.500000:d=0\.500000/);
  assert.match(filters, /sidechaincompress/);
  assert.match(filters, /apad=whole_dur=4\.000000/);
  assert.throws(() => buildFinalizationPlan({ input: 'a.mp4', output: 'b.mp4', width: 1280, height: 720, fps: 30, audioInputs: [{ path: 'music.wav', kind: 'music', duckAgainstNarration: true }] }), /requires at least one narration/);
  assert.throws(() => buildFinalizationPlan({ input: 'a.mp4', output: 'b.mp4', width: 1280, height: 720, fps: 30, audioRequired: true }), /requires audio/);
});

test('captions convert integer frame ranges to SRT and VTT timestamps', () => {
  const cues = [{ startFrame: 30, endFrame: 75, text: 'Hello world' }];
  assert.equal(renderCaptions(cues, { numerator: 30, denominator: 1 }, 'srt'), '1\n00:00:01,000 --> 00:00:02,500\nHello world\n');
  assert.equal(renderCaptions(cues, { numerator: 30, denominator: 1 }, 'vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHello world\n');
  assert.throws(() => renderCaptions([{ startFrame: 2, endFrame: 1, text: '' }], { numerator: 30, denominator: 1 }), /valid integer frame range/);
});

test('FFmpeg mixes, trims, fades and ducks real audio tracks into a verified MP4', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-mix-'));
  try {
    const picture = path.join(root, 'picture.mp4'), narration = path.join(root, 'narration.wav'), music = path.join(root, 'music.wav'), output = path.join(root, 'master.mp4');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x233344:s=320x180:r=30:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', picture]);
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.8', '-c:a', 'pcm_s16le', narration]);
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=110:duration=2', '-c:a', 'pcm_s16le', music]);
    const result = await finalizeMedia({ input: picture, output, width: 320, height: 180, fps: 30, durationSeconds: 2, audioRequired: true, audioInputs: [
      { path: narration, kind: 'narration', durationSeconds: 1.8, fadeInSeconds: 0.05, fadeOutSeconds: 0.1, volume: 0.8 },
      { path: music, kind: 'music', durationSeconds: 2, fadeInSeconds: 0.2, fadeOutSeconds: 0.3, volume: 0.3, duckAgainstNarration: true }
    ] });
    assert.equal(result.verified, true);
    assert.equal(result.media.hasAudio, true);
    assert.equal(result.media.width, 320);
    assert.ok(Math.abs(result.media.durationSeconds - 2) < 0.04);
  } finally { await rm(root, { recursive: true, force: true }); }
});

function makeSegment(file, { frames, size = '320x180', rate = 30, source } = {}) {
  const input = source || 'testsrc2=size=' + size + ':rate=' + rate;
  return runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', input, '-frames:v', String(frames), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
}

async function rawGrayFrame(file, atSeconds, output) {
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', file];
  if (atSeconds !== undefined) args.push('-ss', atSeconds.toFixed(4));
  args.push('-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', output);
  await runMediaCommand('ffmpeg', args);
  return readFile(output);
}

test('scene assembly plan uses the concat demuxer with an argument array and validates input', () => {
  const plan = buildSceneAssemblyPlan({ sceneFiles: [{ path: 'a.mp4', durationFrames: 30 }, { path: 'b.mp4', durationFrames: 15 }], fps: { numerator: 30, denominator: 1 }, output: 'master.mp4', width: 320, height: 180 });
  assert.equal(plan.executable, 'ffmpeg');
  assert.ok(Array.isArray(plan.args));
  assert.deepEqual(plan.args.slice(0, 6), ['-hide_banner', '-y', '-f', 'concat', '-safe', '0']);
  assert.ok(plan.args.includes('-r'));
  assert.ok(plan.args.includes('30'));
  assert.equal(plan.expected.frameCount, 45);
  assert.throws(() => buildSceneAssemblyPlan({ sceneFiles: [], fps: { numerator: 30, denominator: 1 }, output: 'm.mp4' }), /non-empty sceneFiles/);
  assert.throws(() => buildSceneAssemblyPlan({ sceneFiles: [{ path: 'a.mp4', durationFrames: 30 }], fps: { numerator: 29.97, denominator: 1 }, output: 'm.mp4' }), /positive integer rational fps/);
  assert.throws(() => buildSceneAssemblyPlan({ sceneFiles: [{ path: 'a.mp4', durationFrames: 0 }], fps: { numerator: 30, denominator: 1 }, output: 'm.mp4' }), /positive integer/);
  assert.throws(() => buildSceneAssemblyPlan({ sceneFiles: [{ path: 'a.mp4', durationFrames: 30 }], fps: { numerator: 30, denominator: 1 }, output: 'm.mp4', videoCodec: 'mpeg2video' }), /allowlist/);
  // A line break in any path would inject a concat-list directive.
  assert.throws(() => buildSceneAssemblyPlan({ sceneFiles: [{ path: "a.mp4'\nfile 'C:/evil.mp4", durationFrames: 30 }], fps: { numerator: 30, denominator: 1 }, output: 'm.mp4' }), /line-break control character/);
  assert.throws(() => buildSceneAssemblyPlan({ sceneFiles: [{ path: 'a.mp4', durationFrames: 30 }], fps: { numerator: 30, denominator: 1 }, output: 'out\r\nput.mp4' }), /line-break control character/);
});

test('assembles scene segments in exact order into a verified master', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-concat-'));
  try {
    const first = path.join(root, 'scene-01.mp4'), second = path.join(root, 'scene-02.mp4'), master = path.join(root, 'master.mp4');
    await makeSegment(first, { frames: 30 });
    await makeSegment(second, { frames: 15 });
    const receipt = await assembleScenes({ sceneFiles: [{ path: first, durationFrames: 30 }, { path: second, durationFrames: 15 }], fps: { numerator: 30, denominator: 1 }, output: master, width: 320, height: 180 });
    assert.equal(receipt.verified, true);
    assert.equal(receipt.frameCount, 45);
    assert.equal(receipt.expectedFrameCount, 45);
    assert.equal(receipt.media.width, 320);
    assert.equal(receipt.media.height, 180);
    assert.equal(await countVideoFrames(master), 45);
    assert.ok(receipt.bytes > 0);
    assert.equal(receipt.totalDurationFrames, 45);
    // Exact cross-segment frame ordering is proven by the color-sequence test below.
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('assembly frame order follows the sceneFiles list, not an alphabetical guess', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-order-'));
  try {
    const red = path.join(root, 'z-last-file.mp4'), blue = path.join(root, 'a-first-file.mp4');
    await makeSegment(red, { frames: 15, source: 'color=c=red:s=320x180:r=30' });
    await makeSegment(blue, { frames: 15, source: 'color=c=blue:s=320x180:r=30' });
    const masterRedFirst = path.join(root, 'red-first.mp4');
    await assembleScenes({ sceneFiles: [{ path: red, durationFrames: 15 }, { path: blue, durationFrames: 15 }], fps: { numerator: 30, denominator: 1 }, output: masterRedFirst });
    const redFirst = await rawGrayFrame(masterRedFirst, 0, path.join(root, 'rf.raw'));
    const blueFirst = await rawGrayFrame(masterRedFirst, 0.5, path.join(root, 'bf.raw'));
    assert.notDeepEqual(redFirst, blueFirst);
    const redSegmentFrame = await rawGrayFrame(red, 0, path.join(root, 'r.raw'));
    assert.deepEqual(redFirst, redSegmentFrame);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('assembly fails closed on missing segments, dimension, frame-rate and duration mismatches', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-concat-guard-'));
  try {
    const good = path.join(root, 'good.mp4'), wide = path.join(root, 'wide.mp4'), slow = path.join(root, 'slow.mp4'), missing = path.join(root, 'gone.mp4');
    await makeSegment(good, { frames: 30 });
    await makeSegment(wide, { frames: 30, size: '320x240' });
    await makeSegment(slow, { frames: 30, rate: 24, size: '320x180' });
    await assert.rejects(() => assembleScenes({ sceneFiles: [{ path: missing, durationFrames: 30 }], fps: { numerator: 30, denominator: 1 }, output: path.join(root, 'm.mp4') }), /missing/);
    await assert.rejects(() => assembleScenes({ sceneFiles: [{ path: good, durationFrames: 30 }, { path: wide, durationFrames: 30 }], fps: { numerator: 30, denominator: 1 }, output: path.join(root, 'm.mp4') }), /SCENE_DIMENSION_MISMATCH/);
    await assert.rejects(() => assembleScenes({ sceneFiles: [{ path: good, durationFrames: 30 }, { path: slow, durationFrames: 30 }], fps: { numerator: 30, denominator: 1 }, output: path.join(root, 'm.mp4') }), /SCENE_FRAME_RATE_MISMATCH/);
    await assert.rejects(() => assembleScenes({ sceneFiles: [{ path: good, durationFrames: 60 }], fps: { numerator: 30, denominator: 1 }, output: path.join(root, 'm.mp4') }), /SCENE_DURATION_MISMATCH/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('assembly plan mixes audio cues through filter_complex and keeps video-only args untouched', () => {
  const base = { sceneFiles: [{ path: 'a.mp4', durationFrames: 30 }, { path: 'b.mp4', durationFrames: 15 }], fps: { numerator: 30, denominator: 1 }, output: 'master.mp4', width: 320, height: 180 };
  const silent = buildSceneAssemblyPlan(base);
  assert.equal(silent.args.includes('-an'), true);
  assert.equal(silent.args.includes('-filter_complex'), false);
  assert.equal(silent.args.includes('-c:a'), false);
  assert.equal(silent.expected.hasAudio, false);
  assert.deepEqual(silent.audioInputs, []);

  const plan = buildSceneAssemblyPlan({ ...base, audioInputs: [
    { path: 'narration.wav', offsetSeconds: 0.2, durationSeconds: 1.2, volume: 0.9, fadeInSeconds: 0.05, fadeOutSeconds: 0.1 },
    { path: 'bed.wav', offsetSeconds: 0.25, durationSeconds: 1, volume: 0.2, duckAgainst: 'narration.wav' }
  ] });
  assert.equal(plan.expected.hasAudio, true);
  assert.equal(plan.args.includes('-an'), false);
  assert.equal(plan.args.filter(arg => arg === '-i').length, 3);
  const graph = plan.args[plan.args.indexOf('-filter_complex') + 1];
  assert.match(graph, /\[1:a\]volume=0\.9,atrim=duration=1\.200000,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0\.050000,afade=t=out:st=1\.100000:d=0\.100000,adelay=200\|200\[a0\]/);
  assert.match(graph, /\[2:a\]volume=0\.2,.*adelay=250\|250\[a1\]/);
  assert.match(graph, /sidechaincompress=threshold=0\.035:ratio=8:attack=15:release=250:makeup=1/);
  assert.match(graph, /amix=inputs=2:duration=longest:normalize=0,apad=whole_dur=1\.500000\[aout\]/);
  assert.deepEqual(plan.args.slice(plan.args.indexOf('-c:a'), plan.args.indexOf('-c:a') + 6), ['-c:a', 'aac', '-b:a', '192k', '-t', '1.500000']);
  // Fail-closed validation mirrors finalizeMedia plus duckAgainst wiring.
  assert.throws(() => buildSceneAssemblyPlan({ ...base, audioInputs: 'narration.wav' }), /audioInputs must be an array/);
  assert.throws(() => buildSceneAssemblyPlan({ ...base, audioInputs: [{ path: 'sfx.wav', duckAgainst: 'missing.wav' }] }), /duckAgainst must reference another audio input/);
  assert.throws(() => buildSceneAssemblyPlan({ ...base, audioInputs: [{ path: 'sfx.wav', duckAgainst: 'sfx.wav' }] }), /cannot duck against itself/);
  assert.throws(() => buildSceneAssemblyPlan({ ...base, audioInputs: [{ path: 'sfx.wav', fadeOutSeconds: 0.2 }] }), /fade range/);
  assert.throws(() => buildSceneAssemblyPlan({ ...base, audioInputs: [{ path: 'sfx.wav', volume: 9 }] }), /gain/);
  assert.throws(() => buildSceneAssemblyPlan({ ...base, audioInputs: [{ path: 'sfx.wav', offsetSeconds: -1 }] }), /fade range/);
  // Idempotent normalization: pre-normalized cues survive a second pass with
  // offsets, durations and fades intact (render-manager pre-validates then
  // passes the result on to assembleScenes).
  const once = buildSceneAssemblyPlan({ ...base, audioInputs: [{ path: 'narration.wav', offsetSeconds: 0.2, durationSeconds: 1.2, volume: 0.9, fadeInSeconds: 0.05, fadeOutSeconds: 0.1, duckAgainst: 'bed.wav' }, { path: 'bed.wav', offsetSeconds: 0.25 }] }).audioInputs;
  assert.equal(once[0].offsetSeconds, 0.2);
  assert.equal(once[0].durationSeconds, 1.2);
  assert.equal(once[0].fadeOutSeconds, 0.1);
  assert.deepEqual(normalizeAssemblyAudioInputs(once), once);
});

async function meanVolume(file, start, duration) {
  const result = await runMediaCommand('ffmpeg', ['-hide_banner', '-ss', start, '-t', duration, '-i', file, '-af', 'volumedetect', '-f', 'null', '-']);
  const match = result.stderr.match(/mean_volume:\s*(-?[0-9.]+) dB/);
  if (!match) throw new Error('volumedetect produced no mean_volume for ' + file);
  return Number(match[1]);
}

test('assembles segments with narration, ducked bed and fades into a verified aac master', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-concat-audio-'));
  try {
    const first = path.join(root, 'scene-01.mp4'), second = path.join(root, 'scene-02.mp4');
    const narration = path.join(root, 'narration.wav'), bed = path.join(root, 'bed.wav'), master = path.join(root, 'master.mp4');
    await makeSegment(first, { frames: 30 });
    await makeSegment(second, { frames: 15 });
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2', '-c:a', 'pcm_s16le', narration]);
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=110:duration=1', '-c:a', 'pcm_s16le', bed]);
    const receipt = await assembleScenes({
      sceneFiles: [{ path: first, durationFrames: 30 }, { path: second, durationFrames: 15 }],
      fps: { numerator: 30, denominator: 1 }, output: master, width: 320, height: 180,
      audioInputs: [
        { path: narration, offsetSeconds: 0.2, durationSeconds: 1.2, volume: 0.9, fadeInSeconds: 0.05, fadeOutSeconds: 0.1 },
        { path: bed, offsetSeconds: 0.25, durationSeconds: 1, volume: 0.2, duckAgainst: narration }
      ]
    });
    assert.equal(receipt.verified, true);
    assert.equal(receipt.audio, 'aac');
    assert.equal(receipt.audioInputs.length, 2);
    assert.equal(receipt.media.hasAudio, true);
    assert.equal(receipt.media.audioCodec, 'aac');
    assert.equal(receipt.frameCount, 45);
    assert.ok(Math.abs(receipt.media.durationSeconds - 1.5) < 0.06, 'master duration ' + receipt.media.durationSeconds + ' should match the 45-frame timeline');
    // Non-silent exactly in the expected window: audible after the 0.2s
    // narration offset, digital silence before any cue starts.
    const loud = await meanVolume(master, '0.30', '0.60');
    const silentLeadIn = await meanVolume(master, '0', '0.15');
    assert.ok(loud > -30, 'expected an audible mix in the narration window, got ' + loud + ' dB');
    assert.ok(silentLeadIn < -60, 'expected silence before the first cue offset, got ' + silentLeadIn + ' dB');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('assembly fails closed when an audio input file is missing', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-concat-audio-guard-'));
  try {
    const good = path.join(root, 'good.mp4'), gone = path.join(root, 'gone.wav');
    await makeSegment(good, { frames: 30 });
    await assert.rejects(
      () => assembleScenes({ sceneFiles: [{ path: good, durationFrames: 30 }], fps: { numerator: 30, denominator: 1 }, output: path.join(root, 'm.mp4'), audioInputs: [{ path: gone, offsetSeconds: 0 }] }),
      /Audio input file is missing/
    );
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('empty audioInputs keeps the video-only assembly contract', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-concat-silent-'));
  try {
    const first = path.join(root, 'scene-01.mp4'), master = path.join(root, 'master.mp4');
    await makeSegment(first, { frames: 30 });
    const receipt = await assembleScenes({ sceneFiles: [{ path: first, durationFrames: 30 }], fps: { numerator: 30, denominator: 1 }, output: master, width: 320, height: 180, audioInputs: [] });
    assert.equal(receipt.verified, true);
    assert.equal(receipt.audio, 'none');
    assert.deepEqual(receipt.audioInputs, []);
    assert.equal(receipt.media.hasAudio, false);
    assert.equal(receipt.frameCount, 30);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('overlay plans validate boxes, positions, opacity and timing windows before any process', () => {
  const base = { input: 'source.mp4', output: 'final.mp4', width: 320, height: 180, fps: 30, durationSeconds: 2 };
  const logoPlan = buildFinalizationPlan({ ...base, overlays: [{ path: 'logo.png', position: 'top-right', width: 64, height: 32, opacity: 0.5, kind: 'logo' }] });
  assert.equal(logoPlan.inputs.length, 2);
  assert.equal(logoPlan.overlays[0].kind, 'logo');
  assert.equal(logoPlan.overlays[0].box.width, 64);
  const filters = logoPlan.args[logoPlan.args.indexOf('-filter_complex') + 1];
  assert.match(filters, /\[1:v\]scale=64:32:force_original_aspect_ratio=decrease,format=rgba,colorchannelmixer=aa=0\.500\[ov0pre\]/);
  assert.match(filters, /overlay=x=248:y=8:eof_action=repeat\[vout\]/);
  const timed = buildFinalizationPlan({ ...base, overlays: [{ path: 'endcard.png', box: { x: 0, y: 0, width: 320, height: 180 }, startSeconds: 1, endSeconds: 2 }] });
  const timedFilters = timed.args[timed.args.indexOf('-filter_complex') + 1];
  assert.match(timedFilters, /enable='between\(t,1\.000,2\.000\)'/);
  assert.throws(() => buildFinalizationPlan({ ...base, overlays: [{ path: 'logo.png', box: { x: 300, y: 0, width: 64, height: 64 } }] }), /must fit inside/);
  assert.throws(() => buildFinalizationPlan({ ...base, overlays: [{ path: 'logo.png', position: 'middle' }] }), /position must be one of/);
  assert.throws(() => buildFinalizationPlan({ ...base, overlays: [{ path: 'logo.png', opacity: 2 }] }), /opacity must be between 0 and 1/);
  assert.throws(() => buildFinalizationPlan({ ...base, overlays: [{ path: 'logo.png', startSeconds: 2, endSeconds: 1 }] }), /endSeconds must be greater/);
});

// Raw pixel reads bypass runMediaCommand's utf8 stdout decoding — binary
// rawvideo must be collected as Buffers. The crop is 2x2 because a 1x1 crop
// of a yuv420p frame collapses the subsampled chroma plane to zero size.
function rawPixel(file, x, y, atSeconds = 1) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin(), ['-v', 'error', '-ss', String(atSeconds), '-i', file, '-vf', 'crop=2:2:' + x + ':' + y, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('FFmpeg could not crop ' + file)));
  });
}

test('a burned logo overlay lands in the requested corner of a verified master', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ffmpeg-overlay-'));
  try {
    const source = path.join(root, 'source.mp4');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source]);
    const logo = path.join(root, 'logo.png');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:size=64x32:d=1', '-frames:v', '1', '-update', '1', logo]);
    const plain = await finalizeMedia({ input: source, output: path.join(root, 'plain.mp4'), width: 320, height: 180, fps: 30, durationSeconds: 2 });
    const withLogo = await finalizeMedia({ input: source, output: path.join(root, 'with-logo.mp4'), width: 320, height: 180, fps: 30, durationSeconds: 2, overlays: [{ path: logo, position: 'top-right', width: 64, height: 32, kind: 'logo' }] });
    assert.equal(withLogo.verified, true);
    assert.equal(withLogo.overlays.length, 1);
    // The overlay box centre (x=280, y=24) must now be the red logo; the
    // testsrc2 pattern underneath at the same coordinate is not solid red.
    const overlaidPixel = await rawPixel(withLogo.output, 280, 24);
    assert.equal(overlaidPixel.length, 12);
    assert.ok(overlaidPixel[0] > 200 && overlaidPixel[1] < 60 && overlaidPixel[2] < 60, 'the overlay box centre is the red logo: ' + [...overlaidPixel.subarray(0, 3)].join(','));
    const plainPixel = await rawPixel(plain.output, 280, 24);
    assert.ok(!(plainPixel[0] > 200 && plainPixel[1] < 60 && plainPixel[2] < 60), 'the plain master is not red at the same coordinate');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('solid base and layer composite preserve RGBA transparency and reject unsafe patterns', async () => {
  assert.throws(() => buildSolidBasePlan({ output: 's.mp4', width: 320, height: 180, fps: { numerator: 30, denominator: 1 }, durationFrames: 15, color: 'blue' }), /hex value/);
  assert.throws(() => buildLayerCompositePlan({ baseVideo: 'b.mp4', overlays: [{ framesDirectory: 'f', framePattern: '../evil_%04d.png' }], output: 'c.mp4', width: 320, height: 180, fps: { numerator: 30, denominator: 1 }, durationFrames: 15 }), /safe PNG printf pattern/);
  const root = await mkdtemp(path.join(os.tmpdir(), 'ffmpeg-composite-'));
  try {
    const base = await renderSolidBase({
      output: path.join(root, 'base.mp4'), width: 160, height: 120,
      fps: { numerator: 30, denominator: 1 }, durationFrames: 12, color: '#0000FF'
    });
    assert.equal(base.verified, true);
    assert.equal(base.frameCount, 12);

    const framesDir = path.join(root, 'overlay-frames');
    await mkdir(framesDir, { recursive: true });
    // Build a 12-frame RGBA sequence: transparent canvas (format=rgba MUST sit
    // inside the lavfi input graph so alpha is preserved) with an opaque red box centered.
    await runMediaCommand('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=black@0.0:size=160x120:rate=30,format=rgba,drawbox=x=50:y=30:w=60:h=60:color=red@1.0:t=fill:replace=1',
      '-frames:v', '12', '-start_number', '0', path.join(framesDir, 'frame_%04d.png')
    ]);
    const composited = await compositeEngineLayers({
      baseVideo: base.output,
      overlays: [{ framesDirectory: framesDir, framePattern: 'frame_%04d.png', startNumber: 0 }],
      output: path.join(root, 'composited.mp4'), width: 160, height: 120,
      fps: { numerator: 30, denominator: 1 }, durationFrames: 12
    });
    assert.equal(composited.verified, true);
    assert.equal(composited.frameCount, 12);
    const center = await rawPixel(composited.output, 80, 60, 0.1);
    const corner = await rawPixel(composited.output, 10, 10, 0.1);
    assert.ok(center[0] > 200 && center[2] < 60, 'center pixel shows red overlay: ' + [...center.subarray(0, 3)].join(','));
    assert.ok(corner[2] > 200 && corner[0] < 60, 'corner pixel preserves blue base through alpha: ' + [...corner.subarray(0, 3)].join(','));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M1.3 platform presets, bitrate/sampleRate flags, and enhanced FFprobe metadata parsing', () => {
  assert.ok(PLATFORM_EXPORT_PRESETS['youtube-1080p']);
  assert.ok(PLATFORM_EXPORT_PRESETS['reels-9x16']);
  assert.ok(PLATFORM_EXPORT_PRESETS['instagram-square']);
  assert.ok(PLATFORM_EXPORT_PRESETS['web-webm']);
  assert.ok(PLATFORM_EXPORT_PRESETS['prores-master']);
  const custom = resolvePlatformPreset('reels-9x16', { width: 720, height: 900, audioBitrate: '256k' });
  assert.equal(custom.width, 720);
  assert.equal(custom.height, 900);
  assert.equal(custom.videoBitrate, '10M');
  assert.equal(custom.audioBitrate, '256k');
  assert.throws(() => resolvePlatformPreset('myspace-240p'), /Unknown platform export preset/);
  assert.throws(() => resolvePlatformPreset('youtube-1080p', { videoBitrate: '10Mbps' }), /videoBitrate must match/);
  assert.throws(() => resolvePlatformPreset('youtube-1080p', { audioSampleRate: 22050 }), /audioSampleRate must be one of/);

  const plan = buildFinalizationPlan({
    input: 'source.mp4', output: 'out.mp4', width: 720, height: 900, fps: 30, durationSeconds: 2,
    videoCodec: custom.videoCodec, audioCodec: custom.audioCodec,
    maxrate: custom.maxrate, bufsize: custom.bufsize,
    audioBitrate: custom.audioBitrate, audioSampleRate: custom.audioSampleRate
  });
  assert.ok(plan.args.includes('-maxrate') && plan.args.includes('14M'));
  assert.ok(plan.args.includes('-bufsize') && plan.args.includes('20M'));
  assert.ok(plan.args.includes('-b:a') && plan.args.includes('256k'));
  assert.ok(plan.args.includes('-ar') && plan.args.includes('48000'));

  const probed = parseProbeOutput(JSON.stringify({
    format: { duration: '2.0' },
    streams: [
      { codec_type: 'video', width: 640, height: 360, avg_frame_rate: '30/1', codec_name: 'png', pix_fmt: 'rgba', color_space: 'bt709', bit_rate: '1200000' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2, bit_rate: '192000' }
    ]
  }));
  assert.equal(probed.pixFmt, 'rgba');
  assert.equal(probed.hasAlpha, true);
  assert.equal(probed.colorSpace, 'bt709');
  assert.equal(probed.audioSampleRate, 48000);
  assert.equal(probed.audioChannels, 2);
});

test('M1.3 styled subtitle force_style rejects injection and validates language tags', async t => {
  const style = formatSubtitleForceStyle({
    fontName: 'Arial', fontSize: 28, primaryColor: '#FFFFFF', outlineColor: '#000000',
    backColor: '#112233', backAlpha: 0.75, outline: 2, shadow: 1, bold: true, marginV: 40, alignment: 2
  });
  assert.match(style, /FontName=Arial/);
  assert.match(style, /PrimaryColour=&H00FFFFFF/);
  assert.match(style, /BorderStyle=3/);
  assert.match(style, /Bold=1/);
  assert.throws(() => formatSubtitleForceStyle({ fontName: "Arial',evil=1" }), /letters, digits/);
  assert.throws(() => formatSubtitleForceStyle({ primaryColor: 'white' }), /#RRGGBB/);
  assert.equal(validateSubtitleLanguage('en-US'), 'en-US');
  assert.throws(() => validateSubtitleLanguage('en;rm -rf'), /BCP-47/);

  const plan = buildFinalizationPlan({
    input: 'src.mp4', output: 'out.mp4', width: 320, height: 180, fps: 30, durationSeconds: 2,
    subtitlePath: 'captions.srt', burnSubtitles: true,
    subtitleStyle: { fontName: 'Arial', fontSize: 24, primaryColor: '#FFFF00', outline: 2 }
  });
  const filter = plan.args[plan.args.indexOf('-filter_complex') + 1];
  assert.match(filter, /force_style='FontName=Arial,FontSize=24,PrimaryColour=&H0000FFFF,Outline=2'/);

  // Runtime-verify styled subtitle burn-in through libass when compiled into FFmpeg.
  const filtersProbe = await runMediaCommand('ffmpeg', ['-hide_banner', '-filters']).catch(() => ({ stdout: '' }));
  if (!/\bsubtitles\b/.test(filtersProbe.stdout)) {
    t.skip('FFmpeg build does not include the libass subtitles filter.');
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-subburn-'));
  try {
    const src = path.join(root, 'blue.mp4');
    const srt = path.join(root, 'caps.srt');
    const plainOut = path.join(root, 'plain.mp4');
    const subOut = path.join(root, 'subbed.mp4');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x000080:s=320x180:r=30:d=1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
    await writeFile(srt, renderCaptions([{ startFrame: 0, endFrame: 45, text: 'HELLO WORLD' }], { numerator: 30, denominator: 1 }, 'srt'), 'utf8');
    await finalizeMedia({ input: src, output: plainOut, width: 320, height: 180, fps: 30, durationSeconds: 1.5 });
    const burned = await finalizeMedia({
      input: src, output: subOut, width: 320, height: 180, fps: 30, durationSeconds: 1.5,
      subtitlePath: srt, burnSubtitles: true,
      subtitleStyle: { fontName: 'Arial', fontSize: 32, primaryColor: '#FFFF00', outline: 0, shadow: 0, marginV: 12, alignment: 2 }
    });
    assert.equal(burned.verified, true);
    assert.match(burned.subtitleStyle, /PrimaryColour=&H0000FFFF/);
    const countYellowPixels = file => new Promise((resolve, reject) => {
      const child = spawn(ffmpegBin(), ['-v', 'error', '-ss', '0.5', '-i', file, '-vf', 'crop=320:80:0:100', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks = [];
      child.stdout.on('data', chunk => chunks.push(chunk));
      child.once('error', reject);
      child.once('close', code => {
        if (code !== 0) return reject(new Error('FFmpeg crop failed for ' + file));
        const buf = Buffer.concat(chunks);
        let hits = 0;
        for (let i = 0; i + 2 < buf.length; i += 3) if (buf[i] > 180 && buf[i + 1] > 180 && buf[i + 2] < 80) hits += 1;
        resolve(hits);
      });
    });
    const plainHits = await countYellowPixels(plainOut);
    const subHits = await countYellowPixels(subOut);
    assert.equal(plainHits, 0, 'plain blue frame contains no yellow pixels');
    assert.ok(subHits > 50, 'burned yellow subtitle renders >50 yellow pixels in bottom band, got ' + subHits);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M1.3 exports verified isolated audio stems and M&E alternate mixdown', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-stems-'));
  try {
    const narration = path.join(root, 'narration.wav');
    const music = path.join(root, 'music.wav');
    const sfx = path.join(root, 'sfx.wav');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2', '-c:a', 'pcm_s16le', narration]);
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=110:duration=1.5', '-c:a', 'pcm_s16le', music]);
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=0.4', '-c:a', 'pcm_s16le', sfx]);
    const audioInputs = [
      { path: narration, kind: 'narration', durationSeconds: 1.2 },
      { path: music, kind: 'music', durationSeconds: 1.5, duckAgainstNarration: true },
      { path: sfx, kind: 'sfx', offsetSeconds: 0.5, durationSeconds: 0.4 }
    ];
    assert.throws(() => buildAudioStemPlan({ audioInputs, output: path.join(root, 'bad.wav'), kind: 'ambience', durationSeconds: 1.5 }), /No audio inputs match/);
    const exported = await exportAudioStems({
      audioInputs, outputDir: path.join(root, 'stems'), durationSeconds: 1.5,
      audioCodec: 'pcm_s16le', audioSampleRate: 48000
    });
    assert.equal(exported.verified, true);
    assert.deepEqual(exported.stems.map(stem => stem.kind), ['narration', 'music', 'sfx', 'music-and-sfx', 'mix']);
    assert.ok(exported.stems.every(stem => stem.verified && stem.sampleRate === 48000 && stem.bytes > 0));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M1.3 colorGrade validates allowlist/ranges and applies real FFmpeg brightness adjustment', async () => {
  assert.equal(buildColorGradeFilter(null), null);
  assert.throws(() => buildColorGradeFilter({ brightness: 2 }), /between -1 and 1/);
  assert.throws(() => buildColorGradeFilter({ lutPath: 'evil.sh' }), /\.cube or \.3dl/);
  const filter = buildColorGradeFilter({ brightness: 0.3, contrast: 1.2, saturation: 0.8, sharpen: true, vignette: true });
  assert.match(filter, /eq=brightness=0\.300:contrast=1\.200:saturation=0\.800/);
  assert.match(filter, /unsharp=/);
  assert.match(filter, /vignette=/);
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-ffmpeg-grade-'));
  try {
    const src = path.join(root, 'dark.mp4');
    const plain = path.join(root, 'plain.mp4');
    const graded = path.join(root, 'graded.mp4');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x404040:s=160x90:r=30:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
    await finalizeMedia({ input: src, output: plain, width: 160, height: 90, fps: 30, durationSeconds: 1 });
    const receipt = await finalizeMedia({ input: src, output: graded, width: 160, height: 90, fps: 30, durationSeconds: 1, colorGrade: { brightness: 0.3 } });
    assert.equal(receipt.verified, true);
    assert.match(receipt.colorGrade, /brightness=0\.300/);
    const plainPx = await rawPixel(plain, 80, 45, 0.2);
    const gradedPx = await rawPixel(graded, 80, 45, 0.2);
    assert.ok(gradedPx[0] > plainPx[0] + 40, 'brightness grade lifted luma: plain=' + plainPx[0] + ' graded=' + gradedPx[0]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
