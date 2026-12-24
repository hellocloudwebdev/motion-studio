// Roadmap M1.0: shared engine-output metadata verification and cross-stage
// revision / source-hash lineage checks. Pure and fail-closed so every adapter,
// render manifest, and delivery gate evaluates artifacts identically.

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

function parseRational(value) {
  if (value && typeof value === 'object') {
    const n = Number(value.numerator), d = Number(value.denominator);
    return Number.isFinite(n) && Number.isFinite(d) && d > 0 ? n / d : NaN;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const parts = String(value || '').split('/');
  const n = Number(parts[0]), d = parts.length > 1 ? Number(parts[1]) : 1;
  return Number.isFinite(n) && Number.isFinite(d) && d > 0 ? n / d : NaN;
}

export function verifyEngineOutputMetadata(media, expected = {}) {
  const failures = [];
  if (!media || typeof media !== 'object') {
    return {
      passed: false,
      failures: [{ code: 'METADATA_MISSING', message: 'Engine output metadata object is required.' }],
      normalized: null
    };
  }
  const actualFps = parseRational(media.frameRate);
  const normalized = {
    width: Number.isInteger(media.width) ? media.width : null,
    height: Number.isInteger(media.height) ? media.height : null,
    frameRate: media.frameRate ?? null,
    frameRateValue: Number.isFinite(actualFps) ? actualFps : null,
    durationSeconds: Number.isFinite(media.durationSeconds) ? media.durationSeconds : null,
    colorSpace: media.colorSpace ?? null,
    colorPrimaries: media.colorPrimaries ?? null,
    colorTransfer: media.colorTransfer ?? null,
    pixFmt: media.pixFmt ?? null,
    hasAlpha: media.hasAlpha === true,
    videoCodec: media.videoCodec ?? null,
    audioCodec: media.audioCodec ?? null,
    hasAudio: media.hasAudio === true,
    audioSampleRate: Number.isInteger(media.audioSampleRate) ? media.audioSampleRate : null,
    audioChannels: Number.isInteger(media.audioChannels) ? media.audioChannels : null
  };

  if (!(normalized.width > 0 && normalized.height > 0 && normalized.videoCodec && normalized.durationSeconds > 0)) {
    failures.push({ code: 'MEDIA_VIDEO_STREAM_INVALID', message: 'Output metadata lacks valid dimensions, videoCodec, or positive duration.' });
  }
  if (expected.width !== undefined && normalized.width !== expected.width) {
    failures.push({ code: 'MEDIA_WIDTH_MISMATCH', expected: expected.width, actual: normalized.width });
  }
  if (expected.height !== undefined && normalized.height !== expected.height) {
    failures.push({ code: 'MEDIA_HEIGHT_MISMATCH', expected: expected.height, actual: normalized.height });
  }
  if (expected.fps !== undefined) {
    const expectedFps = parseRational(expected.fps);
    if (!Number.isFinite(actualFps) || !Number.isFinite(expectedFps) || Math.abs(actualFps - expectedFps) >= 0.001) {
      failures.push({ code: 'MEDIA_FRAME_RATE_MISMATCH', expected: expected.fps, actual: normalized.frameRate });
    }
  }
  if (expected.durationSeconds !== undefined) {
    const tol = Number.isFinite(expected.durationToleranceSeconds) ? expected.durationToleranceSeconds : 0.05;
    if (normalized.durationSeconds === null || Math.abs(normalized.durationSeconds - expected.durationSeconds) > tol) {
      failures.push({ code: 'MEDIA_DURATION_MISMATCH', expected: expected.durationSeconds, actual: normalized.durationSeconds, tolerance: tol });
    }
  }
  if (expected.colorSpace !== undefined && expected.colorSpace !== null) {
    if (normalized.colorSpace !== expected.colorSpace) {
      failures.push({ code: 'MEDIA_COLOR_SPACE_MISMATCH', expected: expected.colorSpace, actual: normalized.colorSpace });
    }
  }
  if (expected.alpha === true && normalized.hasAlpha !== true) {
    failures.push({ code: 'MEDIA_ALPHA_MISSING', expected: true, actual: normalized.hasAlpha, pixFmt: normalized.pixFmt });
  }
  if (expected.alpha === false && normalized.hasAlpha === true) {
    failures.push({ code: 'MEDIA_ALPHA_UNEXPECTED', expected: false, actual: normalized.hasAlpha, pixFmt: normalized.pixFmt });
  }
  if (expected.videoCodec !== undefined && expected.videoCodec !== null) {
    const normCodec = value => String(value || '').replace(/^libx265$/, 'hevc').replace(/^h265$/, 'hevc').replace(/^libx/, 'h').replace('libvpx-vp9', 'vp9').replace('prores_ks', 'prores');
    if (normalized.videoCodec !== expected.videoCodec && normCodec(normalized.videoCodec) !== normCodec(expected.videoCodec)) {
      failures.push({ code: 'MEDIA_VIDEO_CODEC_MISMATCH', expected: expected.videoCodec, actual: normalized.videoCodec });
    }
  }
  if (expected.audioRequired === true && normalized.hasAudio !== true) {
    failures.push({ code: 'MEDIA_AUDIO_MISSING', message: 'Contract requires an audio stream.' });
  }
  if (expected.audioCodec !== undefined && expected.audioCodec !== null && normalized.hasAudio) {
    const expectedAudio = String(expected.audioCodec).replace('libopus', 'opus').replace('libmp3lame', 'mp3').replace(/^pcm_.*/, 'pcm');
    const actualAudio = String(normalized.audioCodec || '').replace(/^pcm_.*/, 'pcm');
    if (normalized.audioCodec !== expected.audioCodec && actualAudio !== expectedAudio) {
      failures.push({ code: 'MEDIA_AUDIO_CODEC_MISMATCH', expected: expected.audioCodec, actual: normalized.audioCodec });
    }
  }
  if (expected.audioSampleRate !== undefined && expected.audioSampleRate !== null && normalized.hasAudio) {
    if (normalized.audioSampleRate !== expected.audioSampleRate) {
      failures.push({ code: 'MEDIA_AUDIO_SAMPLE_RATE_MISMATCH', expected: expected.audioSampleRate, actual: normalized.audioSampleRate });
    }
  }
  return { passed: failures.length === 0, failures, normalized };
}

export function verifyArtifactLineage(artifact, { expectedProjectId, expectedRevision, expectedProjectIrSha256, requireSourceHashes = false } = {}) {
  const failures = [];
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
    return { passed: false, failures: [{ code: 'ARTIFACT_MISSING', message: 'Stage artifact manifest must be a JSON object.' }] };
  }
  if (typeof artifact.projectId !== 'string' || !artifact.projectId.trim()) {
    failures.push({ code: 'LINEAGE_PROJECT_ID_MISSING', message: 'Artifact is missing projectId.' });
  } else if (expectedProjectId !== undefined && artifact.projectId !== expectedProjectId) {
    failures.push({ code: 'LINEAGE_PROJECT_ID_MISMATCH', expected: expectedProjectId, actual: artifact.projectId });
  }
  if (!Number.isInteger(artifact.projectRevision) || artifact.projectRevision < 1) {
    failures.push({ code: 'LINEAGE_REVISION_MISSING', message: 'Artifact must carry a positive integer projectRevision.' });
  } else if (expectedRevision !== undefined && artifact.projectRevision !== expectedRevision) {
    failures.push({ code: 'LINEAGE_REVISION_MISMATCH', expected: expectedRevision, actual: artifact.projectRevision });
  }
  if (typeof artifact.projectIrSha256 !== 'string' || !SHA256_PATTERN.test(artifact.projectIrSha256)) {
    failures.push({ code: 'LINEAGE_IR_HASH_INVALID', message: 'Artifact must carry a valid 64-hex projectIrSha256.' });
  } else if (expectedProjectIrSha256 !== undefined && artifact.projectIrSha256.toLowerCase() !== String(expectedProjectIrSha256).toLowerCase()) {
    failures.push({ code: 'LINEAGE_IR_HASH_MISMATCH', expected: expectedProjectIrSha256, actual: artifact.projectIrSha256 });
  }
  if (requireSourceHashes) {
    const hashes = artifact.sourceHashes;
    if (!hashes || typeof hashes !== 'object' || Array.isArray(hashes) || Object.keys(hashes).length === 0) {
      failures.push({ code: 'LINEAGE_SOURCE_HASHES_MISSING', message: 'Artifact must carry non-empty sourceHashes.' });
    } else {
      for (const [key, digest] of Object.entries(hashes)) {
        if (typeof digest !== 'string' || !SHA256_PATTERN.test(digest)) {
          failures.push({ code: 'LINEAGE_SOURCE_HASH_INVALID', key, actual: digest });
        }
      }
    }
  }
  return {
    passed: failures.length === 0,
    failures,
    lineage: {
      projectId: artifact.projectId ?? null,
      projectRevision: Number.isInteger(artifact.projectRevision) ? artifact.projectRevision : null,
      projectIrSha256: artifact.projectIrSha256 ?? null,
      sourceHashes: artifact.sourceHashes && typeof artifact.sourceHashes === 'object' ? { ...artifact.sourceHashes } : null
    }
  };
}
