// Phase 3 Task 3.3: IR-hash-guarded atomic frame checkpoints with PNG header
// and IEND footer validation for crash-safe frame-level resume.

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND_TRAILER = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const CHECKPOINT_FILENAME = 'checkpoint.json';

export function isValidPngBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < PNG_SIGNATURE.length + PNG_IEND_TRAILER.length) return false;
  return buf.subarray(0, 8).equals(PNG_SIGNATURE) && buf.subarray(buf.length - 12).equals(PNG_IEND_TRAILER);
}

export function framePathInDir(framesDir, frameIndex) {
  const idx = Math.max(0, Math.floor(Number(frameIndex) || 0));
  return path.join(path.resolve(framesDir), `frame_${String(idx).padStart(6, '0')}.png`);
}

export async function writeFrameAtomic(framePath, buffer) {
  if (!isValidPngBuffer(buffer)) {
    const err = new Error(`Refusing to commit invalid/truncated PNG frame: ${framePath}`);
    err.code = 'INVALID_PNG_FRAME';
    throw err;
  }
  const target = path.resolve(framePath);
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    await writeFile(tmp, buffer, { flag: 'wx' });
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return { path: target, bytes: buffer.length };
}

export async function saveFrameCheckpointMeta(framesDir, { projectIrSha256, jobId = null, attempt = 1, totalFrames = 0 } = {}) {
  if (typeof projectIrSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(projectIrSha256)) {
    throw new TypeError('saveFrameCheckpointMeta requires a 64-hex projectIrSha256.');
  }
  const dir = path.resolve(framesDir);
  await mkdir(dir, { recursive: true });
  const metaPath = path.join(dir, CHECKPOINT_FILENAME);
  const record = {
    schemaVersion: '1.0.0',
    projectIrSha256: projectIrSha256.toLowerCase(),
    jobId,
    attempt,
    totalFrames: Math.max(0, Math.floor(Number(totalFrames) || 0)),
    updatedAt: new Date().toISOString()
  };
  const tmp = `${metaPath}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(record, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await rename(tmp, metaPath);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return { path: metaPath, record };
}

export async function loadFrameResumePoint(framesDir, { expectedIrSha256, totalFrames = 0 } = {}) {
  const dir = path.resolve(framesDir);
  const metaPath = path.join(dir, CHECKPOINT_FILENAME);
  let meta = null;
  try {
    meta = JSON.parse(await readFile(metaPath, 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { resumeFromFrame: 0, lastContiguousValidFrame: -1, validCount: 0, invalidated: false, reason: 'NO_CHECKPOINT' };
    }
    return { resumeFromFrame: 0, lastContiguousValidFrame: -1, validCount: 0, invalidated: true, reason: 'CORRUPT_CHECKPOINT_META' };
  }

  const normalizedExpected = String(expectedIrSha256 || '').toLowerCase();
  if (!normalizedExpected || String(meta?.projectIrSha256 || '').toLowerCase() !== normalizedExpected) {
    return {
      resumeFromFrame: 0,
      lastContiguousValidFrame: -1,
      validCount: 0,
      invalidated: true,
      reason: 'IR_HASH_MISMATCH',
      storedIrSha256: meta?.projectIrSha256 ?? null
    };
  }

  const limit = Math.max(0, Math.floor(Number(totalFrames || meta.totalFrames) || 0));
  let lastValid = -1;
  for (let frame = 0; limit === 0 || frame < limit; frame += 1) {
    const file = framePathInDir(dir, frame);
    let buf;
    try {
      buf = await readFile(file);
    } catch (err) {
      if (err?.code === 'ENOENT') break;
      throw err;
    }
    if (!isValidPngBuffer(buf)) break;
    lastValid = frame;
  }
  return {
    resumeFromFrame: lastValid + 1,
    lastContiguousValidFrame: lastValid,
    validCount: lastValid + 1,
    invalidated: false,
    reason: lastValid >= 0 ? 'RESUMABLE' : 'EMPTY_FRAMES'
  };
}
