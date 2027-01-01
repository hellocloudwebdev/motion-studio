import { copyFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { generateSpeech, narrationSegmentsFromProject, probeAudio, resolveSpeechCommand, run } from './index.mjs';
import { FISH_AUDIO_DEFAULT_BASE_URL, FISH_AUDIO_DEFAULT_MODEL, generateFishAudioSpeech } from './fish-audio.mjs';

function buildAtempoChain(ratio) {
  const filters = [];
  let rem = ratio;
  while (rem > 1.9) { filters.push('atempo=1.9'); rem /= 1.9; }
  while (rem < 0.55) { filters.push('atempo=0.55'); rem /= 0.55; }
  if (Math.abs(rem - 1) > 0.01) filters.push('atempo=' + rem.toFixed(4));
  return filters;
}

export async function resolveFishSecretsFromStore({ env = process.env, authMode, secretStore = null } = {}) {
  const requestedAuth = String(authMode ?? env.FISH_AUDIO_AUTH_MODE ?? 'auto').trim().toLowerCase();
  if (requestedAuth === 'none' || typeof secretStore?.getSecret !== 'function') return { apiKey: undefined, authToken: undefined };
  const apiKey = requestedAuth !== 'bearer' && !env.FISH_AUDIO_API_KEY && !env.FISH_API_KEY
    ? await secretStore.getSecret('FISH_AUDIO_API_KEY')
    : undefined;
  const authToken = requestedAuth !== 'api-key' && !env.FISH_AUDIO_AUTH_TOKEN
    ? await secretStore.getSecret('FISH_AUDIO_AUTH_TOKEN')
    : undefined;
  return { apiKey: apiKey || undefined, authToken: authToken || undefined };
}

export async function generateProjectNarration(project, {
  projectRoot,
  speechProvider = 'fish-audio',
  model,
  voiceId,
  speed,
  volume,
  normalizeLoudness,
  chunkLength,
  latency,
  normalize,
  repetitionPenalty,
  emotion,
  temperature,
  topP,
  locale,
  pronunciation,
  transport,
  baseUrl,
  mcpUrl,
  mcpTool,
  authMode,
  gain = 1,
  fitToScene = true,
  timeoutMs = 120_000,
  env = process.env,
  secretStore = null,
  signal,
  fetchImpl,
  mcpClientFactory
} = {}) {
  if (speechProvider !== 'local' && speechProvider !== 'fish-audio') {
    throw new Error('speechProvider must be "fish-audio" or "local".');
  }
  const next = structuredClone(project);
  const narrationSegments = narrationSegmentsFromProject(next);
  const speechInfo = speechProvider === 'fish-audio' ? { provider: 'fish-audio', extension: '.wav' } : resolveSpeechCommand();
  const assetIds = [], captions = [], cues = [], receipts = [];
  const fr = next?.project?.frameRate;
  if (!fr || !Number.isInteger(fr.numerator) || fr.numerator <= 0 || !Number.isInteger(fr.denominator) || fr.denominator <= 0) {
    throw new Error('Project frameRate must contain positive integer numerator and denominator values before generating narration.');
  }
  const secondsPerFrame = fr.denominator / fr.numerator;
  const fishSecrets = speechProvider === 'fish-audio'
    ? await resolveFishSecretsFromStore({ env, authMode, secretStore })
    : { apiKey: undefined, authToken: undefined };
  let cursorFrame = 0;

  for (const [index, segment] of narrationSegments.entries()) {
    const scene = next.scenes?.[index];
    let sceneStart = scene?.startFrame;
    if (!Number.isInteger(sceneStart)) {
      sceneStart = 0;
      for (const previous of next.scenes?.slice(0, index) || []) {
        sceneStart = Math.max(sceneStart, (previous.startFrame ?? sceneStart) + (previous.durationFrames || 0));
      }
    }
    const leadInFrames = Number.isInteger(segment.leadInFrames) ? segment.leadInFrames : 0;
    const startFrame = Math.max(cursorFrame, Math.max(0, sceneStart - leadInFrames));
    const assetId = 'generated-narration-' + String(index + 1).padStart(3, '0');
    const audioFile = path.join(projectRoot, 'assets', 'narration', 'segment-' + String(index + 1).padStart(3, '0') + speechInfo.extension);
    // Preserve previous take under provider-specific backup before overwriting.
    const backupFile = path.join(projectRoot, 'assets', 'narration', 'segment-' + String(index + 1).padStart(3, '0') + '.prev' + speechInfo.extension);
    await copyFile(audioFile, backupFile).catch(() => {});
    const receipt = speechProvider === 'fish-audio'
      ? await generateFishAudioSpeech(segment.text, {
          outputPath: audioFile,
          projectRoot,
          signal,
          timeoutMs,
          apiKey: fishSecrets.apiKey,
          authToken: fishSecrets.authToken,
          authMode,
          transport,
          baseUrl,
          mcpUrl,
          mcpTool,
          model,
          voiceId: segment.voiceId ?? voiceId,
          speed: segment.speed ?? speed,
          volume,
          normalizeLoudness,
          chunkLength,
          latency,
          normalize,
          repetitionPenalty,
          emotion: segment.emotion ?? emotion,
          temperature,
          topP,
          locale: segment.locale ?? locale,
          pronunciation: segment.pronunciation ?? pronunciation,
          env,
          secretStore,
          ...(fetchImpl ? { fetchImpl } : {}),
          ...(mcpClientFactory ? { mcpClientFactory } : {})
        })
      : await generateSpeech(segment.text, { outputPath: audioFile, projectRoot, signal, timeoutMs });
    // Fit narration inside its containing scene window when requested so audio never bleeds across cuts.
    let finalDurationSeconds = receipt.audio.durationSeconds;
    const sceneDurationSeconds = Number.isInteger(scene?.durationFrames) && scene.durationFrames > 0
      ? scene.durationFrames * secondsPerFrame
      : null;
    let fittedRatio = 1;
    if (fitToScene && sceneDurationSeconds !== null && finalDurationSeconds > sceneDurationSeconds - 0.04) {
      const targetDur = Math.max(0.25, sceneDurationSeconds - 0.06);
      const ratio = finalDurationSeconds / targetDur;
      const chain = buildAtempoChain(ratio);
      if (chain.length > 0 && ratio <= 2.4) {
        const fittedTmp = audioFile + '.fit-' + process.pid + speechInfo.extension;
        const codec = speechInfo.extension === '.aiff' ? 'pcm_s16be' : 'pcm_s16le';
        await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', audioFile, '-af', chain.join(','), '-c:a', codec, fittedTmp], { cwd: path.dirname(audioFile), signal, timeoutMs });
        const fittedProbe = await probeAudio(fittedTmp, { signal, label: 'fitted narration segment' });
        await rename(fittedTmp, audioFile);
        finalDurationSeconds = fittedProbe.durationSeconds;
        fittedRatio = Number(ratio.toFixed(3));
      }
    }
    const durationFrames = Math.max(1, Math.ceil(finalDurationSeconds / secondsPerFrame));
    const endFrame = startFrame + durationFrames;
    if (endFrame > next.project.totalDurationFrames) {
      throw new Error('Generated narration segment ' + (index + 1) + ' extends beyond the project duration; revise the script or increase the target duration before attaching audio.');
    }
    const relativeUri = path.relative(projectRoot, audioFile).split(path.sep).join('/');
    const assetMetadata = {
      generated: true,
      provider: receipt.provider,
      ...(speechProvider === 'fish-audio' ? {
        transport: receipt.transport,
        endpoint: receipt.endpoint,
        baseUrl: receipt.baseUrl,
        mcpTool: receipt.mcpTool,
        authMode: receipt.authMode,
        model: receipt.model,
        voiceId: receipt.voiceId,
        speed: receipt.speed,
        volume: receipt.volume,
        emotion: receipt.emotion,
        locale: receipt.locale,
        pronunciationApplied: receipt.pronunciationApplied,
        providerFreeTier: receipt.baseUrl === FISH_AUDIO_DEFAULT_BASE_URL && receipt.model === FISH_AUDIO_DEFAULT_MODEL,
        terms: receipt.providerTerms.note
      } : {}),
      sampleRate: receipt.audio.sampleRate,
      channels: receipt.audio.channels,
      durationSeconds: finalDurationSeconds,
      fittedSpeedRatio: fittedRatio,
      trailingSilenceTrimmedSeconds: receipt.trailingSilenceTrimmed
    };
    next.assets = [...(next.assets || []).filter(item => item.id !== assetId), {
      id: assetId, kind: 'audio', uri: relativeUri, sha256: receipt.sha256, byteSize: receipt.byteSize,
      source: speechProvider === 'fish-audio' ? 'fish-audio' : 'generated-local-speech',
      rightsStatus: 'unknown', metadata: assetMetadata
    }];
    assetIds.push(assetId);
    receipts.push(receipt);
    cues.push({ assetId, kind: 'narration', offsetFrames: startFrame, durationFrames, volume: gain });
    captions.push({ id: 'narration-caption-' + String(index + 1).padStart(3, '0'), startFrame, endFrame, text: segment.text });
    cursorFrame = endFrame;
  }

  next.audio = next.audio || {};
  const generatedIds = new Set(assetIds);
  next.audio.tracks = [...(next.audio.tracks || []).filter(cue => !generatedIds.has(cue.assetId)), ...cues];
  next.captions = [...(next.captions || []).filter(cue => !String(cue.id || '').startsWith('narration-caption-')), ...captions];

  next.project = next.project && typeof next.project === 'object' ? next.project : {};
  next.project.revision = (Number.isInteger(next.project.revision) ? next.project.revision : 0) + 1;
  return { project: next, provider: speechInfo.provider, segments: receipts, assetIds, captionCount: captions.length, rightsReviewRequired: true };
}
