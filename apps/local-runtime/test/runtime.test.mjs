import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';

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
    const timeout = setTimeout(() => reject(new Error('Local runtime did not become ready. Output: ' + output)), 7000);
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
    assert.equal(tooLarge.status, 400);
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

  let mockCalls = 0;
  let leakedHeader = null;
  const mockLlm = createHttpServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    if (req.headers.authorization && body._probeOverride) leakedHeader = req.headers.authorization;
    mockCalls += 1;

    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'mock-director-1' }] }));
    }
    const msgs = body.messages || [];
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
      MOTION_STUDIO_PROJECTS_DIR: projectsDir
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

    // Optional audio models catalog
    const modelsJson = await (await fetch(origin + '/api/models', { headers: { authorization: 'Bearer ' + token } })).json();
    assert.equal(modelsJson.models.find(m => m.id === 'kokoro-82m-filmcraft').installedByDefault, false);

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
    assert.ok(lines1.some(l => l.type === 'reasoning_delta'));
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
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => {});
    mockLlm.close();
    await rm(cfgDir, { recursive: true, force: true });
    await rm(modelsDir, { recursive: true, force: true });
    await rm(sessionsDir, { recursive: true, force: true });
    await rm(projectsDir, { recursive: true, force: true });
  }
});
