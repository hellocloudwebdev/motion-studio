import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClientMcpConfigs, deleteMcpServer, listMcpServers, probeMcpServer, saveMcpServer } from './mcp-hub.mjs';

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
    assert.ok(ids.includes('effectcraft') && ids.includes('filmcraft'));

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

    const configs = buildClientMcpConfigs({ repoRoot: REPO_ROOT, projectsRoot: path.join(REPO_ROOT, 'projects') });
    assert.equal(configs.servers.length, 3);
    assert.match(configs.clients.codex, /\[mcp_servers\."motion-studio"\]/);
    assert.match(configs.clients.opencode, /"motion-studio"/);
    assert.equal(configs.clients.generic.includes('super-secret-tok-123'), false);
  } finally {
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
  } finally {
    await rm(cfg, { recursive: true, force: true });
  }
});
