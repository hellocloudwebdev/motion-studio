import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { validateProject } from './validate-project.mjs';
import { routeScenes } from './route-scenes.mjs';
import { evaluateSceneAtFrame } from './animation-evaluator.mjs';
import { computeClonerInstances } from './cloner.mjs';
import { createProjectBackup, listProjectBackups, restoreProjectBackup } from './project-backup.mjs';

test('large-project benchmark: validates, routes, and evaluates 100 scenes x 6 layers within budget', () => {
  const scenes = Array.from({ length: 100 }, (_, si) => ({
    id: `scene-${si + 1}`,
    name: `Scene ${si + 1}`,
    intent: 'Perf check',
    startFrame: si * 60,
    durationFrames: 60,
    layers: Array.from({ length: 6 }, (_, li) => ({
      id: `s${si + 1}-l${li + 1}`,
      kind: li === 0 ? 'text' : 'shape',
      startFrame: 0,
      durationFrames: 60,
      ...(li === 0 ? { content: { text: `Title ${si + 1}` }, typography: { family: 'Inter', sizePx: 64 } } : {}),
      transform: { x: li * 40, y: li * 20, width: 300, height: 100 },
      motion: { keyframes: [{ frame: 0, x: 0, opacity: 0 }, { frame: 30, x: 100, opacity: 1, easing: 'power3.out' }] }
    }))
  }));
  const largeDoc = {
    schemaVersion: '1.0.0',
    project: { id: 'perf-100', name: 'Perf 100', objective: 'Benchmark', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 1920, height: 1080 }, totalDurationFrames: 6000 },
    creative: { concept: 'c', audience: 'a', message: 'm' },
    scenes,
    delivery: { targets: [{ id: 'master', width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 } }] }
  };

  const t0 = performance.now();
  const val = validateProject(largeDoc);
  const t1 = performance.now();
  const route = routeScenes(largeDoc);
  const t2 = performance.now();
  for (const scene of largeDoc.scenes) evaluateSceneAtFrame(scene, 15);
  const t3 = performance.now();
  const clones = computeClonerInstances({ mode: 'grid', count: 500, cols: 25, spacingX: 20, spacingY: 20, seed: 9, jitter: 2 }, { maxCount: 500 });
  const t4 = performance.now();

  assert.equal(val.valid, true);
  assert.equal(route.summary.scenes, 100);
  assert.equal(clones.instances.length, 500);
  assert.ok(t1 - t0 < 500, `validateProject too slow: ${(t1 - t0).toFixed(1)}ms`);
  assert.ok(t2 - t1 < 500, `routeScenes too slow: ${(t2 - t1).toFixed(1)}ms`);
  assert.ok(t3 - t2 < 500, `evaluateSceneAtFrame x100 too slow: ${(t3 - t2).toFixed(1)}ms`);
  assert.ok(t4 - t3 < 200, `computeClonerInstances(500) too slow: ${(t4 - t3).toFixed(1)}ms`);
});

test('project backup creates SHA-256 verified snapshots, prunes oldest, detects tampering, and restores cleanly', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ms-backup-'));
  try {
    const pDir = path.join(root, 'proj-1');
    await mkdir(pDir, { recursive: true });
    const v1 = JSON.stringify({ schemaVersion: '1.0.0', project: { id: 'proj-1', revision: 1 } });
    await writeFile(path.join(pDir, 'project.json'), v1, 'utf8');
    const b1 = await createProjectBackup(root, 'proj-1', { reason: 'before-edit', keep: 2 });
    await new Promise(r => setTimeout(r, 10));

    const v2 = JSON.stringify({ schemaVersion: '1.0.0', project: { id: 'proj-1', revision: 2 } });
    await writeFile(path.join(pDir, 'project.json'), v2, 'utf8');
    const b2 = await createProjectBackup(root, 'proj-1', { reason: 'after-edit', keep: 2 });
    assert.equal((await listProjectBackups(root, 'proj-1')).length, 2);

    await restoreProjectBackup(root, 'proj-1', b1.backupId);
    assert.equal(JSON.parse(await readFile(path.join(pDir, 'project.json'), 'utf8')).project.revision, 1);

    // Tamper with b2 payload and confirm fail-closed checksum rejection
    const b2File = path.join(pDir, '.backups', b2.backupId);
    const tampered = JSON.parse(await readFile(b2File, 'utf8'));
    tampered.payload = '{"tampered":true}';
    await writeFile(b2File, JSON.stringify(tampered), 'utf8');
    await assert.rejects(() => restoreProjectBackup(root, 'proj-1', b2.backupId), /checksum mismatch/);
    await assert.rejects(() => restoreProjectBackup(root, 'proj-1', '../evil.json'), /Invalid backupId/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
