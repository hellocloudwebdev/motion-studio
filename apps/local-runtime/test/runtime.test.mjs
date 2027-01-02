import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const entry = path.resolve('apps/local-runtime/src/server.mjs');

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitForReady(child) {
  let output = '';
  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Local runtime did not become ready. Output: ' + output)), 25_000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (m) { clearTimeout(timeout); resolve(m[1]); }
    });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error('Local runtime exited before listening (' + code + '). ' + output)); });
  });
}

test('local runtime requires a strong explicit auth token before starting', async () => {
  const child = spawn(process.execPath, [entry], { env: { ...process.env, MOTION_STUDIO_TOKEN: '' }, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const [code] = await once(child, 'exit');
  assert.notEqual(code, 0);
});

test('local runtime binds to loopback (including ephemeral port 0) and authenticates requests', async () => {
  const token = 'local-runtime-test-token-0123456789abcdef';
  const child = spawn(process.execPath, [entry], { env: { ...process.env, MOTION_STUDIO_PORT: '0', MOTION_STUDIO_TOKEN: token }, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const origin = await waitForReady(child);
    const health = await fetch(origin + '/health');
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, 'motion-studio-local-runtime');
    assert.ok(healthJson.port > 0);
    const rejected = await fetch(origin + '/api/validate', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' }, body: '{}' });
    assert.equal(rejected.status, 401);
    const accepted = await fetch(origin + '/api/validate', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ project: {} }) });
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).valid, false);
    const tooLarge = await fetch(origin + '/api/validate', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ project: 'x'.repeat(2 * 1024 * 1024 + 1) }) });
    assert.equal(tooLarge.status, 413);
    // RC-02: legacy global MCP token reveal is disabled by default in favor of scoped mst_* tokens.
    const revealBlocked = await fetch(origin + '/api/mcp/token/reveal', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(revealBlocked.status, 403);
    const revealBlockedBody = await revealBlocked.json();
    assert.equal(revealBlockedBody.migration?.preferredEndpoint, 'POST /api/mcp/tokens');
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => {});
  }
});

test('local runtime serves unified Studio UI, project CRUD, Range media streaming, providers, models, and agent harness E2E', async () => {
  const port = await freePort(), token = 'local-runtime-test-token-0123456789abcdef';
  const cfgDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-cfg-'));
  const modelsDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-models-'));
  const sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-sess-'));
  const projectsDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-proj-'));
  const skillsDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-skills-'));

  let mockCalls = 0;
  let leakedHeader = null;
  let slowAborts = 0;
  const mockLlm = createHttpServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    if (req.headers.authorization && body._probeOverride) leakedHeader = req.headers.authorization;
    mockCalls += 1;

    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        data: [
          { id: 'mock-director-1', architecture: { output_modalities: ['text'] } },
          { id: 'mock-image-1', architecture: { output_modalities: ['image'] } }
        ]
      }));
    }
    if (req.url === '/v1/other-host/models') {
      if (req.headers.authorization) leakedHeader = req.headers.authorization;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'other-model' }] }));
    }
    if (req.url === '/v1/missing/models') {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Not found' }));
    }
    const msgs = body.messages || [];
    const lastUser = [...msgs].reverse().find(m => m.role === 'user')?.content || '';
    if (/slow-test/.test(lastUser)) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.flushHeaders?.();
      let ticks = 0;
      let timer = null;
      const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
      res.on('close', () => {
        if (!res.writableEnded) slowAborts += 1;
        stop();
      });
      const emitChunk = payload => { if (!res.destroyed && !res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`); };
      emitChunk({ choices: [{ delta: { content: 'Working on it. ' }, finish_reason: null }] });
      timer = setInterval(() => {
        ticks += 1;
        if (ticks > 60) {
          emitChunk({ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
          if (!res.destroyed && !res.writableEnded) { res.write('data: [DONE]\n\n'); res.end(); }
          stop();
          return;
        }
        emitChunk({ choices: [{ delta: { content: 'tick ' + ticks + ' ' }, finish_reason: null }] });
      }, 100);
      return;
    }
    if (/fail-test/.test(lastUser)) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.flushHeaders?.();
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Partial answer before the failure.' }, finish_reason: null }] })}\n\n`);
      setTimeout(() => { if (!res.destroyed) res.destroy(); }, 120);
      return;
    }
    const hasToolReply = msgs.some(m => m.role === 'tool');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (!hasToolReply) {
      const payload = {
        choices: [{
          delta: {
            reasoning_content: 'Need to inspect project.',
            tool_calls: [{ index: 0, id: 'tc_save_1', function: { name: 'generate_gradient_image', arguments: JSON.stringify({ projectId: 'studio-demo', outputName: 'bg.png', width: 320, height: 180 }) } }]
          },
          finish_reason: 'tool_calls'
        }]
      };
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      res.write('data: [DONE]\n\n');
    } else {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Gradient generated cleanly.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 15, completion_tokens: 6 } })}\n\n`);
      res.write('data: [DONE]\n\n');
    }
    res.end();
  });
  mockLlm.listen(0, '127.0.0.1');
  await once(mockLlm, 'listening');
  const mockUrl = 'http://127.0.0.1:' + mockLlm.address().port + '/v1';

  const child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      MOTION_STUDIO_PORT: String(port),
      MOTION_STUDIO_TOKEN: token,
      MOTION_STUDIO_CONFIG_DIR: cfgDir,
      MOTION_STUDIO_MODELS_DIR: modelsDir,
      MOTION_STUDIO_SESSIONS_DIR: sessionsDir,
      MOTION_STUDIO_PROJECTS_DIR: projectsDir,
      MOTION_STUDIO_SKILLS_DIR: skillsDir,
      MOTION_STUDIO_ALLOW_LEGACY_MCP_TOKEN_REVEAL: '1'
    },
    shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    const origin = await waitForReady(child);

    // Static Studio UI + strict security headers
    const htmlRes = await fetch(origin + '/studio');
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(htmlRes.headers.get('content-security-policy') || '', /default-src 'self'/);
    const html = await htmlRes.text();
    assert.match(html, /Motion Studio/);
    assert.match(html, /data-initial-view="studio"/);
    assert.ok(!html.includes(token), 'HTML shell must never embed the runtime token');
    assert.equal((await fetch(origin + '/app.js')).status, 200);
    assert.equal((await fetch(origin + '/styles.css')).status, 200);
    // Regression guard: every public static asset (ES modules, stylesheets, icons) must be served.
    const publicDir = path.resolve('apps/local-runtime/public');
    for (const fileName of await readdir(publicDir)) {
      if (fileName === 'index.html') continue;
      const assetRes = await fetch(origin + '/' + fileName);
      assert.equal(assetRes.status, 200, `Expected static asset /${fileName} to return 200, got ${assetRes.status}`);
    }

    // Projects CRUD + Range media streaming via HttpOnly cookie
    const createProj = await fetch(origin + '/api/projects', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'studio-demo', name: 'Studio Demo', templateId: 'blank' })
    });
    assert.equal(createProj.status, 201);

    await mkdir(path.join(projectsDir, 'studio-demo', 'renders'), { recursive: true });
    await writeFile(path.join(projectsDir, 'studio-demo', 'renders', 'sample.mp4'), Buffer.from('0123456789ABCDEF'));

    const cookieRes = await fetch(origin + '/api/auth/media-cookie', { method: 'POST', headers: { authorization: 'Bearer ' + token } });
    assert.equal(cookieRes.status, 200);
    const cookie = (cookieRes.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('ms_media_sess='));

    const arts = await (await fetch(origin + '/api/projects/studio-demo/artifacts', { headers: { authorization: 'Bearer ' + token } })).json();
    assert.equal(arts.artifacts.length, 1);
    assert.equal(arts.artifacts[0].kind, 'video');

    const rangeRes = await fetch(origin + '/api/projects/studio-demo/media/renders/sample.mp4', { headers: { cookie, range: 'bytes=2-5' } });
    assert.equal(rangeRes.status, 206);
    assert.equal(await rangeRes.text(), '2345');

    const escapeRes = await fetch(origin + '/api/projects/studio-demo/media/..%2F..%2Fpackage.json', { headers: { cookie } });
    assert.ok(escapeRes.status === 400 || escapeRes.status === 403 || escapeRes.status === 404);

    // Providers (7 slots, zero secret echo)
    const initial = await (await fetch(origin + '/api/providers', { headers: { authorization: 'Bearer ' + token } })).json();
    assert.equal(initial.slots.length, 7);

    const updatedText = await (await fetch(origin + '/api/providers', {
      method: 'PUT',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({
        slots: {
          llm: { provider: 'openai-compatible', baseUrl: mockUrl, model: 'mock-director-1', apiKey: 'saved-llm-secret' },
          'video-gen': { provider: 'custom', enabled: true, baseUrl: 'http://127.0.0.1:9001/video', apiKey: 'ui-secret-value' }
        }
      })
    })).text();
    assert.ok(!updatedText.includes('ui-secret-value'));
    assert.ok(!updatedText.includes('saved-llm-secret'));

    const modelsDisc = await (await fetch(origin + '/api/chat/models', { headers: { authorization: 'Bearer ' + token } })).json();
    assert.equal(modelsDisc.models[0].id, 'mock-director-1');

    // Optional audio models catalog: Kokoro-82M only by default + custom PC file upload/import
    const modelsJson = await (await fetch(origin + '/api/models', { headers: { authorization: 'Bearer ' + token } })).json();
    assert.equal(modelsJson.models.length, 1);
    assert.equal(modelsJson.models[0].id, 'kokoro-82m-filmcraft');
    assert.equal(modelsJson.models[0].installedByDefault, false);

    // Progress endpoint enforces auth and returns idle snapshot before install
    assert.equal((await fetch(origin + '/api/models/kokoro-82m-filmcraft/progress')).status, 401);
    const progJson = await (await fetch(origin + '/api/models/kokoro-82m-filmcraft/progress', { headers: { authorization: 'Bearer ' + token } })).json();
    assert.equal(progJson.id, 'kokoro-82m-filmcraft');
    assert.equal(progJson.active, false);
    assert.equal(progJson.phase, 'idle');

    // Unauthenticated upload must be rejected
    const unauthUpload = await fetch(origin + '/api/models/upload?filename=test.onnx', { method: 'POST', body: Buffer.from('abc') });
    assert.equal(unauthUpload.status, 401);

    // Raw binary upload from PC
    const uploadRes = await fetch(origin + '/api/models/upload?id=rt-upload&name=RT+Upload&filename=voice.onnx&category=voice', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/octet-stream' },
      body: Buffer.from('mock-onnx-upload-bytes')
    });
    assert.equal(uploadRes.status, 201);
    const uploadJson = await uploadRes.json();
    assert.equal(uploadJson.uploaded.id, 'rt-upload');
    assert.ok(uploadJson.models.find(m => m.id === 'rt-upload' && m.installed === true));

    // Local file import from PC
    const localSrc = path.join(cfgDir, '..', path.basename(modelsDir) + '-sample.bin');
    await writeFile(localSrc, Buffer.from('mock-local-file-bytes'));
    try {
      const importRes = await fetch(origin + '/api/models/import-file', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'rt-local', name: 'RT Local', category: 'voice', filePath: localSrc })
      });
      assert.equal(importRes.status, 201);
      const importJson = await importRes.json();
      assert.equal(importJson.imported.id, 'rt-local');
      assert.ok(importJson.models.find(m => m.id === 'rt-local' && m.installed === true));
    } finally {
      await rm(localSrc, { force: true }).catch(() => {});
    }

    // Clean up custom uploaded/imported test entries
    assert.equal((await fetch(origin + '/api/models/rt-upload?entry=true', { method: 'DELETE', headers: { authorization: 'Bearer ' + token } })).status, 200);
    assert.equal((await fetch(origin + '/api/models/rt-local?entry=true', { method: 'DELETE', headers: { authorization: 'Bearer ' + token } })).status, 200);

    // Agent harness E2E: NDJSON stream -> awaiting-approval -> approve -> complete
    const cmds = await (await fetch(origin + '/api/chat/commands', { headers: { authorization: 'Bearer ' + token } })).json();
    assert.ok(cmds.commands.some(c => c.name === 'doctor'));

    const createdSess = await (await fetch(origin + '/api/chat/sessions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'build', permissionMode: 'ask', projectId: 'studio-demo' })
    })).json();
    const sid = createdSess.session.id;

    const msgStream = await (await fetch(origin + '/api/chat/sessions/' + sid + '/message', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ message: 'Create a gradient background' })
    })).text();
    const lines1 = msgStream.trim().split('\n').map(l => JSON.parse(l));
    const snap1 = lines1.find(l => l.type === 'snapshot');
    assert.equal(snap1.status, 'awaiting-approval');
    assert.ok(lines1.some(l => l.type === 'assistant.reasoning.status' && l.schemaVersion === '1.0.0' && Number.isInteger(l.seq)));
    assert.ok(!lines1.some(l => l.type === 'reasoning_delta'), 'raw chain-of-thought deltas must not stream by default');
    assert.ok(!msgStream.includes('Need to inspect project.'), 'raw reasoning text must not leak in stream');
    const replayRes = await (await fetch(origin + '/api/chat/sessions/' + sid + '/events?since=1', { headers: { authorization: 'Bearer ' + token } })).json();
    assert.ok(replayRes.events.length > 0 && replayRes.events.every(e => e.seq > 1));
    assert.equal(snap1.pendingApproval.toolName, 'generate_gradient_image');

    const approveStream = await (await fetch(origin + '/api/chat/sessions/' + sid + '/approve', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ approvalId: snap1.pendingApproval.approvalId, decision: 'allow', allowScope: 'session', args: snap1.pendingApproval.args })
    })).text();
    const lines2 = approveStream.trim().split('\n').map(l => JSON.parse(l));
    const snap2 = lines2.find(l => l.type === 'snapshot');
    assert.equal(snap2.status, 'completed');
    assert.match(snap2.session.messages.at(-1).content, /Gradient generated cleanly/);
    assert.ok(snap2.session.sessionPermissions.includes('generate_gradient_image'));

    // Ensure chat override to a different provider/baseUrl NEVER leaks saved apiKey
    const overrideRes = await fetch(origin + '/api/chat/sessions/' + sid + '/message', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'test override', provider: 'custom', baseUrl: 'http://127.0.0.1:1/never' })
    });
    assert.equal(overrideRes.status, 400);
    assert.equal(leakedHeader, null);
    assert.ok(mockCalls >= 3);

    const forked = await fetch(origin + '/api/chat/sessions/' + sid + '/fork', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(forked.status, 201);

    // ---- P0 regression: project PUT concurrency, validation, and atomic backup ----
    const auth = { authorization: 'Bearer ' + token };
    const authJson = { ...auth, 'content-type': 'application/json' };
    const putProject = (id, payload) => fetch(origin + '/api/projects/' + id, { method: 'PUT', headers: authJson, body: JSON.stringify(payload) });

    const projV1 = (await (await fetch(origin + '/api/projects/studio-demo', { headers: auth })).json()).project;
    assert.equal(projV1.project.revision, 1);
    const projV2 = structuredClone(projV1);
    projV2.project.revision = 2;
    projV2.project.name = 'Studio Demo v2';
    const putOk = await putProject('studio-demo', { project: projV2, expectedRevision: 1 });
    assert.equal(putOk.status, 200);
    assert.equal((await putOk.json()).revision, 2);
    const backup = JSON.parse(await readFile(path.join(projectsDir, 'studio-demo', 'project.json.bak'), 'utf8'));
    assert.equal(backup.project.name, 'Studio Demo');
    const stalePut = await putProject('studio-demo', { project: projV2, expectedRevision: 1 });
    assert.equal(stalePut.status, 409);
    const staleBody = await stalePut.json();
    assert.equal(staleBody.currentRevision, 2);
    assert.match(staleBody.error, /Revision conflict/);
    const olderPut = await putProject('studio-demo', { project: projV1 });
    assert.equal(olderPut.status, 409);
    assert.match((await olderPut.json()).error, /older than the on-disk/);
    const mismatchProject = structuredClone(projV2);
    mismatchProject.project.id = 'someone-else';
    assert.equal((await putProject('studio-demo', { project: mismatchProject, expectedRevision: 2 })).status, 400);
    const invalidProject = structuredClone(projV2);
    invalidProject.scenes = 'not-an-array';
    const invalidPut = await putProject('studio-demo', { project: invalidProject, expectedRevision: 2 });
    assert.equal(invalidPut.status, 422);
    const invalidPutBody = await invalidPut.json();
    assert.equal(invalidPutBody.saved, false);
    assert.equal(invalidPutBody.validation.valid, false);
    assert.equal((await putProject('ghost-project', { project: { project: { id: 'ghost-project' } }, expectedRevision: 1 })).status, 404);
    const afterPut = (await (await fetch(origin + '/api/projects/studio-demo', { headers: auth })).json()).project;
    assert.equal(afterPut.project.revision, 2);
    assert.equal(afterPut.project.name, 'Studio Demo v2');
    // Re-saving with unchanged revision bumps monotonically so stale peers get 409.
    const sameRevPut = await putProject('studio-demo', { project: projV2, expectedRevision: 2 });
    assert.equal(sameRevPut.status, 200);
    assert.equal((await sameRevPut.json()).revision, 3);
    const latePeerPut = await putProject('studio-demo', { project: projV2, expectedRevision: 2 });
    assert.equal(latePeerPut.status, 409);
    assert.equal((await latePeerPut.json()).currentRevision, 3);

    // Blank starter projects created through POST /api/projects must validate cleanly.
    const freshProj = await fetch(origin + '/api/projects', {
      method: 'POST', headers: authJson,
      body: JSON.stringify({ id: 'fresh-starter', name: 'Fresh Starter', templateId: 'blank' })
    });
    assert.equal(freshProj.status, 201);
    const freshBody = await freshProj.json();
    assert.equal(freshBody.validation.valid, true, 'starter project must validate: ' + JSON.stringify(freshBody.validation.issues.slice(0, 3)));

    // ---- P0 regression: media suffix/open ranges and 416 handling ----
    const suffixRange = await fetch(origin + '/api/projects/studio-demo/media/renders/sample.mp4', { headers: { cookie, range: 'bytes=-4' } });
    assert.equal(suffixRange.status, 206);
    assert.equal(suffixRange.headers.get('content-range'), 'bytes 12-15/16');
    assert.equal(await suffixRange.text(), 'CDEF');
    const openRange = await fetch(origin + '/api/projects/studio-demo/media/renders/sample.mp4', { headers: { cookie, range: 'bytes=10-' } });
    assert.equal(openRange.status, 206);
    assert.equal(await openRange.text(), 'ABCDEF');
    const badRange = await fetch(origin + '/api/projects/studio-demo/media/renders/sample.mp4', { headers: { cookie, range: 'bytes=99-' } });
    assert.equal(badRange.status, 416);
    assert.equal(badRange.headers.get('content-range'), 'bytes */16');
    assert.equal(await badRange.text(), '');

    // ---- P0 regression: overview brand color sanitization ----
    await mkdir(path.join(projectsDir, 'brand-check'), { recursive: true });
    await writeFile(path.join(projectsDir, 'brand-check', 'project.json'), JSON.stringify({
      project: { id: 'brand-check', name: 'Brand Check' },
      brand: { colors: { primary: '#38bdf8', text: ' #aabbcc ', accent: 'rgb(1,2,3)', evil: '#ffffff', background: 'url(javascript:alert(1))' } }
    }));
    const overview = await (await fetch(origin + '/api/overview', { headers: auth })).json();
    const brandEntry = overview.projects.find(p => p.id === 'brand-check');
    assert.ok(brandEntry);
    assert.deepEqual(brandEntry.brandColors, { primary: '#38bdf8', text: '#aabbcc' });

    // ---- P0 regression: method/route guards and session reference validation ----
    assert.equal((await fetch(origin + '/api/validate', { headers: auth })).status, 404);
    assert.equal((await fetch(origin + '/api/qa', { headers: auth })).status, 404);
    assert.equal((await fetch(origin + '/api/chat/sessions/session-does-not-exist', { headers: auth })).status, 404);
    assert.equal((await fetch(origin + '/api/chat/sessions', { method: 'POST', headers: authJson, body: JSON.stringify({ projectId: '../evil' }) })).status, 400);
    assert.equal((await fetch(origin + '/api/chat/sessions', { method: 'POST', headers: authJson, body: JSON.stringify({ projectId: 'missing-project' }) })).status, 400);
    assert.equal((await fetch(origin + '/api/chat/sessions/' + sid, { method: 'PATCH', headers: authJson, body: JSON.stringify({ projectId: '../evil' }) })).status, 400);
    assert.equal((await fetch(origin + '/api/chat/sessions/session-does-not-exist', { method: 'PATCH', headers: authJson, body: JSON.stringify({ title: 'nope' }) })).status, 404);
    const renamed = await fetch(origin + '/api/chat/sessions/' + sid, { method: 'PATCH', headers: authJson, body: JSON.stringify({ title: '  Renamed thread  ' }) });
    assert.equal(renamed.status, 200);
    assert.equal((await renamed.json()).session.title, 'Renamed thread');

    // ---- P0 regression: UTF-8 JSON body split mid-codepoint across chunks ----
    const multiPayload = JSON.stringify({ project: { note: '中文🎬 multibyte payload '.repeat(40) } });
    const enc = new TextEncoder();
    const allBytes = enc.encode(multiPayload);
    const emoji = enc.encode('🎬');
    let emojiAt = -1;
    outer: for (let i = 0; i <= allBytes.length - emoji.length; i++) {
      for (let j = 0; j < emoji.length; j++) if (allBytes[i + j] !== emoji[j]) continue outer;
      emojiAt = i;
      break;
    }
    assert.ok(emojiAt > 0);
    const cut = emojiAt + 2; // split inside the 4-byte emoji
    const parts = [allBytes.slice(0, cut), allBytes.slice(cut)];
    let partIdx = 0;
    const multiRes = await fetch(origin + '/api/validate', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      duplex: 'half',
      body: new ReadableStream({
        async pull(controller) {
          if (partIdx >= parts.length) { controller.close(); return; }
          controller.enqueue(parts[partIdx++]);
          await new Promise(resolve => setTimeout(resolve, 20));
        }
      })
    });
    assert.equal(multiRes.status, 200);
    assert.equal((await multiRes.json()).valid, false);

    // ---- P0 regression: turn concurrency, cancellation snapshot, disconnect abort, and failure snapshot ----
    const newSess = async () => {
      const res = await fetch(origin + '/api/chat/sessions', { method: 'POST', headers: authJson, body: JSON.stringify({ mode: 'build', permissionMode: 'ask', projectId: 'studio-demo' }) });
      assert.equal(res.status, 201);
      return (await res.json()).session;
    };
    const readUntil = async (reader, decoder, initial, needle, label) => {
      let text = initial;
      while (!text.includes(needle)) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for ' + label)), 5000))
        ]);
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
      assert.ok(text.includes(needle), 'expected stream to contain ' + needle);
      return text;
    };

    const slowSess = await newSess();
    const slowRes = await fetch(origin + '/api/chat/sessions/' + slowSess.id + '/message', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ message: 'slow-test first turn' })
    });
    assert.equal(slowRes.status, 200);
    const slowReader = slowRes.body.getReader();
    const slowDecoder = new TextDecoder();
    let slowText = await readUntil(slowReader, slowDecoder, '', '"assistant_delta"', 'slow assistant delta');
    assert.match(slowText, /"type":"turn_ack"/);
    assert.match(slowText, /Working on it/);

    const busyMsg = await fetch(origin + '/api/chat/sessions/' + slowSess.id + '/message', { method: 'POST', headers: authJson, body: JSON.stringify({ message: 'second while busy' }) });
    assert.equal(busyMsg.status, 409);
    assert.match((await busyMsg.json()).error, /already running/);
    const busyPatch = await fetch(origin + '/api/chat/sessions/' + slowSess.id, { method: 'PATCH', headers: authJson, body: JSON.stringify({ projectId: 'studio-demo' }) });
    assert.equal(busyPatch.status, 409);
    assert.match((await busyPatch.json()).error, /Cannot modify session/);
    const busyTitlePatch = await fetch(origin + '/api/chat/sessions/' + slowSess.id, { method: 'PATCH', headers: authJson, body: JSON.stringify({ title: 'Race title' }) });
    assert.equal(busyTitlePatch.status, 409);
    const busyDelete = await fetch(origin + '/api/chat/sessions/' + slowSess.id, { method: 'DELETE', headers: auth });
    assert.equal(busyDelete.status, 409);

    const cancelRes = await fetch(origin + '/api/chat/sessions/' + slowSess.id + '/cancel', { method: 'POST', headers: auth });
    assert.equal(cancelRes.status, 200);
    assert.deepEqual(await cancelRes.json(), { ok: true, cancelled: true });
    while (true) {
      const chunk = await slowReader.read();
      if (chunk.done) break;
      slowText += slowDecoder.decode(chunk.value, { stream: true });
    }
    slowText += slowDecoder.decode();
    const slowLines = slowText.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.ok(slowLines.some(l => l.type === 'assistant_delta' && /Working on it/.test(l.delta)));
    assert.equal(slowLines.some(l => l.type === 'error'), false, 'user cancellation must not emit an error event');
    const cancelSnap = slowLines.find(l => l.type === 'snapshot');
    assert.equal(cancelSnap.status, 'cancelled');
    assert.equal(cancelSnap.error, undefined);
    assert.equal(cancelSnap.pendingApproval, null);
    assert.ok(cancelSnap.session.messages.some(m => m.role === 'user' && m.content === 'slow-test first turn'));
    assert.equal(cancelSnap.session.messages.some(m => m.role === 'assistant'), false, 'partial assistant output is not persisted on cancellation');
    const idleCancel = await (await fetch(origin + '/api/chat/sessions/' + slowSess.id + '/cancel', { method: 'POST', headers: auth })).json();
    assert.deepEqual(idleCancel, { ok: true, cancelled: false });

    // Client disconnect aborts the in-flight upstream request and releases the turn lock.
    const discSess = await newSess();
    const discAbort = new AbortController();
    const discRes = await fetch(origin + '/api/chat/sessions/' + discSess.id + '/message', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ message: 'slow-test disconnect me' }),
      signal: discAbort.signal
    });
    assert.equal(discRes.status, 200);
    const discReader = discRes.body.getReader();
    const discDecoder = new TextDecoder();
    await readUntil(discReader, discDecoder, '', '"assistant_delta"', 'disconnect stream delta');
    const abortsBefore = slowAborts;
    discAbort.abort();
    const waitUntil = async (check, timeoutMs, label) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await check()) return;
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      throw new Error('Timed out waiting for ' + label);
    };
    await waitUntil(() => slowAborts > abortsBefore, 4000, 'upstream abort after client disconnect');
    await waitUntil(async () => {
      const status = await (await fetch(origin + '/api/chat/sessions/' + discSess.id + '/cancel', { method: 'POST', headers: auth })).json();
      return status.cancelled === false;
    }, 4000, 'turn controller release after client disconnect');
    const storedDisc = (await (await fetch(origin + '/api/chat/sessions/' + discSess.id, { headers: auth })).json()).session;
    assert.ok(storedDisc.messages.some(m => m.role === 'user' && m.content === 'slow-test disconnect me'));

    // Mid-stream upstream failure emits an error event plus a failed snapshot carrying the session.
    const failSess = await newSess();
    const failRes = await fetch(origin + '/api/chat/sessions/' + failSess.id + '/message', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ message: 'fail-test please' })
    });
    assert.equal(failRes.status, 200);
    const failLines = (await failRes.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.ok(failLines.some(l => l.type === 'assistant_delta' && /Partial answer/.test(l.delta)));
    assert.ok(failLines.some(l => l.type === 'error' && typeof l.error === 'string' && l.error.length > 0));
    const failSnap = failLines.find(l => l.type === 'snapshot');
    assert.equal(failSnap.status, 'failed');
    assert.ok(typeof failSnap.error === 'string' && failSnap.error.length > 0);

    // ---- Settings info endpoint returns safe metadata without leaking secrets ----
    const infoRes = await fetch(origin + '/api/settings/info', { headers: auth });
    assert.equal(infoRes.status, 200);
    const infoText = await infoRes.text();
    assert.equal(infoText.includes(token), false, 'settings/info must never echo runtime token');
    assert.equal(infoText.includes('test-key'), false, 'settings/info must never echo provider secrets');
    const info = JSON.parse(infoText);
    assert.equal(info.host, '127.0.0.1');
    assert.ok(info.paths?.projectsRoot && info.paths?.configDir && info.paths?.modelsDir && info.paths?.sessionsDir);
    assert.ok(Array.isArray(info.mcpServers) && info.mcpServers.length === 1);
    assert.equal(info.mcpServers[0].transport, 'http');
    assert.equal(info.mcpEndpoint, origin + '/mcp');
    assert.equal(info.policies?.craftOnlyStack, true);
    assert.equal(info.policies?.maxRenderWorkersDefault, 1);
    assert.ok(Array.isArray(info.slashCommands) && info.slashCommands.length > 0);
    assert.ok(info.mcpClients?.claude && info.mcpClients?.codex && info.mcpClients?.opencode);
    assert.equal(info.mcpClients.claude.includes('index.mjs'), false);
    assert.equal(info.mcpClients.claude.includes(token), false);
    assert.ok(failSnap.session.messages.some(m => m.role === 'user' && m.content === 'fail-test please'));

    // ---- Project PATCH, duplicate, and DELETE ----
    const patched = await fetch(origin + '/api/projects/fresh-starter', {
      method: 'PATCH', headers: authJson,
      body: JSON.stringify({ name: 'Renamed Starter', objective: 'Ship clean.', width: 1080, height: 1920, fps: 24, brandColors: { accent: '#00ff88', background: 'javascript:bad' } })
    });
    assert.equal(patched.status, 200);
    const patchedJson = await patched.json();
    assert.equal(patchedJson.project.project.name, 'Renamed Starter');
    assert.equal(patchedJson.project.project.canvas.width, 1080);
    assert.equal(patchedJson.project.project.canvas.height, 1920);
    assert.equal(patchedJson.project.brand.colors.accent, '#00ff88');
    assert.equal(patchedJson.project.brand.colors.background, '#0b0e12');

    const dupRes = await fetch(origin + '/api/projects/fresh-starter/duplicate', {
      method: 'POST', headers: authJson, body: JSON.stringify({ newId: 'fresh-starter-copy' })
    });
    assert.equal(dupRes.status, 201);
    const dupJson = await dupRes.json();
    assert.equal(dupJson.project.project.id, 'fresh-starter-copy');
    assert.equal(dupJson.project.project.revision, 1);

    const dupConflict = await fetch(origin + '/api/projects/fresh-starter/duplicate', {
      method: 'POST', headers: authJson, body: JSON.stringify({ newId: 'fresh-starter-copy' })
    });
    assert.equal(dupConflict.status, 409);

    const delProj = await fetch(origin + '/api/projects/fresh-starter-copy', { method: 'DELETE', headers: auth });
    assert.equal(delProj.status, 200);
    assert.equal((await fetch(origin + '/api/projects/fresh-starter-copy', { headers: auth })).status, 404);

    // ---- Skills CRUD ----
    const skCreate = await fetch(origin + '/api/skills', {
      method: 'POST', headers: authJson,
      body: JSON.stringify({ id: 'pacing-rules', name: 'Pacing Rules', description: 'Keep cuts snappy.', body: '# Pacing\nUse 2-4s shots.' })
    });
    assert.equal(skCreate.status, 201);
    const skGet = await (await fetch(origin + '/api/skills/pacing-rules', { headers: auth })).json();
    assert.equal(skGet.skill.name, 'Pacing Rules');
    const skPut = await fetch(origin + '/api/skills/pacing-rules', {
      method: 'PUT', headers: authJson,
      body: JSON.stringify({ description: 'Updated pacing.', body: '# Pacing\nUse 1-3s shots.' })
    });
    assert.equal(skPut.status, 200);
    assert.match((await skPut.json()).skill.body, /1-3s shots/);
    const skDel = await fetch(origin + '/api/skills/pacing-rules', { method: 'DELETE', headers: auth });
    assert.equal(skDel.status, 200);
    assert.equal((await fetch(origin + '/api/skills', { headers: auth })).status, 200);

    // ---- MCP Hub CRUD & client configs ----
    const mcpList = await (await fetch(origin + '/api/mcp/servers', { headers: auth })).json();
    assert.ok(mcpList.servers.some(s => s.id === 'motion-studio-effectcraft'));
    assert.ok(mcpList.servers.some(s => s.id === 'motion-studio-filmcraft'));
    const mcpAdd = await fetch(origin + '/api/mcp/servers', {
      method: 'POST', headers: authJson,
      body: JSON.stringify({ id: 'ext-demo', name: 'External Demo', transport: 'http', url: 'https://mcp.example.test/mcp', authToken: 'secret-mcp-tok' })
    });
    assert.equal(mcpAdd.status, 201);
    const mcpAddText = await mcpAdd.text();
    assert.equal(mcpAddText.includes('secret-mcp-tok'), false, 'MCP API must never echo bearer tokens');
    const mcpDel = await fetch(origin + '/api/mcp/servers/ext-demo', { method: 'DELETE', headers: auth });
    assert.equal(mcpDel.status, 200);
    const clientCfgs = await (await fetch(origin + '/api/mcp/client-configs', { headers: auth })).json();
    assert.equal(clientCfgs.endpoint, origin + '/mcp');
    assert.equal(clientCfgs.authEnvVar, 'MOTION_STUDIO_MCP_TOKEN');
    assert.ok(clientCfgs.clients?.claude && clientCfgs.clients?.codex && clientCfgs.clients?.cursor && clientCfgs.clients?.opencode);
    for (const text of Object.values(clientCfgs.clients)) {
      assert.equal(text.includes(origin + '/mcp'), true);
      assert.equal(text.includes('index.mjs'), false, 'Client config must be URL-only with no file locations');
      assert.equal(text.includes(token), false, 'Client config must never embed the live token');
    }

    // ---- Stateless Streamable HTTP /mcp endpoint + scoped MCP_ACCESS_TOKEN ----
    const unauthMcp = await fetch(origin + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(unauthMcp.status, 401);
    const getMcp = await fetch(origin + '/mcp', { method: 'GET', headers: auth });
    assert.equal(getMcp.status, 405);

    const reveal1 = await (await fetch(origin + '/api/mcp/token/reveal', { method: 'POST', headers: authJson, body: '{}' })).json();
    assert.ok(typeof reveal1.token === 'string' && reveal1.token.length >= 64);
    assert.notEqual(reveal1.token, token);
    assert.equal(reveal1.envVar, 'MOTION_STUDIO_MCP_TOKEN');
    // Scoped token MUST be rejected by all /api/* admin routes.
    const scopedHeaders = { authorization: 'Bearer ' + reveal1.token };
    assert.equal((await fetch(origin + '/api/providers', { headers: scopedHeaders })).status, 401);
    assert.equal((await fetch(origin + '/api/settings/info', { headers: scopedHeaders })).status, 401);
    assert.equal((await fetch(origin + '/api/mcp/token/reveal', { method: 'POST', headers: scopedHeaders })).status, 401);
    // Client configs must never embed either token.
    for (const text of Object.values(clientCfgs.clients)) {
      assert.equal(text.includes(reveal1.token), false, 'Client config must never embed MCP_ACCESS_TOKEN');
    }

    const mcpClient = new Client({ name: 'runtime-test-client', version: '1.0.0' });
    const httpTransport = new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + reveal1.token } }
    });
    try {
      await mcpClient.connect(httpTransport);
      const listed = await mcpClient.listTools();
      assert.ok(listed.tools.length >= 56, `Expected >= 56 tools over HTTP /mcp, got ${listed.tools.length}`);
      const listRes = await mcpClient.callTool({ name: 'video.list_projects', arguments: {} });
      const parsedList = JSON.parse(listRes.content[0].text);
      assert.ok(parsedList.projects.some(p => p.id === 'fresh-starter'));
      assert.equal(parsedList.projectsRoot, undefined, 'video.list_projects should not expose filesystem root');
    } finally {
      await mcpClient.close().catch(() => {});
    }

    // Rotate immediately invalidates old scoped token without breaking admin token.
    const rotateText = await (await fetch(origin + '/api/mcp/token/rotate', { method: 'POST', headers: authJson, body: '{}' })).text();
    const rotateJson = JSON.parse(rotateText);
    assert.equal(rotateJson.ok, true);
    assert.equal(rotateJson.token, undefined, 'rotate must not echo the new token');
    assert.equal((await fetch(origin + '/mcp', { method: 'POST', headers: { ...scopedHeaders, 'content-type': 'application/json' }, body: '{}' })).status, 401);
    const reveal2 = await (await fetch(origin + '/api/mcp/token/reveal', { method: 'POST', headers: authJson, body: '{}' })).json();
    assert.notEqual(reveal2.token, reveal1.token);
    assert.equal((await fetch(origin + '/health')).status, 200);

    // ---- Multi-provider profiles CRUD across llm, image-gen, video-gen ----
    const addImg1 = await fetch(origin + '/api/providers/image-gen/entries', {
      method: 'POST', headers: authJson,
      body: JSON.stringify({ id: 'img-a', label: 'Img A', provider: 'openrouter', enabled: true, baseUrl: 'https://openrouter.ai/api/v1', model: 'm-a', apiKey: 'img-secret-a', activate: true })
    });
    assert.equal(addImg1.status, 201);
    const addImg2Text = await (await fetch(origin + '/api/providers/image-gen/entries', {
      method: 'POST', headers: authJson,
      body: JSON.stringify({ id: 'img-b', label: 'Img B', provider: 'custom', enabled: true, baseUrl: 'https://img-b.example.com/v1', model: 'm-b', apiKey: 'img-secret-b', activate: false })
    })).text();
    assert.equal(addImg2Text.includes('img-secret-b'), false);
    const addImg2Json = JSON.parse(addImg2Text);
    const imgSlot = addImg2Json.slots.find(s => s.id === 'image-gen');
    assert.equal(imgSlot.entries.length, 2);
    assert.equal(imgSlot.activeEntryId, 'img-a');

    const testImgB = await (await fetch(origin + '/api/providers/image-gen/entries/img-b/test', { method: 'POST', headers: authJson, body: '{}' })).json();
    assert.equal(testImgB.ok, true);
    assert.equal(testImgB.entryId, 'img-b');
    assert.equal(testImgB.hasCredentials, true);

    const actImgB = await (await fetch(origin + '/api/providers/image-gen/entries/img-b/activate', { method: 'POST', headers: authJson, body: '{}' })).json();
    assert.equal(actImgB.slots.find(s => s.id === 'image-gen').activeEntryId, 'img-b');

    const putImgB = await (await fetch(origin + '/api/providers/image-gen/entries/img-b', {
      method: 'PUT', headers: authJson, body: JSON.stringify({ label: 'Img B Renamed', model: 'm-b-2' })
    })).json();
    assert.equal(putImgB.slots.find(s => s.id === 'image-gen').model, 'm-b-2');

    const clearImgB = await (await fetch(origin + '/api/providers/image-gen/entries/img-b/secret?kind=all', { method: 'DELETE', headers: auth })).json();
    const imgBEntry = clearImgB.slots.find(s => s.id === 'image-gen').entries.find(e => e.id === 'img-b');
    assert.equal(imgBEntry.hasApiKey, false);

    const delImgB = await (await fetch(origin + '/api/providers/image-gen/entries/img-b', { method: 'DELETE', headers: auth })).json();
    assert.equal(delImgB.slots.find(s => s.id === 'image-gen').activeEntryId, 'img-a');

    const addVid = await fetch(origin + '/api/providers/video-gen/entries', {
      method: 'POST', headers: authJson,
      body: JSON.stringify({ id: 'vid-alt', label: 'Alt Video', provider: 'custom', enabled: true, baseUrl: 'https://video.example.com/v1', apiKey: 'vid-secret-x', activate: false })
    });
    assert.equal(addVid.status, 201);
    const addLlm = await fetch(origin + '/api/providers/llm/entries', {
      method: 'POST', headers: authJson,
      body: JSON.stringify({ id: 'llm-alt', label: 'Alt LLM', provider: 'openai-compatible', baseUrl: mockUrl, model: 'mock-director-1', apiKey: 'llm-secret-alt', activate: false })
    });
    assert.equal(addLlm.status, 201);
    const testLlmAlt = await (await fetch(origin + '/api/providers/llm/entries/llm-alt/test', { method: 'POST', headers: authJson, body: '{}' })).json();
    assert.equal(testLlmAlt.ok, true);
    assert.equal(testLlmAlt.modelCount, 2);

    // ---- Port fallback when MOTION_STUDIO_PORT_FALLBACK=1 and port is occupied ----
    const fbChild = spawn(process.execPath, [entry], {
      env: { ...process.env, MOTION_STUDIO_PORT: String(port), MOTION_STUDIO_PORT_FALLBACK: '1', MOTION_STUDIO_TOKEN: token, MOTION_STUDIO_CONFIG_DIR: cfgDir },
      shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    try {
      const fbOrigin = await waitForReady(fbChild);
      assert.notEqual(fbOrigin, origin, 'Fallback must bind a different free port when requested port is busy');
    } finally {
      fbChild.kill();
      await once(fbChild, 'exit').catch(() => {});
    }

    // ---- Model fetch across slots (saved entry, image modality filter, unsaved URL safety, 404 handling) ----
    const fetchLlmModels = await (await fetch(origin + '/api/providers/llm/entries/llm-alt/models', { headers: auth })).json();
    assert.equal(fetchLlmModels.ok, true);
    assert.equal(fetchLlmModels.models.length, 2);
    const fetchImgModels = await (await fetch(origin + '/api/providers/image-gen/models', {
      method: 'POST', headers: authJson, body: JSON.stringify({ provider: 'openrouter', baseUrl: mockUrl, authMode: 'none' })
    })).json();
    assert.equal(fetchImgModels.ok, true);
    assert.deepEqual(fetchImgModels.models.map(m => m.id), ['mock-image-1']);
    const fetchMissing = await (await fetch(origin + '/api/providers/audio/models', {
      method: 'POST', headers: authJson, body: JSON.stringify({ provider: 'fish-audio', baseUrl: mockUrl + '/missing', authMode: 'none' })
    })).json();
    assert.equal(fetchMissing.ok, false);
    assert.match(fetchMissing.warning || '', /does not expose a standard \/models endpoint/i);

    leakedHeader = null;
    const fetchDiffHost = await (await fetch(origin + '/api/providers/llm/models', {
      method: 'POST', headers: authJson, body: JSON.stringify({ entryId: 'llm-alt', provider: 'openai-compatible', baseUrl: mockUrl + '/other-host' })
    })).json();
    assert.equal(fetchDiffHost.ok, true);
    assert.equal(leakedHeader, null, 'Stored API key must never be sent to a different typed baseUrl');

    // ---- Phase 1: Ed25519 human-signed approvals, SQLite op log, SSE stream, and Craft session controls ----
    const pubKeyRes = await (await fetch(origin + '/api/approvals/public-key', { headers: auth })).json();
    assert.equal(pubKeyRes.algorithm, 'ed25519');
    assert.match(pubKeyRes.publicKeyPem, /BEGIN PUBLIC KEY/);
    assert.equal(JSON.stringify(pubKeyRes).includes('PRIVATE KEY'), false, 'private key must never leave server.mjs');

    const unauthIssue = await fetch(origin + '/api/approvals/issue', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'studio-demo', runId: 'r1', app: 'effectcraft', toolName: 'batch', args: {} })
    });
    assert.equal(unauthIssue.status, 401);

    const issuedRes = await fetch(origin + '/api/approvals/issue', {
      method: 'POST', headers: authJson,
      body: JSON.stringify({ projectId: 'studio-demo', runId: 'r1', app: 'effectcraft', toolName: 'batch', args: { atomic: true, label: 'Test', steps: [{ command: 'layer.newNull', params: {} }] }, approvedBy: 'producer' })
    });
    assert.equal(issuedRes.status, 201);
    const issued = await issuedRes.json();
    assert.equal(issued.approval.v, 2);
    assert.equal(issued.approval.issuedBy, 'human-ui');
    assert.match(issued.approval.signature, /^[a-f0-9]{128}$/);

    // Pause / resume and verify SSE snapshot delivers session state
    const pauseRes = await fetch(origin + '/api/craft/sessions/studio-demo/effectcraft/pause', { method: 'POST', headers: authJson, body: '{}' });
    assert.equal(pauseRes.status, 200);
    assert.equal((await pauseRes.json()).session.paused, true);

    const sseCtrl = new AbortController();
    const sseRes = await fetch(origin + '/api/op-log/stream?projectId=studio-demo', {
      headers: { ...auth, accept: 'text/event-stream' },
      signal: sseCtrl.signal
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const firstChunk = new TextDecoder().decode((await reader.read()).value || new Uint8Array());
    sseCtrl.abort();
    assert.match(firstChunk, /event: snapshot/);
    assert.match(firstChunk, /"paused":true/);

    const resumeRes = await fetch(origin + '/api/craft/sessions/studio-demo/effectcraft/resume', { method: 'POST', headers: authJson, body: '{}' });
    assert.equal(resumeRes.status, 200);
    assert.equal((await resumeRes.json()).session.paused, false);
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => {});
    mockLlm.close();
    await rm(cfgDir, { recursive: true, force: true });
    await rm(modelsDir, { recursive: true, force: true });
    await rm(sessionsDir, { recursive: true, force: true });
    await rm(projectsDir, { recursive: true, force: true });
    await rm(skillsDir, { recursive: true, force: true });
  }
});
