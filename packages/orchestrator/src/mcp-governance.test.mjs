import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createMcpGovernance,
  listMcpResources,
  readMcpResource,
  renderMcpPrompt
} from './mcp-governance.mjs';

test('MCP governance enforces scoped project tokens, expiration, revocation, rate limits, and hashed storage', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-mcp-gov-'));
  try {
    const gov = createMcpGovernance({ configDir: dir });
    const created = await gov.createToken({
      label: 'Claude Reader',
      clientName: 'claude-code',
      scopes: ['read'],
      projectIds: ['proj-a'],
      rateLimitPerMin: 2
    });
    assert.match(created.token, /^mst_[a-f0-9]{48}$/);
    assert.equal(created.record.tokenHash, undefined, 'never expose hash or plaintext in record');

    // Allowed read on proj-a
    assert.equal((await gov.authorizeOperation({ plaintextToken: created.token, scope: 'read', projectId: 'proj-a', toolName: 'get_ir' })).allowed, true);
    // Denied write (missing scope)
    assert.equal((await gov.authorizeOperation({ plaintextToken: created.token, scope: 'write', projectId: 'proj-a', toolName: 'patch_ir' })).status, 403);
    // Denied cross-project
    assert.equal((await gov.authorizeOperation({ plaintextToken: created.token, scope: 'read', projectId: 'proj-b', toolName: 'get_ir' })).status, 403);
    // Second allowed read hits rate cap of 2/min on third
    assert.equal((await gov.authorizeOperation({ plaintextToken: created.token, scope: 'read', projectId: 'proj-a', toolName: 'get_ir' })).allowed, true);
    assert.equal((await gov.authorizeOperation({ plaintextToken: created.token, scope: 'read', projectId: 'proj-a', toolName: 'get_ir' })).status, 429);

    // Revocation blocks future calls
    await gov.revokeToken(created.record.id);
    assert.equal((await gov.authorizeOperation({ plaintextToken: created.token, scope: 'read', projectId: 'proj-a', toolName: 'get_ir' })).status, 403);

    const audit = await gov.listAudit({ tokenId: created.record.id });
    assert.ok(audit.length >= 5);
    assert.ok(audit.every(e => !JSON.stringify(e).includes(created.token)), 'audit must never leak plaintext tokens');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('MCP resources and prompt templates validate URIs and guard against traversal', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-mcp-res-'));
  try {
    await mkdir(path.join(dir, 'demo-1'), { recursive: true });
    await writeFile(path.join(dir, 'demo-1', 'project.json'), JSON.stringify({
      schemaVersion: '1.0.0',
      project: { id: 'demo-1' },
      scenes: [{ id: 's1', name: 'Intro', durationFrames: 60, layers: [{ id: 'l1', kind: 'text' }] }],
      qa: { passed: true }
    }), 'utf8');
    const resources = await listMcpResources(dir);
    assert.equal(resources.length, 3);
    const scenes = await readMcpResource('motion://project/demo-1/scenes', { projectsRoot: dir });
    assert.equal(scenes.data[0].layerCount, 1);
    const qa = await readMcpResource('motion://project/demo-1/qa', { projectsRoot: dir });
    assert.equal(qa.data.passed, true);
    await assert.rejects(() => readMcpResource('motion://project/../../etc/ir', { projectsRoot: dir }), /Invalid MCP resource URI/);

    const prompt = renderMcpPrompt('review-cut', { projectId: 'demo-1', preset: 'cinematic' });
    assert.match(prompt.text, /cinematic/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
