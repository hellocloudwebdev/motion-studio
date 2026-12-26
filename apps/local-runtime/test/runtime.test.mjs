import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import http from 'node:http';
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
    const timeout = setTimeout(() => reject(new Error('Local runtime did not become ready. Output: ' + output)), 5000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('listening on http://127.0.0.1:')) { clearTimeout(timeout); resolve(); }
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

test('local runtime binds to loopback and authenticates actual API requests', async () => {
  const port = await freePort(), token = 'local-runtime-test-token-0123456789abcdef';
  const child = spawn(process.execPath, [entry], { env: { ...process.env, MOTION_STUDIO_PORT: String(port), MOTION_STUDIO_TOKEN: token }, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await waitForReady(child);
    const origin = 'http://127.0.0.1:' + port;
    const health = await fetch(origin + '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, service: 'motion-studio-local-runtime' });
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

test('local runtime serves Motion Studio frontend UI, provider settings, and optional audio model manager', async () => {
  const port = await freePort(), token = 'local-runtime-test-token-0123456789abcdef';
  const cfgDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-cfg-'));
  const modelsDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-models-'));
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, MOTION_STUDIO_PORT: String(port), MOTION_STUDIO_TOKEN: token, MOTION_STUDIO_CONFIG_DIR: cfgDir, MOTION_STUDIO_MODELS_DIR: modelsDir },
    shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    await waitForReady(child);
    const origin = 'http://127.0.0.1:' + port;
    const htmlRes = await fetch(origin + '/settings');
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Motion Studio/);
    assert.match(html, /Audio Models/);
    assert.match(html, /IR Workbench/);
    assert.ok(!html.includes(token), 'HTML shell must never embed the runtime token');

    const overviewRes = await fetch(origin + '/api/overview', { headers: { authorization: 'Bearer ' + token } });
    assert.equal(overviewRes.status, 200);
    const overview = await overviewRes.json();
    assert.ok(Array.isArray(overview.projects));

    const unauth = await fetch(origin + '/api/providers');
    assert.equal(unauth.status, 401);

    const initial = await fetch(origin + '/api/providers', { headers: { authorization: 'Bearer ' + token } });
    assert.equal(initial.status, 200);
    const initialJson = await initial.json();
    assert.equal(initialJson.slots.length, 7);

    const updated = await fetch(origin + '/api/providers', {
      method: 'PUT',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ slots: { 'video-gen': { provider: 'custom', enabled: true, baseUrl: 'http://127.0.0.1:9001/video', apiKey: 'ui-secret-value' } } })
    });
    assert.equal(updated.status, 200);
    const updatedText = await updated.text();
    assert.ok(!updatedText.includes('ui-secret-value'), 'API must never echo secrets back');
    const updatedJson = JSON.parse(updatedText);
    assert.equal(updatedJson.slots.find(s => s.id === 'video-gen').hasApiKey, true);

    const deleted = await fetch(origin + '/api/providers/video-gen/secret?kind=all', {
      method: 'DELETE',
      headers: { authorization: 'Bearer ' + token }
    });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).slots.find(s => s.id === 'video-gen').hasApiKey, false);

    // Optional audio/music models catalog (Kokoro not installed by default)
    const modelsRes = await fetch(origin + '/api/models', { headers: { authorization: 'Bearer ' + token } });
    assert.equal(modelsRes.status, 200);
    const modelsJson = await modelsRes.json();
    assert.equal(modelsJson.models.find(m => m.id === 'kokoro-82m-filmcraft').installedByDefault, false);

    const addModel = await fetch(origin + '/api/models', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'custom-beat', name: 'Custom Beat', category: 'music', downloadUrl: 'https://example.com/beat.onnx' })
    });
    assert.equal(addModel.status, 201);
    assert.ok((await addModel.json()).models.some(m => m.id === 'custom-beat'));

    const rmModel = await fetch(origin + '/api/models/custom-beat?entry=true', {
      method: 'DELETE',
      headers: { authorization: 'Bearer ' + token }
    });
    assert.equal(rmModel.status, 200);
    assert.ok(!(await rmModel.json()).models.some(m => m.id === 'custom-beat'));
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => {});
    await rm(cfgDir, { recursive: true, force: true });
    await rm(modelsDir, { recursive: true, force: true });
  }
});

test('local runtime serves chat harness UI and manages persistent sessions behind bearer auth', async () => {
  const port = await freePort(), token = 'local-runtime-test-token-0123456789abcdef';
  const cfgDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-chat-cfg-'));
  const sessDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-chat-sess-'));
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, MOTION_STUDIO_PORT: String(port), MOTION_STUDIO_TOKEN: token, MOTION_STUDIO_CONFIG_DIR: cfgDir, MOTION_STUDIO_SESSIONS_DIR: sessDir },
    shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    await waitForReady(child);
    const origin = 'http://127.0.0.1:' + port;
    const chatHtml = await (await fetch(origin + '/chat')).text();
    assert.match(chatHtml, /Agent Chat/);
    assert.equal((await fetch(origin + '/api/chat/sessions')).status, 401);

    const createdRes = await fetch(origin + '/api/chat/sessions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Smoke Chat', mode: 'plan', permissionMode: 'ask' })
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.equal(created.mode, 'plan');

    const listed = await (await fetch(origin + '/api/chat/sessions', { headers: { authorization: 'Bearer ' + token } })).json();
    assert.equal(listed.sessions.length, 1);

    const forked = await (await fetch(origin + '/api/chat/sessions/' + created.id + '/fork', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({})
    })).json();
    assert.notEqual(forked.id, created.id);

    const deleted = await fetch(origin + '/api/chat/sessions/' + forked.id, {
      method: 'DELETE',
      headers: { authorization: 'Bearer ' + token }
    });
    assert.equal(deleted.status, 200);
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => {});
    await rm(cfgDir, { recursive: true, force: true });
    await rm(sessDir, { recursive: true, force: true });
  }
});

test('local runtime streams NDJSON chat turns, gates write approval, and isolates saved API keys on override', async () => {
  const port = await freePort(), token = 'local-runtime-test-token-0123456789abcdef';
  const cfgDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-e2e-cfg-'));
  const sessDir = await mkdtemp(path.join(os.tmpdir(), 'ms-runtime-e2e-sess-'));
  const savedSecret = 'sk-openrouter-must-never-leak-to-override';
  const seenAuthHeaders = [];
  let llmStep = 0;

  const mockLlm = http.createServer(async (req, res) => {
    seenAuthHeaders.push(req.headers.authorization || req.headers['x-api-key'] || '');
    for await (const _chunk of req) {}
    llmStep += 1;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const sendSse = obj => res.write('data: ' + JSON.stringify(obj) + '\n\n');
    if (llmStep === 1) {
      sendSse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'tc-read-1', function: { name: 'calculate_type_scale', arguments: '{"width":1920,"height":1080}' } }] }, finish_reason: 'tool_calls' }] });
    } else if (llmStep === 2) {
      sendSse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'tc-write-1', function: { name: 'save_project', arguments: '{"projectId":"e2e-smoke","project":{}}' } }] }, finish_reason: 'tool_calls' }] });
    } else {
      sendSse({ choices: [{ delta: { content: 'Validated and finished.' }, finish_reason: 'stop' }] });
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
  mockLlm.listen(0, '127.0.0.1');
  await once(mockLlm, 'listening');
  const mockUrl = 'http://127.0.0.1:' + mockLlm.address().port + '/v1';

  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, MOTION_STUDIO_PORT: String(port), MOTION_STUDIO_TOKEN: token, MOTION_STUDIO_CONFIG_DIR: cfgDir, MOTION_STUDIO_SESSIONS_DIR: sessDir },
    shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  const readNdjson = async response => {
    const raw = await response.text();
    return raw.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  };
  try {
    await waitForReady(child);
    const origin = 'http://127.0.0.1:' + port;
    // Save a secret on the default OpenRouter LLM slot.
    const saveProv = await fetch(origin + '/api/providers', {
      method: 'PUT',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ slots: { llm: { provider: 'openrouter', enabled: true, apiKey: savedSecret } } })
    });
    assert.equal(saveProv.status, 200);

    const session = await (await fetch(origin + '/api/chat/sessions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Mock E2E', mode: 'build', permissionMode: 'ask' })
    })).json();

    // First turn overrides provider+baseUrl to loopback mock -> must NOT forward savedSecret.
    const msgRes = await fetch(origin + '/api/chat/sessions/' + session.id + '/message', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ message: 'Compute type scale and try saving', provider: 'custom', baseUrl: mockUrl, model: 'mock-model' })
    });
    assert.equal(msgRes.status, 200);
    const events1 = await readNdjson(msgRes);
    assert.ok(events1.some(e => e.type === 'tool_result' && e.name === 'calculate_type_scale'), 'read tool should execute autonomously');
    const approvalEvt = events1.find(e => e.type === 'tool_approval_required');
    assert.ok(approvalEvt, 'write tool must pause for approval in ask mode');
    const snap1 = events1.find(e => e.type === 'snapshot');
    assert.equal(snap1.status, 'awaiting-approval');
    assert.ok(seenAuthHeaders.every(h => !h.includes(savedSecret)), 'saved secret must never be forwarded to an overridden provider/baseUrl');

    // Approve using exact returned approvalId + args -> save_project runs validation (invalid empty project, no disk write) and resumes.
    const pending = approvalEvt.pendingApproval;
    assert.ok(pending?.approvalId && pending?.argumentsSha256, 'approval event must carry approvalId and argumentsSha256');
    const approveRes = await fetch(origin + '/api/chat/sessions/' + session.id + '/approve', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ approvalId: pending.approvalId, args: pending.args, decision: 'allow', provider: 'custom', baseUrl: mockUrl, model: 'mock-model' })
    });
    assert.equal(approveRes.status, 200);
    const events2 = await readNdjson(approveRes);
    assert.ok(events2.some(e => e.type === 'tool_result' && e.name === 'save_project'), 'approved write tool should execute');
    assert.ok(events2.some(e => e.type === 'assistant_delta' && e.delta.includes('Validated and finished.')), 'should stream final assistant text');
    assert.equal(events2.find(e => e.type === 'snapshot').status, 'completed');
    assert.ok(seenAuthHeaders.every(h => !h.includes(savedSecret)), 'saved secret must never leak on resume either');
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => {});
    mockLlm.close();
    await rm(cfgDir, { recursive: true, force: true });
    await rm(sessDir, { recursive: true, force: true });
  }
});
