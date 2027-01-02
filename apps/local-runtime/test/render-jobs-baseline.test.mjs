import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { projectIrSha256 } from '../../../packages/core/src/index.mjs';
import { createRenderJobsRoutes } from '../src/render-jobs-routes.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'apps/local-runtime/src/server.mjs');
const STARTUP_AD_FILE = path.join(REPO_ROOT, 'templates/startup-ad/project.json');

async function makeTempProject(projectsRoot, id, { invalid = false } = {}) {
  const dir = path.join(projectsRoot, id);
  await mkdir(dir, { recursive: true });
  const base = invalid
    ? { schemaVersion: '1.0.0', project: { id } }
    : JSON.parse(await readFile(STARTUP_AD_FILE, 'utf8'));
  if (!invalid) base.project.id = id;
  await writeFile(path.join(dir, 'project.json'), JSON.stringify(base, null, 2) + '\n', 'utf8');
  return base;
}

async function createRouteHarness({ customRunner = null, maxConcurrency = 1 } = {}) {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ms-rjobs-baseline-'));
  const projectsRoot = path.join(tmpRoot, 'projects');
  const configDir = path.join(tmpRoot, 'config');
  await mkdir(projectsRoot, { recursive: true });
  await mkdir(configDir, { recursive: true });

  const send = (res, status, payload) => {
    const body = JSON.stringify(payload);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(body);
  };
  const readJson = async req => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    return raw ? JSON.parse(raw) : {};
  };

  const routes = createRenderJobsRoutes({ projectsRoot, configDir, send, readJson, maxConcurrency, customRunner });
  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    try {
      const handled = await routes.handle(req, res, url.pathname, url);
      if (!handled) send(res, 404, { error: 'Not found' });
    } catch (err) {
      const status = err?.code === 'JOB_NOT_FOUND' ? 404 : err?.code === 'JOB_NOT_RETRYABLE' ? 409 : 400;
      send(res, status, { error: err?.message || String(err), code: err?.code || 'ERROR' });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  const cleanup = async () => {
    await routes.queue.waitForIdle().catch(() => {});
    server.close();
    await once(server, 'close').catch(() => {});
    await rm(tmpRoot, { recursive: true, force: true });
  };
  return { origin, projectsRoot, configDir, routes, cleanup };
}

async function waitForJobStatus(origin, jobId, wanted, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  const targets = new Set(Array.isArray(wanted) ? wanted : [wanted]);
  while (Date.now() < deadline) {
    const res = await fetch(`${origin}/api/render-jobs/${jobId}`);
    if (res.status === 200) {
      const { job } = await res.json();
      if (targets.has(job.status)) return job;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for job ${jobId} to reach ${[...targets].join('|')}`);
}

async function waitForRuntimeReady(child) {
  let output = '';
  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Local runtime did not become ready. Output: ' + output)), 7000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Local runtime exited (${code}). ${output}`)); });
  });
}

test('render-jobs HTTP routes support enqueue, dedupe, validation, get, cancel, retry, sweep, and cache endpoints with mock runners', async () => {
  let runCount = 0;
  let shouldFailFirst = true;
  let sawAbort = false;

  const harness = await createRouteHarness({
    customRunner: async ctx => {
      runCount += 1;
      if (ctx.job.targetId === 'slow-cancel') {
        const onAbort = () => { sawAbort = true; };
        if (ctx.signal.aborted) { sawAbort = true; const err = new Error('Mock runner aborted'); err.name = 'AbortError'; throw err; }
        ctx.signal.addEventListener('abort', onAbort, { once: true });
        try {
          await ctx.update('rendering', { progress: 40, currentStage: 'rendering', log: 'Mock slow render started.' });
          await new Promise((resolve, reject) => {
            if (ctx.signal.aborted) {
              sawAbort = true;
              const err = new Error('Mock runner aborted');
              err.name = 'AbortError';
              return reject(err);
            }
            const timer = setTimeout(resolve, 5000);
            ctx.signal.addEventListener('abort', () => {
              sawAbort = true;
              clearTimeout(timer);
              const err = new Error('Mock runner aborted');
              err.name = 'AbortError';
              reject(err);
            }, { once: true });
          });
        } finally {
          ctx.signal.removeEventListener('abort', onAbort);
        }
      }
      if (ctx.job.targetId === 'flaky-retry' && shouldFailFirst) {
        shouldFailFirst = false;
        await ctx.update('rendering', { progress: 30, currentStage: 'rendering' });
        const err = new Error('Transient mock failure');
        err.code = 'MOCK_TRANSIENT';
        throw err;
      }
      if (ctx.job.targetId === 'hang-sweep') {
        await ctx.update('rendering', { progress: 50, currentStage: 'rendering' });
        await new Promise((resolve, reject) => {
          if (ctx.signal.aborted) {
            const err = new Error('Swept by heartbeat timeout');
            err.name = 'AbortError';
            return reject(err);
          }
          const timer = setTimeout(resolve, 5000);
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            const err = new Error('Swept by heartbeat timeout');
            err.name = 'AbortError';
            reject(err);
          }, { once: true });
        });
      }
      await ctx.update('rendering', { progress: 70, currentStage: 'rendering' });
      await ctx.update('verifying', { progress: 95, currentStage: 'verifying' });
      return { path: `/tmp/${ctx.job.id}.mp4`, sha256: 'a'.repeat(64), verified: true };
    }
  });

  try {
    const validProject = await makeTempProject(harness.projectsRoot, 'demo-ok');
    await makeTempProject(harness.projectsRoot, 'demo-bad', { invalid: true });

    // Initial empty queue + cache stats
    const emptyRes = await fetch(`${harness.origin}/api/render-jobs`);
    assert.equal(emptyRes.status, 200);
    const emptyBody = await emptyRes.json();
    assert.deepEqual(emptyBody.jobs, []);
    assert.equal(emptyBody.maxConcurrency, 1);
    assert.ok(emptyBody.cache && typeof emptyBody.cache.totalBytes === 'number');

    const cacheStats = await (await fetch(`${harness.origin}/api/render-cache/stats`)).json();
    assert.equal(cacheStats.totalBytes, 0);
    const pruneRes = await fetch(`${harness.origin}/api/render-cache/prune`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetBytes: 0 })
    });
    assert.equal(pruneRes.status, 200);

    // Invalid IR rejected with 422
    const invalidRes = await fetch(`${harness.origin}/api/render-jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'demo-bad' })
    });
    assert.equal(invalidRes.status, 422);
    const invalidBody = await invalidRes.json();
    assert.ok(Array.isArray(invalidBody.issues) && invalidBody.issues.length > 0);

    // Unknown job returns 404
    assert.equal((await fetch(`${harness.origin}/api/render-jobs/rjob-missing`)).status, 404);

    // Enqueue + idempotency dedupe + completion
    const enqueueRes = await fetch(`${harness.origin}/api/render-jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'demo-ok', quality: 'draft', idempotencyKey: 'idem-ok-1' })
    });
    assert.equal(enqueueRes.status, 201);
    const created = await enqueueRes.json();
    assert.equal(created.deduplicated, false);
    assert.equal(created.job.projectIrSha256, projectIrSha256(validProject));

    const dedupedRes = await fetch(`${harness.origin}/api/render-jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'demo-ok', quality: 'draft', idempotencyKey: 'idem-ok-1' })
    });
    assert.equal(dedupedRes.status, 200);
    const deduped = await dedupedRes.json();
    assert.equal(deduped.deduplicated, true);
    assert.equal(deduped.job.id, created.job.id);

    const completedJob = await waitForJobStatus(harness.origin, created.job.id, 'completed');
    assert.equal(completedJob.artifact?.verified, true);
    assert.equal(completedJob.progress, 100);

    // Retry flow: fail once, then retry to completion
    const flakyRes = await fetch(`${harness.origin}/api/render-jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'demo-ok', targetId: 'flaky-retry', idempotencyKey: 'idem-flaky-1' })
    });
    assert.equal(flakyRes.status, 201);
    const flakyId = (await flakyRes.json()).job.id;
    const failedJob = await waitForJobStatus(harness.origin, flakyId, 'failed');
    assert.equal(failedJob.error?.code, 'MOCK_TRANSIENT');

    const retryRes = await fetch(`${harness.origin}/api/render-jobs/${flakyId}/retry`, { method: 'POST' });
    assert.equal(retryRes.status, 200);
    const retriedDone = await waitForJobStatus(harness.origin, flakyId, 'completed');
    assert.equal(retriedDone.attempts, 2);
    assert.equal(retriedDone.artifact?.verified, true);

    // Cancel flow: abort in-flight mock runner
    const cancelEnq = await fetch(`${harness.origin}/api/render-jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'demo-ok', targetId: 'slow-cancel', idempotencyKey: 'idem-cancel-1' })
    });
    assert.equal(cancelEnq.status, 201);
    const cancelId = (await cancelEnq.json()).job.id;
    await waitForJobStatus(harness.origin, cancelId, 'rendering');
    const cancelRes = await fetch(`${harness.origin}/api/render-jobs/${cancelId}/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Baseline cancel test' })
    });
    assert.equal(cancelRes.status, 200);
    const cancelledJob = (await cancelRes.json()).job;
    assert.equal(cancelledJob.status, 'cancelled');
    assert.equal(sawAbort, true);

    // Sweep flow: simulate stale active job directly via queue transition + sweep endpoint
    const sweepEnq = await fetch(`${harness.origin}/api/render-jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'demo-ok', targetId: 'hang-sweep', idempotencyKey: 'idem-sweep-1', autoStart: false })
    });
    assert.equal(sweepEnq.status, 201);
    const sweepId = (await sweepEnq.json()).job.id;
    await harness.routes.queue.transitionJob(sweepId, 'preparing', { currentStage: 'preparing', progress: 10 });
    await new Promise(resolve => setTimeout(resolve, 40));
    const sweepRes = await fetch(`${harness.origin}/api/render-jobs/sweep`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maxIdleMs: 10 })
    });
    assert.equal(sweepRes.status, 200);
    const swept = await sweepRes.json();
    assert.equal(swept.stale.length, 1);
    assert.equal(swept.stale[0].id, sweepId);
    assert.equal(swept.stale[0].error?.code, 'HEARTBEAT_TIMEOUT');
    assert.ok(runCount >= 4);
  } finally {
    await harness.cleanup();
  }
});

test('local runtime server exposes auth-protected /api/render-jobs and /mcp on ephemeral port 0', async () => {
  const token = 'baseline-runtime-token-0123456789abcdef0123';
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-base-'));
  const cfgDir = path.join(tmpRoot, 'cfg');
  const modelsDir = path.join(tmpRoot, 'models');
  const sessionsDir = path.join(tmpRoot, 'sessions');
  const projectsDir = path.join(tmpRoot, 'projects');
  const skillsDir = path.join(tmpRoot, 'skills');
  await Promise.all([cfgDir, modelsDir, sessionsDir, projectsDir, skillsDir].map(dir => mkdir(dir, { recursive: true })));
  await makeTempProject(projectsDir, 'baseline-demo');

  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      MOTION_STUDIO_PORT: '0',
      MOTION_STUDIO_TOKEN: token,
      MOTION_STUDIO_CONFIG_DIR: cfgDir,
      MOTION_STUDIO_MODELS_DIR: modelsDir,
      MOTION_STUDIO_SESSIONS_DIR: sessionsDir,
      MOTION_STUDIO_PROJECTS_DIR: projectsDir,
      MOTION_STUDIO_SKILLS_DIR: skillsDir
    },
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    const origin = await waitForRuntimeReady(child);
    const auth = { authorization: `Bearer ${token}` };
    const authJson = { ...auth, 'content-type': 'application/json' };

    // /api/render-jobs auth & baseline lifecycle
    assert.equal((await fetch(`${origin}/api/render-jobs`)).status, 401);
    const list0 = await (await fetch(`${origin}/api/render-jobs`, { headers: auth })).json();
    assert.deepEqual(list0.jobs, []);
    assert.equal(list0.maxConcurrency, 1);

    const queuedRes = await fetch(`${origin}/api/render-jobs`, {
      method: 'POST',
      headers: authJson,
      body: JSON.stringify({ projectId: 'baseline-demo', quality: 'draft', autoStart: false, idempotencyKey: 'srv-base-1' })
    });
    assert.equal(queuedRes.status, 201);
    const jobId = (await queuedRes.json()).job.id;
    assert.equal((await fetch(`${origin}/api/render-jobs/${jobId}`, { headers: auth })).status, 200);
    const cancelRes = await fetch(`${origin}/api/render-jobs/${jobId}/cancel`, { method: 'POST', headers: authJson, body: '{}' });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).job.status, 'cancelled');
    assert.equal((await fetch(`${origin}/api/render-jobs/sweep`, { method: 'POST', headers: authJson, body: '{}' })).status, 200);

    // Phase 1 Task 1.3: capability-gated stubs fail with ENGINE_NOT_IMPLEMENTED;
    // unknown engines fail with ENGINE_RUNNER_UNSUPPORTED.
    const stubRes = await fetch(`${origin}/api/render-jobs`, {
      method: 'POST',
      headers: authJson,
      body: JSON.stringify({ projectId: 'baseline-demo', engine: 'pixijs', idempotencyKey: 'srv-pixijs-base' })
    });
    assert.equal(stubRes.status, 201);
    const stubId = (await stubRes.json()).job.id;
    let stubJob = null;
    const deadline1 = Date.now() + 4000;
    while (Date.now() < deadline1) {
      const { job } = await (await fetch(`${origin}/api/render-jobs/${stubId}`, { headers: auth })).json();
      if (job.status === 'failed') { stubJob = job; break; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(stubJob?.error?.code, 'ENGINE_NOT_IMPLEMENTED');

    const unsupportedRes = await fetch(`${origin}/api/render-jobs`, {
      method: 'POST',
      headers: authJson,
      body: JSON.stringify({ projectId: 'baseline-demo', engine: 'unknown-engine', idempotencyKey: 'srv-unknown-base' })
    });
    assert.equal(unsupportedRes.status, 201);
    const unsupportedId = (await unsupportedRes.json()).job.id;
    let unsupportedJob = null;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const { job } = await (await fetch(`${origin}/api/render-jobs/${unsupportedId}`, { headers: auth })).json();
      if (job.status === 'failed') { unsupportedJob = job; break; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(unsupportedJob?.error?.code, 'ENGINE_RUNNER_UNSUPPORTED');

    // /mcp auth & method guards
    assert.equal((await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
    assert.equal((await fetch(`${origin}/mcp`, { method: 'GET', headers: auth })).status, 405);

    // /mcp admin client lists all 56 video.* + 8 render.* tools (64 total) and calls read tools
    const client = new Client({ name: 'baseline-mcp-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
      requestInit: { headers: auth }
    });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      assert.equal(tools.length, 64);
      assert.equal(tools.filter(t => t.name.startsWith('video.')).length, 56);
      assert.equal(tools.filter(t => t.name.startsWith('render.')).length, 8);
      const projRes = await client.callTool({ name: 'video.list_projects', arguments: {} });
      const projBody = JSON.parse(projRes.content[0].text);
      assert.ok(projBody.projects.some(p => p.id === 'baseline-demo'));
    } finally {
      await client.close().catch(() => {});
    }

    // /mcp scoped read-only mst_* token allows read and denies write
    const tokRes = await fetch(`${origin}/api/mcp/tokens`, {
      method: 'POST',
      headers: authJson,
      body: JSON.stringify({ label: 'baseline-read', clientName: 'baseline-test', scopes: ['read'], projectIds: ['baseline-demo'] })
    });
    assert.equal(tokRes.status, 201);
    const { token: scopedToken } = await tokRes.json();
    assert.ok(scopedToken.startsWith('mst_'));

    const allowedRead = await fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${scopedToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'video.list_projects', arguments: {} }
      })
    });
    assert.equal(allowedRead.status, 200);

    const deniedWrite = await fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${scopedToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'video.save_project', arguments: { projectId: 'baseline-demo', project: {} } }
      })
    });
    assert.equal(deniedWrite.status, 403);
    const deniedBody = await deniedWrite.json();
    assert.equal(deniedBody.error?.code, -32001);

    const audit = await (await fetch(`${origin}/api/mcp/audit?limit=10`, { headers: auth })).json();
    assert.ok(audit.entries.some(e => e.toolName === 'video.list_projects' && e.allowed === true));
    assert.ok(audit.entries.some(e => e.toolName === 'video.save_project' && e.allowed === false));
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => {});
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
