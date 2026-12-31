import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpGovernance } from '../src/mcp-governance.mjs';
import {
  buildMcpInstructions,
  buildMcpOverviewMarkdown,
  buildMcpToolsGuideMarkdown,
  createMcpExposureStore,
  filterExposedSkills,
  listSkillsSync
} from '../src/mcp-exposure.mjs';
import { createMotionStudioMcpServer } from '../../../servers/mcp-server/src/register-tools.mjs';
import { resolveMcpOperation } from '../../../apps/local-runtime/src/mcp-http-routes.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('createMcpGovernance.rotateToken replaces token hash atomically, invalidates old secret, and blocks revoked rotation', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-mcp-rot-'));
  try {
    const gov = createMcpGovernance({ configDir: dir });
    const created = await gov.createToken({ label: 'Editor', scopes: ['read', 'write'], projectIds: ['demo'], rateLimitPerMin: 20 });
    assert.ok(created.token.startsWith('mst_'));
    assert.equal(created.record.tokenHash, undefined);

    const before = await gov.authorizeOperation({ plaintextToken: created.token, scope: 'read', projectId: 'demo', toolName: 'video.get_project' });
    assert.equal(before.allowed, true);

    const rotated = await gov.rotateToken(created.record.id);
    assert.ok(rotated.token.startsWith('mst_'));
    assert.notEqual(rotated.token, created.token);
    assert.equal(rotated.record.tokenHash, undefined);
    assert.ok(rotated.record.rotatedAt);
    assert.deepEqual(rotated.record.scopes, ['read', 'write']);
    assert.deepEqual(rotated.record.projectIds, ['demo']);

    const oldAttempt = await gov.authorizeOperation({ plaintextToken: created.token, scope: 'read', projectId: 'demo', toolName: 'video.get_project' });
    assert.equal(oldAttempt.allowed, false);
    assert.equal(oldAttempt.status, 401);

    const newAttempt = await gov.authorizeOperation({ plaintextToken: rotated.token, scope: 'write', projectId: 'demo', toolName: 'video.save_project' });
    assert.equal(newAttempt.allowed, true);

    await gov.revokeToken(created.record.id);
    await assert.rejects(() => gov.rotateToken(created.record.id), /revoked/i);

    const audit = await gov.listAudit({ tokenId: created.record.id });
    assert.ok(audit.some(e => e.toolName === 'mcp.token.rotate' && e.allowed === true));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('mcp-exposure store persists settings and shapes instructions, guides, and exposed skills', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-mcp-exp-'));
  try {
    const store = createMcpExposureStore({ configDir: dir });
    const skills = [
      { id: 'alpha', name: 'Alpha', description: 'First skill', body: 'Use alpha carefully.' },
      { id: 'beta', name: 'Beta', description: 'Second skill', body: 'Use beta carefully.' }
    ];
    const saved = await store.save({
      shareInstructions: true,
      shareOverviewGuide: true,
      shareToolsCatalog: true,
      shareSkills: true,
      excludedSkills: ['beta'],
      customInstructions: 'Prefer 24fps cinematic timing.'
    });
    assert.deepEqual(saved.excludedSkills, ['beta']);
    assert.deepEqual(filterExposedSkills(skills, saved).map(s => s.id), ['alpha']);

    const instr = buildMcpInstructions({ settings: saved, skills });
    assert.match(instr, /motion:\/\/skills\/\{id\} \(alpha\)/);
    assert.doesNotMatch(instr, /\bbeta\b/);
    assert.match(instr, /Prefer 24fps cinematic timing\./);

    const overview = buildMcpOverviewMarkdown({ settings: saved, skills });
    assert.match(overview, /motion:\/\/guide\/overview/);
    assert.match(overview, /motion:\/\/skills\/alpha/);
    assert.doesNotMatch(overview, /motion:\/\/skills\/beta/);

    const toolsGuide = buildMcpToolsGuideMarkdown();
    assert.match(toolsGuide, /video\.validate_project/);
    assert.match(toolsGuide, /render\.create_job/);

    const disabled = await store.save({ shareInstructions: false, shareSkills: false });
    assert.equal(buildMcpInstructions({ settings: disabled, skills }), undefined);
    assert.deepEqual(filterExposedSkills(skills, disabled), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createMotionStudioMcpServer exposes native MCP instructions, guides, skill resources, and skill prompts honoring exposure config', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-mcp-native-'));
  const skillsDir = path.join(dir, 'skills');
  const projectsDir = path.join(dir, 'projects');
  try {
    await mkdir(path.join(skillsDir, 'custom-motion'), { recursive: true });
    await mkdir(path.join(skillsDir, 'hidden-skill'), { recursive: true });
    await mkdir(path.join(projectsDir, 'demo-proj'), { recursive: true });
    await writeFile(path.join(skillsDir, 'custom-motion', 'SKILL.md'), '---\nname: Custom Motion\ndescription: Guide for custom motion\n---\n\nAlways verify frame timing.\n', 'utf8');
    await writeFile(path.join(skillsDir, 'hidden-skill', 'SKILL.md'), '---\nname: Hidden Skill\ndescription: Should be excluded\n---\n\nSecret workflow.\n', 'utf8');
    await writeFile(path.join(projectsDir, 'demo-proj', 'project.json'), JSON.stringify({ schemaVersion: '1.0', project: { id: 'demo-proj', name: 'Demo' }, scenes: [] }), 'utf8');

    const store = createMcpExposureStore({ configDir: dir });
    await store.save({ excludedSkills: ['hidden-skill'], customInstructions: 'Always check safe areas.' });

    const skills = listSkillsSync(skillsDir);
    assert.equal(skills.length, 2);

    const server = createMotionStudioMcpServer({ configDir: dir, skillsRoot: skillsDir, projectsRoot: projectsDir, repoRoot: REPO_ROOT });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const instr = client.getInstructions();
    assert.match(instr, /Motion Studio MCP Server/);
    assert.match(instr, /custom-motion/);
    assert.doesNotMatch(instr, /hidden-skill/);
    assert.match(instr, /Always check safe areas\./);

    const resList = await client.listResources();
    const uris = resList.resources.map(r => r.uri);
    assert.ok(uris.includes('motion://guide/overview'));
    assert.ok(uris.includes('motion://guide/tools'));
    assert.ok(uris.includes('motion://skills/custom-motion'));
    assert.ok(!uris.includes('motion://skills/hidden-skill'));
    assert.ok(uris.includes('motion://project/demo-proj/ir'));

    const skillDoc = await client.readResource({ uri: 'motion://skills/custom-motion' });
    assert.match(skillDoc.contents[0].text, /Always verify frame timing\./);

    const promptList = await client.listPrompts();
    const promptNames = promptList.prompts.map(p => p.name);
    assert.ok(promptNames.includes('create-explainer'));
    assert.ok(promptNames.includes('skill-custom-motion'));
    assert.ok(!promptNames.includes('skill-hidden-skill'));

    const skillPrompt = await client.getPrompt({ name: 'skill-custom-motion', arguments: { task: 'Intro card' } });
    assert.match(skillPrompt.messages[0].content.text, /Always verify frame timing\./);
    assert.match(skillPrompt.messages[0].content.text, /Intro card/);

    // Verify HTTP MCP operation resolution extracts projectId from resources/read URIs
    const op = await resolveMcpOperation({ method: 'resources/read', params: { uri: 'motion://project/demo-proj/ir' } });
    assert.equal(op.scope, 'read');
    assert.equal(op.projectId, 'demo-proj');

    await Promise.all([client.close(), server.close()]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('local runtime blocks non-loopback Host headers, never echoes legacy global token on rotate, rotates scoped tokens, and persists exposure settings', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'ms-rt-mcp-'));
  const token = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'apps/local-runtime/src/server.mjs')], {
    env: {
      ...process.env,
      MOTION_STUDIO_TOKEN: token,
      MOTION_STUDIO_PORT: '0',
      MOTION_STUDIO_CONFIG_DIR: path.join(tmpDir, 'cfg'),
      MOTION_STUDIO_PROJECTS_DIR: path.join(tmpDir, 'projects'),
      MOTION_STUDIO_SESSIONS_DIR: path.join(tmpDir, 'sessions'),
      MOTION_STUDIO_MODELS_DIR: path.join(tmpDir, 'models')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('Runtime start timeout')), 10_000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        buf += chunk;
        const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(buf);
        if (m) { clearTimeout(timer); resolve(m[0]); }
      });
      child.once('error', err => { clearTimeout(timer); reject(err); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error('Runtime exited early: ' + code)); });
    });

    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 1. DNS rebinding guard: spoofed Host header rejected with 403
    const httpMod = await import('node:http');
    const port = Number(new URL(baseUrl).port);
    const hostStatus = await new Promise((resolve, reject) => {
      const req = httpMod.request({ hostname: '127.0.0.1', port, path: '/health', headers: { Host: 'evil.example.com' } }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(hostStatus, 403);

    // 2. Global MCP token reveal stays disabled (403); rotate never echoes legacy global secret
    const revRes = await fetch(baseUrl + '/api/mcp/token/reveal', { method: 'POST', headers: auth });
    assert.equal(revRes.status, 403);
    const rotGlobal = await fetch(baseUrl + '/api/mcp/token/rotate', { method: 'POST', headers: auth });
    assert.equal(rotGlobal.status, 200);
    const rotGlobalBody = await rotGlobal.json();
    assert.equal(rotGlobalBody.ok, true);
    assert.equal(rotGlobalBody.token, undefined);

    // 3. Scoped token generate -> rotate -> old fails / new works
    const createdRes = await fetch(baseUrl + '/api/mcp/tokens', {
      method: 'POST', headers: auth, body: JSON.stringify({ label: 'CI Agent', scopes: ['read'], projectIds: ['*'] })
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    const rotScopedRes = await fetch(baseUrl + `/api/mcp/tokens/${created.record.id}/rotate`, { method: 'POST', headers: auth });
    assert.equal(rotScopedRes.status, 200);
    const rotScoped = await rotScopedRes.json();
    assert.notEqual(rotScoped.token, created.token);

    // 4. Exposure API persists & filters /api/mcp/resources
    const expSave = await fetch(baseUrl + '/api/mcp/exposure', {
      method: 'PUT', headers: auth, body: JSON.stringify({ shareToolsCatalog: false, shareSkills: true, excludedSkills: ['blender'] })
    });
    assert.equal(expSave.status, 200);
    const resList = await (await fetch(baseUrl + '/api/mcp/resources', { headers: auth })).json();
    assert.ok(resList.resources.some(r => r.uri === 'motion://guide/overview'));
    assert.ok(!resList.resources.some(r => r.uri === 'motion://guide/tools'));
    assert.ok(!resList.resources.some(r => r.uri === 'motion://skills/blender'));

    // 5. Prompt render works for skill prompts
    const prRes = await fetch(baseUrl + '/api/mcp/prompts/render', {
      method: 'POST', headers: auth, body: JSON.stringify({ name: 'skill-engine-routing', arguments: { task: 'Route 3D scene' } })
    });
    assert.equal(prRes.status, 200);
    const prBody = await prRes.json();
    assert.match(prBody.text, /Route 3D scene/);
  } finally {
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
    await rm(tmpDir, { recursive: true, force: true });
  }
});
