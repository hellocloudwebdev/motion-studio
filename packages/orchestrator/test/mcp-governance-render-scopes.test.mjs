import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMcpGovernance } from '../src/mcp-governance.mjs';
import { TOOL_SCOPE_MAP, resolveMcpOperation, scopeForTool } from '../../../apps/local-runtime/src/mcp-http-routes.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('TOOL_SCOPE_MAP explicitly maps every registered video.* tool and all 7 render.* tools', () => {
  const source = readFileSync(path.join(REPO_ROOT, 'servers/mcp-server/src/register-tools.mjs'), 'utf8');
  const registeredVideoTools = [...source.matchAll(/server\.tool\(\s*'([^']+)'/g)].map(m => m[1]);
  assert.equal(registeredVideoTools.length, 56);

  for (const name of registeredVideoTools) {
    assert.ok(Object.prototype.hasOwnProperty.call(TOOL_SCOPE_MAP, name), `Missing TOOL_SCOPE_MAP entry for ${name}`);
  }

  // Verify read-only render.* tools never get over-privileged as 'render'
  assert.equal(scopeForTool('render.validate'), 'read');
  assert.equal(scopeForTool('render.get_status'), 'read');
  assert.equal(scopeForTool('render.get_artifacts'), 'read');
  assert.equal(scopeForTool('render.get_qa_report'), 'read');

  // Verify mutating render.* tools require 'render'
  assert.equal(scopeForTool('render.create_job'), 'render');
  assert.equal(scopeForTool('render.start'), 'render');
  assert.equal(scopeForTool('render.cancel'), 'render');

  // Unmapped tools fail closed to 'admin'
  assert.equal(scopeForTool('video.unregistered_dangerous_tool'), 'admin');
});

test('resolveMcpOperation resolves jobId -> projectId and governance blocks cross-project or unknown-job access', async () => {
  const jobs = new Map([
    ['rjob-alpha', 'proj-alpha'],
    ['rjob-beta', 'proj-beta']
  ]);
  const resolveJobProjectId = async id => jobs.get(id) || null;

  const opAlpha = await resolveMcpOperation(
    { method: 'tools/call', params: { name: 'render.get_status', arguments: { jobId: 'rjob-alpha' } } },
    { resolveJobProjectId }
  );
  assert.equal(opAlpha.scope, 'read');
  assert.equal(opAlpha.projectId, 'proj-alpha');
  assert.equal(opAlpha.unknownJob, false);

  const opBeta = await resolveMcpOperation(
    { method: 'tools/call', params: { name: 'render.cancel', arguments: { jobId: 'rjob-beta' } } },
    { resolveJobProjectId }
  );
  assert.equal(opBeta.scope, 'render');
  assert.equal(opBeta.projectId, 'proj-beta');
  assert.equal(opBeta.unknownJob, false);

  const opUnknown = await resolveMcpOperation(
    { method: 'tools/call', params: { name: 'render.get_status', arguments: { jobId: 'rjob-missing' } } },
    { resolveJobProjectId }
  );
  assert.equal(opUnknown.unknownJob, true);
  assert.equal(opUnknown.projectId, null);

  // Governance check with project-scoped read+render token limited to proj-alpha
  const governance = createMcpGovernance({ configDir: null });
  const { token } = await governance.createToken({
    label: 'alpha-only',
    scopes: ['read', 'render'],
    projectIds: ['proj-alpha']
  });

  const allowAlpha = await governance.authorizeOperation({
    plaintextToken: token,
    scope: opAlpha.scope,
    projectId: opAlpha.projectId,
    toolName: opAlpha.toolName
  });
  assert.equal(allowAlpha.allowed, true);

  const denyBeta = await governance.authorizeOperation({
    plaintextToken: token,
    scope: opBeta.scope,
    projectId: opBeta.projectId,
    toolName: opBeta.toolName
  });
  assert.equal(denyBeta.allowed, false);
  assert.equal(denyBeta.status, 403);
  assert.equal(denyBeta.reason, 'project-out-of-scope');
});
