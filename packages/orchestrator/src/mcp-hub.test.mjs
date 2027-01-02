import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClientMcpConfigs, callMcpServerTool, closeAllMcpClients, deleteMcpServer, listMcpServers, probeMcpServer, saveMcpServer } from './mcp-hub.mjs';
import { generateApprovalKeyPair } from '../../craft-mcp-client/src/index.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function makeMemoryStore() {
  const map = new Map();
  return {
    backend: 'memory-test',
    async getSecret(k) { return map.get(k) || null; },
    async setSecret(k, v) { map.set(k, v); },
    async deleteSecret(k) { map.delete(k); }
  };
}

test('mcp-hub exposes built-in Craft servers, validates custom stdio/http servers, keeps tokens out of JSON, and generates client configs', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-mcp-hub-'));
  const store = makeMemoryStore();
  try {
    const initial = await listMcpServers({ configDir: cfg, repoRoot: REPO_ROOT, secretStore: store });
    const ids = initial.servers.map(s => s.id);
    assert.ok(ids.includes('motion-studio-effectcraft') && ids.includes('motion-studio-filmcraft'));

    await assert.rejects(
      () => saveMcpServer({ id: 'bad-http', transport: 'http', url: 'http://169.254.169.254/mcp' }, { configDir: cfg, repoRoot: REPO_ROOT, secretStore: store }),
      /metadata|https/i
    );

    const saved = await saveMcpServer({
      id: 'figma-ext', name: 'Figma External', transport: 'http', url: 'https://mcp.figma.example/mcp', authToken: 'super-secret-tok-123'
    }, { configDir: cfg, repoRoot: REPO_ROOT, secretStore: store });
    assert.equal(saved.hasAuthToken, true);
    const rawJson = await readFile(path.join(cfg, 'mcp-servers.json'), 'utf8');
    assert.equal(rawJson.includes('super-secret-tok-123'), false, 'authToken must never be persisted to mcp-servers.json');

    await saveMcpServer({ id: 'figma-ext', enabled: false }, { configDir: cfg, repoRoot: REPO_ROOT, secretStore: store });
    const toggled = (await listMcpServers({ configDir: cfg, repoRoot: REPO_ROOT, secretStore: store })).servers.find(s => s.id === 'figma-ext');
    assert.equal(toggled.enabled, false);

    await deleteMcpServer('figma-ext', { configDir: cfg, repoRoot: REPO_ROOT, secretStore: store });
    const afterDel = (await listMcpServers({ configDir: cfg, repoRoot: REPO_ROOT, secretStore: store })).servers;
    assert.equal(afterDel.some(s => s.id === 'figma-ext'), false);

    const configs = buildClientMcpConfigs({ baseUrl: 'http://127.0.0.1:47831' });
    assert.equal(configs.transport, 'http');
    assert.equal(configs.endpoint, 'http://127.0.0.1:47831/mcp');
    assert.equal(configs.servers.length, 1);
    assert.equal(configs.servers[0].url, 'http://127.0.0.1:47831/mcp');
    assert.match(configs.clients.codex, /\[mcp_servers\."motion-studio"\]/);
    assert.match(configs.clients.codex, /url = "http:\/\/127\.0\.0\.1:47831\/mcp"/);
    assert.match(configs.clients.codex, /bearer_token_env_var = "MOTION_STUDIO_MCP_TOKEN"/);
    assert.match(configs.clients.opencode, /"type": "remote"/);
    assert.match(configs.clients.opencode, /\{env:MOTION_STUDIO_MCP_TOKEN\}/);
    assert.match(configs.clients.claude, /"type": "http"/);
    assert.match(configs.clients.cursor, /http:\/\/127\.0\.0\.1:47831\/mcp/);
    for (const text of Object.values(configs.clients)) {
      assert.equal(text.includes('super-secret-tok-123'), false);
      assert.equal(text.includes('index.mjs'), false, 'URL-only configs must not include file paths');
      assert.equal(text.includes('MOTION_STUDIO_PROJECTS_DIR'), false, 'URL-only configs must not include directory paths');
      assert.equal(/[A-Za-z]:\\/.test(text), false, 'URL-only configs must not contain Windows drive paths');
    }
  } finally {
    await closeAllMcpClients();
    await rm(cfg, { recursive: true, force: true });
  }
});

test('mcp-hub probes the real motion-studio stdio MCP server and discovers all expanded tools', async () => {
  const cfg = await mkdtemp(path.join(os.tmpdir(), 'ms-mcp-probe-'));
  const store = makeMemoryStore();
  try {
    await saveMcpServer({
      id: 'ms-self', name: 'Motion Studio Self', transport: 'stdio',
      command: process.execPath, args: [path.join(REPO_ROOT, 'servers/mcp-server/src/index.mjs')]
    }, { configDir: cfg, repoRoot: REPO_ROOT, secretStore: store });
    const res = await probeMcpServer('ms-self', { configDir: cfg, repoRoot: REPO_ROOT, secretStore: store, timeoutMs: 15_000 });
    assert.equal(res.ok, true);
    assert.ok(res.toolCount >= 55, `Expected >= 55 tools on motion-studio MCP server, got ${res.toolCount}`);
    const names = new Set(res.tools.map(t => t.name));
    for (const reqTool of ['video.list_projects', 'video.save_project', 'video.rename_project', 'video.delete_project', 'video.produce', 'video.doctor', 'video.list_skills', 'video.save_skill', 'video.delete_skill', 'video.list_mcp_servers', 'video.list_mcp_tools', 'video.call_mcp_tool']) {
      assert.ok(names.has(reqTool), 'Missing MCP tool: ' + reqTool);
    }

    // callMcpServerTool denies mutations and unknown tools by default without a human-signed approval
    const keys = generateApprovalKeyPair();
    const denied = await callMcpServerTool('motion-studio-effectcraft', 'effectcraft.run_command', { commandId: 'layer.newSolid' }, {
      configDir: cfg, repoRoot: REPO_ROOT, secretStore: store, approvalPublicKey: keys.publicKeyPem
    });
    assert.equal(denied.isError, true);
    assert.equal(denied.governanceGate, 'mcp-hub');
    assert.match(denied.reason, /Human-signed approval/i);
  } finally {
    await closeAllMcpClients();
    await rm(cfg, { recursive: true, force: true });
  }
});
