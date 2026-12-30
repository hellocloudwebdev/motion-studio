import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createRenderJobQueue } from '../../../packages/render-manager/src/job-queue.mjs';
import { createMotionStudioMcpServer } from '../src/register-tools.mjs';
import { createRenderJobsRoutes } from '../../../apps/local-runtime/src/render-jobs-routes.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SAMPLE = JSON.parse(await readFile(path.join(REPO_ROOT, 'templates/startup-ad/project.json'), 'utf8'));

async function withServer(options, fn) {
  const server = createMotionStudioMcpServer(options);
  const client = new Client({ name: 'render-tools-test', version: '1.0.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  try {
    await fn(client);
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

test('all 7 render.* tools operate against the single in-process RenderJobQueue without breaking 56 video.* tools', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ms-render-mcp-'));
  const projectsRoot = path.join(tmpRoot, 'projects');
  const projDir = path.join(projectsRoot, 'mcp-render-demo');
  await mkdir(projDir, { recursive: true });
  const project = structuredClone(SAMPLE);
  project.project.id = 'mcp-render-demo';
  await writeFile(path.join(projDir, 'project.json'), JSON.stringify(project, null, 2), 'utf8');

  const queue = createRenderJobQueue({
    storeFile: path.join(tmpRoot, 'jobs.json'),
    runner: async ctx => {
      if (ctx.job.targetId === 'cancel-me') {
        await ctx.update('rendering', { progress: 40 });
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 4000);
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(t);
            const e = new Error('Cancelled');
            e.name = 'AbortError';
            reject(e);
          }, { once: true });
        });
      }
      const evidenceDir = path.join(projDir, 'renders', 'jobs', ctx.job.id, `attempt-${ctx.job.attempt || 1}`);
      await mkdir(evidenceDir, { recursive: true });
      const qaReportPath = path.join(evidenceDir, 'qa-report.json');
      const repairPlanPath = path.join(evidenceDir, 'repair-plan.json');
      await writeFile(qaReportPath, JSON.stringify({ passed: true, summary: { total: 0 } }), 'utf8');
      await writeFile(repairPlanPath, JSON.stringify({ status: 'no-action', actions: [] }), 'utf8');
      return {
        path: path.join(evidenceDir, 'out.mp4'),
        sha256: 'd'.repeat(64),
        verified: true,
        verificationStatus: 'verified',
        qaReportPath,
        repairPlanPath,
        evidenceDir
      };
    }
  });

  try {
    await withServer({ projectsRoot, renderJobQueue: queue, renderSupportedEngines: ['hyperframes', 'threejs', 'blender', 'effectcraft', 'mixed'] }, async client => {
      const { tools } = await client.listTools();
      assert.equal(tools.filter(t => t.name.startsWith('video.')).length, 56);
      assert.equal(tools.filter(t => t.name.startsWith('render.')).length, 7);
      assert.equal(tools.length, 63);

      // 1. render.validate
      const valRes = await client.callTool({ name: 'render.validate', arguments: { projectId: 'mcp-render-demo' } });
      assert.notEqual(valRes.isError, true);
      const valBody = JSON.parse(valRes.content[0].text);
      assert.equal(valBody.ok, true);
      assert.ok(valBody.projectIrSha256.length === 64);
      assert.ok(valBody.routing.summary.scenes >= 1);

      // 2. render.create_job (with idempotencyKey)
      const create1 = JSON.parse((await client.callTool({
        name: 'render.create_job',
        arguments: { projectId: 'mcp-render-demo', quality: 'draft', idempotencyKey: 'idem-mcp-1', autoStart: false }
      })).content[0].text);
      assert.equal(create1.ok, true);
      assert.equal(create1.deduplicated, false);
      const create2 = JSON.parse((await client.callTool({
        name: 'render.create_job',
        arguments: { projectId: 'mcp-render-demo', quality: 'draft', idempotencyKey: 'idem-mcp-1', autoStart: false }
      })).content[0].text);
      assert.equal(create2.deduplicated, true);
      assert.equal(create2.job.id, create1.job.id);

      // 3. render.start -> completes
      const started = JSON.parse((await client.callTool({
        name: 'render.start',
        arguments: { jobId: create1.job.id }
      })).content[0].text);
      assert.equal(started.started, true);
      await queue.waitForIdle();

      // 4. render.get_status
      const status = JSON.parse((await client.callTool({
        name: 'render.get_status',
        arguments: { jobId: create1.job.id }
      })).content[0].text);
      assert.equal(status.status, 'completed');
      assert.equal(status.progress, 100);

      // 5. render.get_artifacts
      const artifacts = JSON.parse((await client.callTool({
        name: 'render.get_artifacts',
        arguments: { jobId: create1.job.id }
      })).content[0].text);
      assert.equal(artifacts.verified, true);
      assert.equal(artifacts.verificationStatus, 'verified');

      // 6. render.get_qa_report
      const qa = JSON.parse((await client.callTool({
        name: 'render.get_qa_report',
        arguments: { jobId: create1.job.id }
      })).content[0].text);
      assert.equal(qa.ok, true);
      assert.equal(qa.qaReport.passed, true);
      assert.equal(qa.repairPlan.status, 'no-action');

      // 7. render.cancel
      const cancelJob = JSON.parse((await client.callTool({
        name: 'render.create_job',
        arguments: { projectId: 'mcp-render-demo', targetId: 'cancel-me', idempotencyKey: 'idem-mcp-cancel', autoStart: true }
      })).content[0].text);
      await new Promise(r => setTimeout(r, 40));
      const cancelled = JSON.parse((await client.callTool({
        name: 'render.cancel',
        arguments: { jobId: cancelJob.job.id, reason: 'Stop render' }
      })).content[0].text);
      assert.equal(cancelled.cancelled, true);
      assert.equal(cancelled.job.status, 'cancelled');
    });
  } finally {
    await queue.waitForIdle().catch(() => {});
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test('stdio mode returns RUNTIME_REQUIRED when offline and forwards to MOTION_STUDIO_RUNTIME_URL when online', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'ms-render-stdio-'));
  const projectsRoot = path.join(tmpRoot, 'projects');
  await mkdir(path.join(projectsRoot, 'fwd-demo'), { recursive: true });
  const project = structuredClone(SAMPLE);
  project.project.id = 'fwd-demo';
  await writeFile(path.join(projectsRoot, 'fwd-demo', 'project.json'), JSON.stringify(project), 'utf8');

  // Offline mode (no runtimeUrl, no renderJobQueue)
  await withServer({ projectsRoot, runtimeUrl: '' }, async client => {
    const res = await client.callTool({
      name: 'render.create_job',
      arguments: { projectId: 'fwd-demo', idempotencyKey: 'offline-1' }
    });
    assert.equal(res.isError, true);
    const body = JSON.parse(res.content[0].text);
    assert.equal(body.code, 'RUNTIME_REQUIRED');
  });

  // Online forwarding mode against ephemeral HTTP runtime routes
  const send = (res, status, payload) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  const readJson = async req => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    return raw ? JSON.parse(raw) : {};
  };
  const routes = createRenderJobsRoutes({
    projectsRoot,
    configDir: path.join(tmpRoot, 'cfg'),
    send,
    readJson,
    customRunner: async () => ({ path: '/tmp/fwd.mp4', sha256: 'e'.repeat(64), verified: true })
  });
  const httpServer = createHttpServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const handled = await routes.handle(req, res, url.pathname, url);
    if (!handled) send(res, 404, { error: 'Not found' });
  });
  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  const origin = `http://127.0.0.1:${httpServer.address().port}`;

  try {
    await withServer({ projectsRoot, runtimeUrl: origin, runtimeToken: 'tok-test' }, async client => {
      const created = JSON.parse((await client.callTool({
        name: 'render.create_job',
        arguments: { projectId: 'fwd-demo', idempotencyKey: 'fwd-1', autoStart: false }
      })).content[0].text);
      assert.equal(created.ok, true);

      const started = JSON.parse((await client.callTool({
        name: 'render.start',
        arguments: { jobId: created.job.id }
      })).content[0].text);
      assert.equal(started.started, true);
      await routes.queue.waitForIdle();

      const status = JSON.parse((await client.callTool({
        name: 'render.get_status',
        arguments: { jobId: created.job.id }
      })).content[0].text);
      assert.equal(status.status, 'completed');
    });
  } finally {
    await routes.queue.waitForIdle().catch(() => {});
    httpServer.close();
    await once(httpServer, 'close').catch(() => {});
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
