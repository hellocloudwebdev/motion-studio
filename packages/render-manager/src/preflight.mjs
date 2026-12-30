// Phase 2 Task 2.3: Node 24 fs.promises.statfs disk headroom preflight
// and canonical attempt-scoped frame store path resolver.

import { statfs } from 'node:fs/promises';
import path from 'node:path';

const JOB_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
export const DEFAULT_MIN_FREE_BYTES = 512 * 1024 * 1024; // 512 MiB

async function nearestExistingPath(targetPath) {
  let current = path.resolve(targetPath);
  while (true) {
    try {
      await statfs(current);
      return current;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      const parent = path.dirname(current);
      if (parent === current) throw err;
      current = parent;
    }
  }
}

export async function checkDiskHeadroom(targetDir, {
  minFreeBytes = DEFAULT_MIN_FREE_BYTES,
  statfsImpl = statfs
} = {}) {
  const required = Math.max(0, Number(minFreeBytes) || 0);
  const resolvedTarget = path.resolve(targetDir || process.cwd());
  const checkedPath = statfsImpl === statfs
    ? await nearestExistingPath(resolvedTarget)
    : resolvedTarget;

  const stats = await statfsImpl(checkedPath);
  const bavail = Number(stats?.bavail ?? 0);
  const bsize = Number(stats?.bsize ?? 0);
  const freeBytes = Number.isFinite(bavail) && Number.isFinite(bsize) ? bavail * bsize : 0;

  if (freeBytes < required) {
    const err = new Error(
      `Insufficient disk space at "${checkedPath}": ${Math.round(freeBytes / (1024 * 1024))} MiB free, ` +
      `requires at least ${Math.round(required / (1024 * 1024))} MiB.`
    );
    err.code = 'INSUFFICIENT_DISK_SPACE';
    err.checkedPath = checkedPath;
    err.freeBytes = freeBytes;
    err.minFreeBytes = required;
    err.retryable = false;
    throw err;
  }

  return {
    ok: true,
    checkedPath,
    freeBytes,
    minFreeBytes: required
  };
}

export function resolveAttemptFrameStore(outputRoot, { jobId, attempt = 1 } = {}) {
  const safeJobId = String(jobId || '').trim();
  if (!JOB_ID_PATTERN.test(safeJobId)) {
    const err = new Error('Invalid jobId for attempt frame store: must match [a-zA-Z0-9_-]{1,80}.');
    err.code = 'INVALID_JOB_ID';
    throw err;
  }
  const safeAttempt = Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
  const evidenceDir = path.join(path.resolve(outputRoot), 'jobs', safeJobId, `attempt-${safeAttempt}`);
  const framesDir = path.join(evidenceDir, 'frames');
  return {
    jobId: safeJobId,
    attempt: safeAttempt,
    evidenceDir,
    framesDir,
    framePattern: path.join(framesDir, 'frame_%06d.png'),
    framePathFor(frameIndex) {
      const idx = Math.max(0, Math.floor(Number(frameIndex) || 0));
      return path.join(framesDir, `frame_${String(idx).padStart(6, '0')}.png`);
    },
    telemetryPath: path.join(evidenceDir, 'telemetry.jsonl'),
    qaReportPath: path.join(evidenceDir, 'qa-report.json'),
    repairPlanPath: path.join(evidenceDir, 'repair-plan.json')
  };
}
