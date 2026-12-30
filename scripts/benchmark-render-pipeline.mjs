// Phase 4 Task 4.1: Reproducible local render pipeline micro-benchmark.
// Measures IR validation/hash, registry-backed routing, RenderJobQueue
// lifecycle latency, and atomic PNG checkpoint/resume overhead (zero new deps).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { projectIrSha256, validateProject } from '../packages/core/src/index.mjs';
import { createAdapterRegistry } from '../packages/adapter-registry/src/index.mjs';
import { resolveRegistryRouting } from '../packages/render-manager/src/engine-runners.mjs';
import { createRenderJobQueue } from '../packages/render-manager/src/job-queue.mjs';
import {
  framePathInDir,
  loadFrameResumePoint,
  saveFrameCheckpointMeta,
  writeFrameAtomic
} from '../packages/render-manager/src/frame-checkpoint.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECTS_DIR = path.join(REPO_ROOT, 'projects');
const DUMMY_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('bench-frame-payload'),
  Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
]);

function round(n, digits = 2) {
  return Number(n.toFixed(digits));
}

async function runBenchmark() {
  const jsonOutput = process.argv.includes('--json');
  const fixtureDocs = readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(PROJECTS_DIR, entry.name, 'project.json'))
    .filter(file => existsSync(file))
    .sort()
    .map(file => JSON.parse(readFileSync(file, 'utf8')));

  // 1. Canonical IR validation + SHA-256 across all 18 fixtures (5 iterations)
  const irIterations = 5;
  const irStart = performance.now();
  let lastHash = null;
  for (let i = 0; i < irIterations; i += 1) {
    for (const doc of fixtureDocs) {
      validateProject(doc);
      lastHash = projectIrSha256(doc);
    }
  }
  const irElapsedMs = performance.now() - irStart;
  const irOps = fixtureDocs.length * irIterations;

  // 2. Registry-backed scene routing
  const registry = createAdapterRegistry();
  const routeStart = performance.now();
  for (let i = 0; i < irIterations; i += 1) {
    for (const doc of fixtureDocs) {
      if (Array.isArray(doc?.scenes)) resolveRegistryRouting(doc, { registry });
    }
  }
  const routeElapsedMs = performance.now() - routeStart;

  // 3. RenderJobQueue enqueue -> complete latency (mock runner, concurrency=1)
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ms-bench-'));
  let queueElapsedMs = 0;
  let checkpointWriteMs = 0;
  let checkpointResumeMs = 0;
  const jobCount = 10;
  const frameCount = 24;
  try {
    const queue = createRenderJobQueue({
      storeFile: path.join(tmpRoot, 'jobs.json'),
      maxConcurrency: 1,
      runner: async () => ({ path: '/tmp/bench.mp4', sha256: lastHash, verified: true })
    });
    const qStart = performance.now();
    for (let i = 0; i < jobCount; i += 1) {
      await queue.enqueue({ projectId: `bench-${i}`, idempotencyKey: `bench-${i}`, quality: 'draft' });
    }
    await queue.waitForIdle();
    queueElapsedMs = performance.now() - qStart;

    // 4. Atomic PNG frame checkpoint writes + contiguous resume scan
    const framesDir = path.join(tmpRoot, 'frames');
    await saveFrameCheckpointMeta(framesDir, { projectIrSha256: lastHash, jobId: 'bench-job', attempt: 1, totalFrames: frameCount });
    const cwStart = performance.now();
    for (let f = 0; f < frameCount; f += 1) {
      await writeFrameAtomic(framePathInDir(framesDir, f), DUMMY_PNG);
    }
    checkpointWriteMs = performance.now() - cwStart;

    const crStart = performance.now();
    const resume = await loadFrameResumePoint(framesDir, { expectedIrSha256: lastHash, totalFrames: frameCount });
    checkpointResumeMs = performance.now() - crStart;
    if (resume.resumeFromFrame !== frameCount) {
      throw new Error(`Expected resumeFromFrame=${frameCount}, got ${resume.resumeFromFrame}`);
    }
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }

  const report = {
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    timestamp: new Date().toISOString(),
    fixtures: fixtureDocs.length,
    irValidateAndHash: {
      ops: irOps,
      totalMs: round(irElapsedMs),
      avgMsPerDoc: round(irElapsedMs / irOps, 3)
    },
    registryRouting: {
      ops: irOps,
      totalMs: round(routeElapsedMs),
      avgMsPerDoc: round(routeElapsedMs / irOps, 3)
    },
    renderJobQueue: {
      jobs: jobCount,
      totalMs: round(queueElapsedMs),
      avgMsPerJob: round(queueElapsedMs / jobCount)
    },
    frameCheckpoint: {
      frames: frameCount,
      writeTotalMs: round(checkpointWriteMs),
      avgWriteMs: round(checkpointWriteMs / frameCount),
      resumeScanMs: round(checkpointResumeMs)
    }
  };

  if (jsonOutput) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Motion Studio render pipeline benchmark (${report.node}, ${report.platform})`);
    console.log(`- IR validate+SHA-256 (${report.irValidateAndHash.ops} ops): ${report.irValidateAndHash.totalMs} ms (${report.irValidateAndHash.avgMsPerDoc} ms/doc)`);
    console.log(`- Registry routing    (${report.registryRouting.ops} ops): ${report.registryRouting.totalMs} ms (${report.registryRouting.avgMsPerDoc} ms/doc)`);
    console.log(`- RenderJobQueue      (${report.renderJobQueue.jobs} jobs): ${report.renderJobQueue.totalMs} ms (${report.renderJobQueue.avgMsPerJob} ms/job)`);
    console.log(`- Frame checkpoint    (${report.frameCheckpoint.frames} frames): write ${report.frameCheckpoint.writeTotalMs} ms, resume scan ${report.frameCheckpoint.resumeScanMs} ms`);
  }
}

await runBenchmark();
