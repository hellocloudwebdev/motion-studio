// Extended Audio QA analyzer: loudness, true peak, clipping, silence gaps,
// speaking pace (WPM), truncation risk, character continuity, and pronunciation coverage.

import { parseLoudnessLog, parseMediaAnalysisLogs } from '../../render-manager/src/media-analysis.mjs';
import { checkVoiceContinuity } from './character-profiles.mjs';
import { run } from './index.mjs';

export function evaluateSpeakingPace(text, durationSeconds, { minWpm = 90, maxWpm = 225 } = {}) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  if (!words || !(durationSeconds > 0)) return { words, wpm: 0, status: 'empty' };
  const wpm = Math.round((words / durationSeconds) * 60);
  const status = wpm > maxWpm ? 'too-fast' : (wpm < minWpm ? 'too-slow' : 'ok');
  return { words, wpm, status };
}

export async function runAudioQaChecks({ audioPath, transcript = '', project = null, thresholds = {}, signal } = {}) {
  const opts = {
    loudnessMinLufs: thresholds.loudnessMinLufs ?? -24,
    loudnessMaxLufs: thresholds.loudnessMaxLufs ?? -12,
    truePeakMaxDbtp: thresholds.truePeakMaxDbtp ?? -1.0,
    silenceNoiseDb: thresholds.silenceNoiseDb ?? -50,
    silenceDurationSeconds: thresholds.silenceDurationSeconds ?? 1.8
  };
  const findings = [];
  let loudness = null;
  let silenceEvents = [];
  let durationSeconds = 0;

  if (audioPath) {
    const probe = await run('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', audioPath], { signal });
    const parsedProbe = JSON.parse(probe.stdout);
    const stream = (parsedProbe.streams || []).find(s => s.codec_type === 'audio');
    if (!stream) {
      findings.push({ code: 'AUDIO_STREAM_MISSING', severity: 'high', message: 'File has no decodable audio stream.' });
    } else {
      durationSeconds = Number(parsedProbe.format?.duration || stream.duration || 0);
      const loudRes = await run('ffmpeg', ['-hide_banner', '-i', audioPath, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], { signal });
      loudness = parseLoudnessLog(loudRes.stderr);
      const silRes = await run('ffmpeg', ['-hide_banner', '-i', audioPath, '-af', `silencedetect=noise=${opts.silenceNoiseDb}dB:d=${opts.silenceDurationSeconds}`, '-f', 'null', '-'], { signal });
      silenceEvents = parseMediaAnalysisLogs({ silence: silRes.stderr }).silence;

      if (loudness?.integratedLufs != null && loudness.integratedLufs < opts.loudnessMinLufs) {
        findings.push({ code: 'AUDIO_TOO_QUIET', severity: 'medium', value: loudness.integratedLufs, threshold: opts.loudnessMinLufs });
      }
      if (loudness?.integratedLufs != null && loudness.integratedLufs > opts.loudnessMaxLufs) {
        findings.push({ code: 'AUDIO_TOO_LOUD', severity: 'high', value: loudness.integratedLufs, threshold: opts.loudnessMaxLufs });
      }
      if (loudness?.truePeakDbtp != null && loudness.truePeakDbtp > opts.truePeakMaxDbtp) {
        findings.push({ code: 'AUDIO_CLIPPING_RISK', severity: 'high', value: loudness.truePeakDbtp, threshold: opts.truePeakMaxDbtp });
      }
      if (silenceEvents.length > 0) {
        findings.push({ code: 'AUDIO_SILENCE_SEGMENT', severity: 'medium', count: silenceEvents.length, events: silenceEvents });
      }
    }
  }

  const pace = transcript ? evaluateSpeakingPace(transcript, durationSeconds) : null;
  if (pace?.status === 'too-fast') findings.push({ code: 'AUDIO_PACE_TOO_FAST', severity: 'medium', wpm: pace.wpm });
  if (pace?.status === 'too-slow') findings.push({ code: 'AUDIO_PACE_TOO_SLOW', severity: 'low', wpm: pace.wpm });
  if (transcript && durationSeconds > 0 && pace && pace.words >= 6 && durationSeconds < 0.9) {
    findings.push({ code: 'AUDIO_TRUNCATION_SUSPECTED', severity: 'high', words: pace.words, durationSeconds });
  }

  const continuity = project ? checkVoiceContinuity(project) : { ok: true, issues: [] };
  for (const ci of continuity.issues) {
    findings.push({ ...ci, code: ci.code });
  }

  const highCount = findings.filter(f => f.severity === 'high').length;
  return {
    ok: highCount === 0,
    durationSeconds,
    loudness,
    silenceEvents,
    pace,
    continuity,
    findings
  };
}
