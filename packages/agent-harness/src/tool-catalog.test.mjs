import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { classifyMcpToolRisk, evaluateToolPermission } from './permissions.mjs';
import { buildUnifiedToolCatalog, filterCatalogForAgent } from './tool-catalog.mjs';
import { runAgentTurn } from './harness.mjs';
import { createSession } from './session-store.mjs';

test('classifyMcpToolRisk separates read, write, render, paid, destructive, and publish cleanly', () => {
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'list_effects' }), 'read');
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'filmcraft.inspect_timeline' }), 'read');
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'custom_x', annotations: { readOnlyHint: true } }), 'read');
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'delete_layer' }), 'destructive');
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'custom_x', annotations: { destructiveHint: true } }), 'destructive');
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'publish_video' }), 'publish');
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'search_stock_images' }), 'external-paid');
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'render_comp' }), 'render');
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'mystery_op' }), 'mcp-write');
  assert.equal(classifyMcpToolRisk({ serverId: 's', toolName: 'mystery_op', policyOverrides: { 's:mystery_op': 'read' } }), 'read');

  // destructive and publish must never be session-allowable
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'allow-workspace', sessionAllowTools: ['del'], toolName: 'del', risk: 'destructive' }).decision, 'ask');
  assert.equal(evaluateToolPermission({ mode: 'build', permissionMode: 'allow-workspace', sessionAllowTools: ['pub'], toolName: 'pub', risk: 'publish' }).decision, 'ask');
});

test('buildUnifiedToolCatalog merges native + connected MCP tools and resolves offline servers accurately', () => {
  const catalog = buildUnifiedToolCatalog({
    nativeTools: [{ name: 'read_project', description: 'Read IR', risk: 'read', parameters: { type: 'object' } }],
    mcpServers: [
      { id: 'ec', enabled: true, builtin: true },
      { id: 'offline-srv', enabled: true, builtin: false },
      { id: 'off-srv', enabled: false, builtin: false }
    ],
    probedServers: {
      ec: { catalogVersion: 'abc123', tools: [{ name: 'list_effects', description: 'List FX', inputSchema: { type: 'object' } }, { name: 'delete_mask', description: 'Delete mask', inputSchema: { type: 'object' } }] }
    }
  });
  assert.equal(catalog.entries.length, 3);
  assert.equal(catalog.serverHealth.ec.state, 'online');
  assert.equal(catalog.serverHealth['offline-srv'].state, 'offline');
  assert.equal(catalog.serverHealth['off-srv'].state, 'disabled');
  assert.equal(catalog.entries.find(e => e.toolId === 'mcp:ec:list_effects').risk, 'read');
  assert.equal(catalog.entries.find(e => e.toolId === 'mcp:ec:delete_mask').risk, 'destructive');
  assert.equal(filterCatalogForAgent(catalog, { allowedRisks: ['read'] }).length, 2);
});

test('runAgentTurn uses tool.resolveRisk so read-only MCP calls bypass write approval while mutations still ask', async () => {
  const sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'ms-p2-risk-'));
  try {
    const sess = await createSession({ mode: 'build', permissionMode: 'ask', sessionsDir });
    const mcpBridge = {
      name: 'call_mcp_tool',
      risk: 'mcp-write',
      resolveRisk: args => classifyMcpToolRisk({ serverId: args.serverId, toolName: args.toolName }),
      description: 'Dynamic MCP bridge',
      parameters: { type: 'object', required: ['serverId', 'toolName'], properties: { serverId: { type: 'string' }, toolName: { type: 'string' } } },
      execute: async ({ toolName }) => ({ ok: true, toolName })
    };
    let turn = 0;
    const res = await runAgentTurn({
      session: sess,
      userMessage: 'Inspect then mutate',
      tools: [mcpBridge],
      sessionsDir,
      llmConfig: { provider: 'custom', model: 'm', baseUrl: 'https://x.test/v1', apiKey: 'k' },
      chatImpl: async () => {
        turn += 1;
        if (turn === 1) {
          return { provider: 'custom', model: 'm', text: '', toolCalls: [{ id: 'c1', name: 'call_mcp_tool', args: { serverId: 'ec', toolName: 'list_effects' } }, { id: 'c2', name: 'call_mcp_tool', args: { serverId: 'ec', toolName: 'delete_mask' } }] };
        }
        return { provider: 'custom', model: 'm', text: 'Done', toolCalls: [] };
      }
    });
    assert.equal(res.status, 'awaiting-approval');
    assert.equal(res.pendingApproval.toolCallId, 'c2', 'read-only c1 executed automatically; destructive c2 stopped for approval');
    assert.equal(res.pendingApproval.risk, 'destructive');
  } finally {
    await rm(sessionsDir, { recursive: true, force: true });
  }
});
