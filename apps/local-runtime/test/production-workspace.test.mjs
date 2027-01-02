import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const entry = path.resolve('apps/local-runtime/src/server.mjs');

async function waitForReady(child) {
  let output = '';
  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Runtime timed out: ' + output)), 25_000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (m) { clearTimeout(timeout); resolve(m[1]); }
    });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error('Exited (' + code + '): ' + output)); });
  });
}

test('production-runs, media-capabilities, and Production Workspace assets work end-to-end', async () => {
  const token = 'prun-route-test-token-0123456789abcdef';
  const cfgDir = await mkdtemp(path.join(os.tmpdir(), 'ms-prun-cfg-'));
  const projDir = await mkdtemp(path.join(os.tmpdir(), 'ms-prun-proj-'));
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, MOTION_STUDIO_PORT: '0', MOTION_STUDIO_TOKEN: token, MOTION_STUDIO_CONFIG_DIR: cfgDir, MOTION_STUDIO_PROJECTS_DIR: projDir },
    shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    const origin = await waitForReady(child);
    const auth = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };

    const jsRes = await fetch(origin + '/production-workspace-ext.js');
    assert.equal(jsRes.status, 200);
    const cssRes = await fetch(origin + '/production-workspace-ext.css');
    assert.equal(cssRes.status, 200);

    const capsRes = await fetch(origin + '/api/media-capabilities', { headers: auth });
    assert.equal(capsRes.status, 200);
    const caps = await capsRes.json();
    assert.ok(caps.adapters.some(a => a.id === 'ffmpeg-lavfi'));
    assert.ok(caps.matrix.some(r => r.provider === 'unavailable-modalities'));

    const createRes = await fetch(origin + '/api/production-runs', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ runId: 'prun-http-1', projectId: 'demo', brief: 'Launch teaser' })
    });
    assert.equal(createRes.status, 201);

    const pauseRes = await fetch(origin + '/api/production-runs/prun-http-1/pause', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(pauseRes.status, 200);
    assert.equal((await pauseRes.json()).run.status, 'paused');

    const replayRes = await fetch(origin + '/api/production-runs/prun-http-1/events?since=1', { headers: auth });
    assert.equal(replayRes.status, 200);
    const replayed = await replayRes.json();
    assert.ok(replayed.events.length >= 1);
    assert.ok(replayed.events.every(e => e.seq > 1));

    const cancelRes = await fetch(origin + '/api/production-runs/prun-http-1/cancel', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).run.cancelRequested, true);

    const recRes = await fetch(origin + '/api/production-runs/reconcile', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(recRes.status, 200);
    assert.ok((await recRes.json()).actions.some(a => a.runId === 'prun-http-1' && a.action === 'cancelled-on-recovery'));

    // Audio provider model discovery: fish-audio returns built-in Fish Audio models, local returns model catalog
    const fishRes = await fetch(origin + '/api/providers/audio/models', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ provider: 'fish-audio', baseUrl: 'https://api.fish.audio/v1/tts' })
    });
    assert.equal(fishRes.status, 200);
    const fishJson = await fishRes.json();
    assert.equal(fishJson.ok, true);
    assert.equal(fishJson.endpoint, 'builtin:fish-audio-catalog');
    assert.ok(fishJson.models.some(m => m.id === 's3-pro-free'));

    const localAudioRes = await fetch(origin + '/api/providers/audio/models', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ provider: 'local' })
    });
    assert.equal(localAudioRes.status, 200);
    const localAudioJson = await localAudioRes.json();
    assert.equal(localAudioJson.ok, true);
    assert.equal(localAudioJson.endpoint, 'local:model-catalog');
    assert.ok(localAudioJson.models.some(m => m.id === 'kokoro-82m-filmcraft'));
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => {});
    await rm(cfgDir, { recursive: true, force: true });
    await rm(projDir, { recursive: true, force: true });
  }
});

test('MOTION_STUDIO_ENABLE_DURABLE_RUNS=0 disables durable run routes cleanly', async () => {
  const token = 'prun-flag-test-token-0123456789abcdef';
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, MOTION_STUDIO_PORT: '0', MOTION_STUDIO_TOKEN: token, MOTION_STUDIO_ENABLE_DURABLE_RUNS: '0' },
    shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    const origin = await waitForReady(child);
    const res = await fetch(origin + '/api/production-runs', { headers: { authorization: 'Bearer ' + token } });
    assert.equal(res.status, 503);
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => {});
  }
});
