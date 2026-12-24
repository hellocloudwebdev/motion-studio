import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyArtifactLineage, verifyEngineOutputMetadata } from './artifact-contract.mjs';

const VALID_SHA = 'a'.repeat(64);
const OTHER_SHA = 'b'.repeat(64);

test('verifyEngineOutputMetadata validates dimensions, rational fps, duration, color, alpha, codecs and audio', () => {
  const media = {
    width: 1920, height: 1080, frameRate: '30000/1001', durationSeconds: 2.002,
    colorSpace: 'bt709', colorPrimaries: 'bt709', colorTransfer: 'bt709',
    pixFmt: 'yuva420p', hasAlpha: true, videoCodec: 'hevc',
    audioCodec: 'aac', hasAudio: true, audioSampleRate: 48000, audioChannels: 2
  };
  const pass = verifyEngineOutputMetadata(media, {
    width: 1920, height: 1080, fps: { numerator: 30000, denominator: 1001 },
    durationSeconds: 2.0, colorSpace: 'bt709', alpha: true,
    videoCodec: 'libx265', audioRequired: true, audioCodec: 'aac', audioSampleRate: 48000
  });
  assert.equal(pass.passed, true);
  assert.equal(pass.failures.length, 0);

  const fail = verifyEngineOutputMetadata(
    { ...media, pixFmt: 'yuv420p', hasAlpha: false, colorSpace: 'smpte170m', audioSampleRate: 44100 },
    { alpha: true, colorSpace: 'bt709', audioSampleRate: 48000 }
  );
  assert.equal(fail.passed, false);
  assert.deepEqual(
    fail.failures.map(item => item.code).sort(),
    ['MEDIA_ALPHA_MISSING', 'MEDIA_AUDIO_SAMPLE_RATE_MISMATCH', 'MEDIA_COLOR_SPACE_MISMATCH']
  );
});

test('verifyArtifactLineage enforces projectId, revision, IR hash and optional sourceHashes', () => {
  const artifact = {
    projectId: 'demo', projectRevision: 4, projectIrSha256: VALID_SHA,
    sourceHashes: { 'scene-1': OTHER_SHA }
  };
  const ok = verifyArtifactLineage(artifact, {
    expectedProjectId: 'demo', expectedRevision: 4, expectedProjectIrSha256: VALID_SHA, requireSourceHashes: true
  });
  assert.equal(ok.passed, true);
  assert.equal(ok.lineage.projectRevision, 4);

  const bad = verifyArtifactLineage(
    { projectId: 'wrong', projectRevision: 0, projectIrSha256: 'short', sourceHashes: {} },
    { expectedProjectId: 'demo', expectedRevision: 4, expectedProjectIrSha256: VALID_SHA, requireSourceHashes: true }
  );
  assert.equal(bad.passed, false);
  assert.deepEqual(
    bad.failures.map(item => item.code).sort(),
    ['LINEAGE_IR_HASH_INVALID', 'LINEAGE_PROJECT_ID_MISMATCH', 'LINEAGE_REVISION_MISSING', 'LINEAGE_SOURCE_HASHES_MISSING']
  );

  const mismatch = verifyArtifactLineage(artifact, {
    expectedProjectId: 'demo', expectedRevision: 5, expectedProjectIrSha256: OTHER_SHA
  });
  assert.equal(mismatch.passed, false);
  assert.deepEqual(
    mismatch.failures.map(item => item.code).sort(),
    ['LINEAGE_IR_HASH_MISMATCH', 'LINEAGE_REVISION_MISMATCH']
  );
});
