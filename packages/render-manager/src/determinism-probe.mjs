// Phase 2 Task 2.2: Two-session determinism probe comparing checkpoint frame
// sequences via SHA-256 byte equality first, then FFmpeg SSIM/PSNR fallback.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { computeSsimPsnr } from './media-analysis.mjs';

async function sha256File(filePath) {
  const bytes = await readFile(filePath);
  return createHash('sha256').update(bytes).digest('hex');
}

export async function runDeterminismProbe({
  sessionAFrames = [],
  sessionBFrames = [],
  minSsim = 0.9999,
  minPsnrDb = 50,
  requireExactBytes = false,
  compareFn = computeSsimPsnr,
  signal
} = {}) {
  if (!Array.isArray(sessionAFrames) || !Array.isArray(sessionBFrames)) {
    throw new TypeError('runDeterminismProbe expects sessionAFrames and sessionBFrames arrays.');
  }
  const totalFrames = Math.max(sessionAFrames.length, sessionBFrames.length);
  const lengthMismatch = sessionAFrames.length !== sessionBFrames.length;
  const comparisons = [];
  const mismatches = [];
  let matchedFrames = 0;
  let exactByteMatch = !lengthMismatch;
  let minSsimObserved = null;
  let minPsnrObserved = null;

  const count = Math.min(sessionAFrames.length, sessionBFrames.length);
  for (let i = 0; i < count; i += 1) {
    const fileA = sessionAFrames[i];
    const fileB = sessionBFrames[i];
    const [hashA, hashB] = await Promise.all([sha256File(fileA), sha256File(fileB)]);
    if (hashA === hashB) {
      matchedFrames += 1;
      minSsimObserved = minSsimObserved === null ? 1 : Math.min(minSsimObserved, 1);
      comparisons.push({ index: i, fileA, fileB, sha256A: hashA, sha256B: hashB, exactMatch: true, ssim: 1, psnrDb: null, passed: true });
      continue;
    }
    exactByteMatch = false;
    let metric = { ssim: null, psnrDb: null, identical: false, passed: false };
    let compareError = null;
    if (!requireExactBytes && typeof compareFn === 'function') {
      try {
        metric = await compareFn(fileA, fileB, { signal, minSsim, minPsnrDb });
      } catch (err) {
        compareError = err?.message || String(err);
      }
    }
    if (metric.ssim !== null) {
      minSsimObserved = minSsimObserved === null ? metric.ssim : Math.min(minSsimObserved, metric.ssim);
    }
    if (metric.psnrDb !== null) {
      minPsnrObserved = minPsnrObserved === null ? metric.psnrDb : Math.min(minPsnrObserved, metric.psnrDb);
    }
    const passed = !requireExactBytes && metric.passed === true;
    const entry = {
      index: i,
      fileA,
      fileB,
      sha256A: hashA,
      sha256B: hashB,
      exactMatch: false,
      ssim: metric.ssim,
      psnrDb: metric.psnrDb,
      passed,
      ...(compareError ? { compareError } : {})
    };
    comparisons.push(entry);
    if (passed) matchedFrames += 1;
    else mismatches.push(entry);
  }

  if (lengthMismatch) {
    mismatches.push({ index: -1, code: 'FRAME_COUNT_MISMATCH', countA: sessionAFrames.length, countB: sessionBFrames.length });
  }

  const deterministic = !lengthMismatch && mismatches.length === 0;
  return {
    deterministic,
    exactByteMatch,
    totalFrames,
    matchedFrames,
    mismatches,
    comparisons,
    minSsim: minSsimObserved,
    minPsnrDb: minPsnrObserved,
    thresholds: { requireExactBytes, minSsim, minPsnrDb }
  };
}
