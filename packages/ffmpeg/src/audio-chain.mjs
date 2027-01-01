// Broadcast voice mastering filter chains and non-destructive timeline clip helpers.
// Zero external deps; all filters execute through FFmpeg with shell: false.

export const VOICE_MASTERING_PRESETS = Object.freeze({
  raw: Object.freeze({ id: 'raw', label: 'Raw (no processing)', filters: Object.freeze([]), targetLufs: null, truePeakDbtp: null }),
  'broadcast-shorts': Object.freeze({
    id: 'broadcast-shorts',
    label: 'Broadcast Shorts / Reels (warm, crisp, -14 LUFS)',
    filters: Object.freeze([
      'highpass=f=75',
      'equalizer=f=155:t=q:w=1.2:g=2.4',
      'equalizer=f=3600:t=q:w=2.0:g=-1.8',
      'highshelf=f=9500:g=1.6',
      'acompressor=threshold=-18dB:ratio=2.8:attack=8:release=120:makeup=2.4',
      'aecho=0.82:0.86:19|31:0.055|0.035'
    ]),
    targetLufs: -14,
    truePeakDbtp: -1.5
  }),
  'podcast-warm': Object.freeze({
    id: 'podcast-warm',
    label: 'Podcast Warm (close-mic, -16 LUFS)',
    filters: Object.freeze([
      'highpass=f=80',
      'equalizer=f=180:t=q:w=1.1:g=2.0',
      'equalizer=f=3400:t=q:w=1.8:g=-1.2',
      'acompressor=threshold=-20dB:ratio=3.0:attack=10:release=140:makeup=2.2'
    ]),
    targetLufs: -16,
    truePeakDbtp: -1.5
  }),
  'crisp-explainer': Object.freeze({
    id: 'crisp-explainer',
    label: 'Crisp Explainer (articulate, dry, -16 LUFS)',
    filters: Object.freeze([
      'highpass=f=90',
      'equalizer=f=2400:t=q:w=1.5:g=1.4',
      'acompressor=threshold=-19dB:ratio=2.5:attack=6:release=100:makeup=1.8'
    ]),
    targetLufs: -16,
    truePeakDbtp: -1.5
  })
});

export function getVoiceMasteringFilterChain(presetId = 'broadcast-shorts') {
  const preset = VOICE_MASTERING_PRESETS[presetId] || VOICE_MASTERING_PRESETS.raw;
  return [...preset.filters];
}

// Non-destructive timeline clip split: returns two cues referencing the SAME immutable assetId.
export function splitAudioCue(cue, splitFrame) {
  if (!cue || typeof cue !== 'object') throw new Error('Audio cue object is required.');
  const start = Number(cue.startFrame ?? cue.offsetFrames ?? 0);
  const dur = Number(cue.durationFrames);
  const srcIn = Number(cue.sourceInFrames ?? 0);
  if (!Number.isInteger(start) || !Number.isInteger(dur) || dur < 2) throw new Error('Audio cue must have integer startFrame and durationFrames >= 2 to split.');
  if (!Number.isInteger(splitFrame) || splitFrame <= start || splitFrame >= start + dur) {
    throw new Error(`splitFrame (${splitFrame}) must fall strictly inside (${start}, ${start + dur}).`);
  }
  const leftDur = splitFrame - start;
  const rightDur = dur - leftDur;
  const baseId = String(cue.id || cue.assetId || 'cue');
  const left = {
    ...cue,
    id: `${baseId}-a`,
    startFrame: start,
    durationFrames: leftDur,
    sourceInFrames: srcIn,
    fadeOutFrames: Math.min(Number(cue.fadeOutFrames || 0), leftDur)
  };
  const right = {
    ...cue,
    id: `${baseId}-b`,
    startFrame: splitFrame,
    durationFrames: rightDur,
    sourceInFrames: srcIn + leftDur,
    fadeInFrames: Math.min(Number(cue.fadeInFrames || 0), rightDur)
  };
  return [left, right];
}

// Non-destructive trim adjusting startFrame, sourceInFrames, and durationFrames.
export function trimAudioCue(cue, { trimStartFrames = 0, trimEndFrames = 0 } = {}) {
  if (!cue || typeof cue !== 'object') throw new Error('Audio cue object is required.');
  const start = Number(cue.startFrame ?? cue.offsetFrames ?? 0);
  const dur = Number(cue.durationFrames);
  const srcIn = Number(cue.sourceInFrames ?? 0);
  const ts = Math.max(0, Math.round(Number(trimStartFrames) || 0));
  const te = Math.max(0, Math.round(Number(trimEndFrames) || 0));
  if (!Number.isInteger(dur) || dur - ts - te < 1) throw new Error('Trim exceeds cue duration.');
  const nextDur = dur - ts - te;
  const fadeIn = Math.min(Number(cue.fadeInFrames || 0), nextDur);
  const fadeOut = Math.min(Number(cue.fadeOutFrames || 0), nextDur - fadeIn);
  return {
    ...cue,
    startFrame: start + ts,
    sourceInFrames: srcIn + ts,
    durationFrames: nextDur,
    ...(cue.fadeInFrames !== undefined ? { fadeInFrames: fadeIn } : {}),
    ...(cue.fadeOutFrames !== undefined ? { fadeOutFrames: fadeOut } : {})
  };
}
