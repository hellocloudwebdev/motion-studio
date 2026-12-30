import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  framePathInDir,
  isValidPngBuffer,
  loadFrameResumePoint,
  saveFrameCheckpointMeta,
  writeFrameAtomic
} from '../src/frame-checkpoint.mjs';
import { listMusicPresets, listSfxPresets } from '../../asset-providers/src/index.mjs';

const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('ihdr-dummy-payload'),
  Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
]);

test('frame-checkpoint validates PNG signature/IEND, writes atomically, resumes contiguously, and invalidates on IR hash drift', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-fcp-'));
  const irHashA = 'a'.repeat(64);
  const irHashB = 'b'.repeat(64);
  try {
    assert.equal(isValidPngBuffer(VALID_PNG), true);
    assert.equal(isValidPngBuffer(Buffer.from('not-a-png')), false);
    assert.equal(isValidPngBuffer(VALID_PNG.subarray(0, VALID_PNG.length - 4)), false);

    await assert.rejects(
      () => writeFrameAtomic(framePathInDir(dir, 0), Buffer.from('corrupt')),
      err => err?.code === 'INVALID_PNG_FRAME'
    );

    await saveFrameCheckpointMeta(dir, { projectIrSha256: irHashA, jobId: 'rjob-1', attempt: 1, totalFrames: 5 });
    await writeFrameAtomic(framePathInDir(dir, 0), VALID_PNG);
    await writeFrameAtomic(framePathInDir(dir, 1), VALID_PNG);
    // Corrupt frame 2 simulates power loss mid-write -> resume must restart at frame 2
    await writeFile(framePathInDir(dir, 2), Buffer.from('truncated'));
    await writeFrameAtomic(framePathInDir(dir, 3), VALID_PNG);

    const resume = await loadFrameResumePoint(dir, { expectedIrSha256: irHashA, totalFrames: 5 });
    assert.equal(resume.invalidated, false);
    assert.equal(resume.lastContiguousValidFrame, 1);
    assert.equal(resume.resumeFromFrame, 2);
    assert.equal(resume.validCount, 2);

    const invalidated = await loadFrameResumePoint(dir, { expectedIrSha256: irHashB, totalFrames: 5 });
    assert.equal(invalidated.invalidated, true);
    assert.equal(invalidated.reason, 'IR_HASH_MISMATCH');
    assert.equal(invalidated.resumeFromFrame, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('asset-providers expose procedural SFX and music presets without duplicating audio adapters', () => {
  const sfx = listSfxPresets();
  const music = listMusicPresets();
  assert.ok(sfx.some(p => p.kind === 'whoosh') && sfx.some(p => p.kind === 'impact'));
  assert.ok(music.some(p => p.mood === 'calm') && music.some(p => p.mood === 'uplift'));
});
