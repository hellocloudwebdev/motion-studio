import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { validateProviderUrl } from './provider-config.mjs';
import { createSecretStore } from './secret-store.mjs';

// Unified MCP Hub for Motion Studio.
// Stores non-secret external MCP server definitions in mcp-servers.json
// (mode 0600 inside configDir). Optional HTTP bearer tokens live EXCLUSIVELY
// in createSecretStore(). Connects over fixed-argv stdio (no shell string
// execution) or HTTPS/loopback Streamable HTTP.

const DEFAULT_CONFIG_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');
const MCP_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const TRANSPORTS = new Set(['stdio', 'http']);
const BLOCKED_COMMAND_CHARS = /[\0\r\n]/;

function assertValidMcpId(id) {
  if (typeof id !== 'string' || !MCP_ID_PATTERN.test(id)) {
    throw new Error('MCP server ID must be 2-40 lowercase letters, digits, underscores, or hyphens.');
  }
  return id;
}

function tokenSecretName(id) {
  return 'MCP_' + assertValidMcpId(id).toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_TOKEN';
}

function registryPath(configDir = DEFAULT_CONFIG_DIR()) {
  return path.join(configDir, 'mcp-servers.json');
}

function defaultBuiltinServers(repoRoot) {
  if (!repoRoot) return [];
  return [
    {
      id: 'effectcraft',
      name: 'EffectCraft (Motion Studio)',
      description: '25 compositing, VFX, keyframe, template, and Lottie MCP tools.',
      transport: 'stdio',
      command: process.execPath,
      args: [path.join(repoRoot, 'packages/effectcraft-mcp-server/src/index.mjs')],
      url: '',
      enabled: true,
      builtin: true
    },
    {
      id: 'filmcraft',
      name: 'FilmCraft (Motion Studio)',
      description: '28 editorial timeline, audio mix, captions, TTS, and export MCP tools.',
      transport: 'stdio',
      command: process.execPath,
      args: [path.join(repoRoot, 'packages/filmcraft-mcp-server/src/index.mjs')],
      url: '',
      enabled: true,
      builtin: true
    }
  ];
}

async function loadRegistry(configDir = DEFAULT_CONFIG_DIR()) {
  try {
    const parsed = JSON.parse(await readFile(registryPath(configDir), 'utf8'));
    if (!parsed || typeof parsed !== 'object') return { schemaVersion: '1.0', servers: {} };
    return { schemaVersion: '1.0', servers: parsed.servers && typeof parsed.servers === 'object' ? parsed.servers : {} };
  } catch (err) {
    if (err?.code === 'ENOENT') return { schemaVersion: '1.0', servers: {} };
    throw err;
  }
}

async function saveRegistry(data, configDir = DEFAULT_CONFIG_DIR()) {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const target = registryPath(configDir);
  const tmp = target + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(tmp, JSON.stringify({ schemaVersion: '1.0', servers: data.servers || {} }, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, target);
    await chmod(target, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function normalizeServerInput(raw, existing = null) {
  const id = assertValidMcpId(String(raw?.id || existing?.id || '').trim().toLowerCase());
  const transport = String(raw?.transport || existing?.transport || 'stdio').trim().toLowerCase();
  if (!TRANSPORTS.has(transport)) throw new Error('transport must be "stdio" or "http".');
  const name = String(raw?.name ?? existing?.name ?? id).trim().slice(0, 80) || id;
  const description = String(raw?.description ?? existing?.description ?? '').trim().slice(0, 300);
  const enabled = raw?.enabled !== undefined ? Boolean(raw.enabled) : (existing?.enabled !== undefined ? Boolean(existing.enabled) : true);

  let command = '';
  let args = [];
  let url = '';
  if (transport === 'stdio') {
    command = String(raw?.command ?? existing?.command ?? '').trim();
    if (!command || BLOCKED_COMMAND_CHARS.test(command)) {
      throw new Error('stdio MCP server requires a valid executable command.');
    }
    const rawArgs = raw?.args !== undefined ? raw.args : (existing?.args || []);
    if (typeof rawArgs === 'string') {
      args = rawArgs.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    } else if (Array.isArray(rawArgs)) {
      args = rawArgs.map(s => String(s)).filter(s => s.length > 0 && !BLOCKED_COMMAND_CHARS.test(s));
    } else {
      throw new Error('args must be an array of strings (or newline-separated string).');
    }
    if (args.length > 32) throw new Error('args cannot exceed 32 entries.');
  } else {
    url = validateProviderUrl(String(raw?.url ?? existing?.url ?? '').trim(), 'MCP server URL');
    if (!url) throw new Error('http MCP server requires a valid HTTPS (or loopback HTTP) URL.');
  }

  return {
    id,
    name,
    description,
    transport,
    command,
    args,
    url,
    enabled,
    builtin: Boolean(existing?.builtin)
  };
}

function mergeServers(registry, repoRoot) {
  const builtins = new Map(defaultBuiltinServers(repoRoot).map(s => [s.id, s]));
  const ids = new Set([...builtins.keys(), ...Object.keys(registry.servers || {})]);
  const out = [];
  for (const id of [...ids].sort()) {
    const base = builtins.get(id) || null;
    const saved = registry.servers?.[id] || null;
    if (saved && saved.deleted === true) continue;
    const merged = base && saved
      ? {
        ...base,
        ...saved,
        id,
        command: saved.command || base.command,
        args: Array.isArray(saved.args) && saved.args.length ? saved.args : base.args,
        builtin: true
      }
      : (saved ? { ...saved, id, builtin: Boolean(base) } : base);
    if (merged) out.push(merged);
  }
  return out;
}

export async function listMcpServers({ configDir = DEFAULT_CONFIG_DIR(), repoRoot, env = process.env, secretStore = null } = {}) {
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const registry = await loadRegistry(configDir);
  const servers = mergeServers(registry, repoRoot);
  const out = [];
  for (const srv of servers) {
    const sName = tokenSecretName(srv.id);
    const hasToken = Boolean(srv.transport === 'http' && (await store.getSecret(sName).catch(() => null)));
    out.push({
      id: srv.id,
      name: srv.name,
      description: srv.description || '',
      transport: srv.transport,
      command: srv.command || '',
      args: Array.isArray(srv.args) ? srv.args : [],
      url: srv.url || '',
      enabled: Boolean(srv.enabled),
      builtin: Boolean(srv.builtin),
      authTokenSecretName: sName,
      hasAuthToken: hasToken
    });
  }
  return { servers: out };
}

export async function saveMcpServer(input, { configDir = DEFAULT_CONFIG_DIR(), repoRoot, env = process.env, secretStore = null } = {}) {
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const registry = await loadRegistry(configDir);
  const targetId = assertValidMcpId(String(input?.id || '').trim().toLowerCase());
  const existing = mergeServers(registry, repoRoot).find(s => s.id === targetId) || null;
  const normalized = normalizeServerInput({ ...input, id: targetId }, existing);
  registry.servers[targetId] = normalized;
  await saveRegistry(registry, configDir);
  if (typeof input?.authToken === 'string' && input.authToken.trim()) {
    await store.setSecret(tokenSecretName(targetId), input.authToken.trim());
  }
  if (input?.clearAuthToken === true) {
    await store.deleteSecret(tokenSecretName(targetId)).catch(() => {});
  }
  return (await listMcpServers({ configDir, repoRoot, env, secretStore: store })).servers.find(s => s.id === targetId);
}

export async function deleteMcpServer(id, { configDir = DEFAULT_CONFIG_DIR(), repoRoot, env = process.env, secretStore = null } = {}) {
  const safeId = assertValidMcpId(id);
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const registry = await loadRegistry(configDir);
  const isBuiltin = defaultBuiltinServers(repoRoot).some(s => s.id === safeId);
  if (isBuiltin) {
    // Soft-hide builtins so they can still be re-added later without editing code.
    registry.servers[safeId] = { ...(registry.servers[safeId] || {}), id: safeId, enabled: false, deleted: true };
  } else {
    delete registry.servers[safeId];
  }
  await saveRegistry(registry, configDir);
  await store.deleteSecret(tokenSecretName(safeId)).catch(() => {});
  return { ok: true, id: safeId, deleted: true };
}

async function withMcpClient(server, { configDir, env = process.env, secretStore, timeoutMs = 15_000, projectsRoot }, fn) {
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  let transport;
  if (server.transport === 'stdio') {
    const childEnv = { ...env };
    if (projectsRoot) childEnv.MOTION_STUDIO_PROJECTS_DIR = projectsRoot;
    transport = new StdioClientTransport({
      command: server.command,
      args: Array.isArray(server.args) ? server.args : [],
      env: childEnv,
      stderr: 'pipe'
    });
  } else {
    const url = validateProviderUrl(server.url, 'MCP server URL');
    const tok = await store.getSecret(tokenSecretName(server.id)).catch(() => null);
    transport = new StreamableHTTPClientTransport(new URL(url), tok ? {
      requestInit: { headers: { Authorization: 'Bearer ' + tok } }
    } : undefined);
  }
  const client = new Client({ name: 'motion-studio-hub', version: '1.0.0-alpha.1' });
  let handle = null;
  const timer = new Promise((_, reject) => {
    handle = setTimeout(() => reject(new Error(`MCP server "${server.id}" timed out after ${timeoutMs}ms.`)), timeoutMs);
    handle.unref?.();
  });
  try {
    await Promise.race([client.connect(transport), timer]);
    return await Promise.race([fn(client), timer]);
  } finally {
    if (handle) clearTimeout(handle);
    await client.close().catch(() => {});
  }
}

export async function probeMcpServer(id, opts = {}) {
  const safeId = assertValidMcpId(id);
  const { servers } = await listMcpServers(opts);
  const server = servers.find(s => s.id === safeId);
  if (!server) throw new Error('Unknown MCP server: ' + safeId);
  const result = await withMcpClient(server, opts, async client => {
    const listed = await client.listTools();
    const tools = (listed?.tools || []).map(t => ({
      name: t.name,
      description: t.description || '',
      inputSchema: t.inputSchema || { type: 'object', properties: {} },
      readOnlyHint: Boolean(t.annotations?.readOnlyHint)
    }));
    return { ok: true, id: safeId, name: server.name, transport: server.transport, toolCount: tools.length, tools };
  });
  return result;
}

export async function callMcpServerTool(id, toolName, args = {}, opts = {}) {
  const safeId = assertValidMcpId(id);
  if (typeof toolName !== 'string' || !toolName.trim()) throw new Error('toolName is required.');
  const { servers } = await listMcpServers(opts);
  const server = servers.find(s => s.id === safeId);
  if (!server) throw new Error('Unknown MCP server: ' + safeId);
  if (!server.enabled) throw new Error('MCP server "' + safeId + '" is disabled. Enable it in Settings -> Skills & MCP.');
  return withMcpClient(server, opts, async client => {
    return client.callTool({ name: toolName.trim(), arguments: args && typeof args === 'object' ? args : {} });
  });
}

export function buildClientMcpConfigs({ repoRoot, projectsRoot }) {
  const mainEntry = path.join(repoRoot, 'servers/mcp-server/src/index.mjs');
  const effectEntry = path.join(repoRoot, 'packages/effectcraft-mcp-server/src/index.mjs');
  const filmEntry = path.join(repoRoot, 'packages/filmcraft-mcp-server/src/index.mjs');
  const env = projectsRoot ? { MOTION_STUDIO_PROJECTS_DIR: projectsRoot } : {};
  const servers = {
    'motion-studio': { command: 'node', args: [mainEntry], ...(Object.keys(env).length ? { env } : {}) },
    'effectcraft-motion-studio': { command: 'node', args: [effectEntry], ...(Object.keys(env).length ? { env } : {}) },
    'filmcraft-motion-studio': { command: 'node', args: [filmEntry], ...(Object.keys(env).length ? { env } : {}) }
  };
  const escapeToml = s => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const codexToml = Object.entries(servers).map(([id, cfg]) => {
    const lines = [
      `[mcp_servers."${id}"]`,
      `command = "${escapeToml(cfg.command)}"`,
      `args = [${cfg.args.map(a => `"${escapeToml(a)}"`).join(', ')}]`
    ];
    if (cfg.env?.MOTION_STUDIO_PROJECTS_DIR) {
      lines.push(`[mcp_servers."${id}".env]`, `MOTION_STUDIO_PROJECTS_DIR = "${escapeToml(cfg.env.MOTION_STUDIO_PROJECTS_DIR)}"`);
    }
    return lines.join('\n');
  }).join('\n\n');
  const opencodeJson = JSON.stringify({
    mcp: Object.fromEntries(Object.entries(servers).map(([id, cfg]) => [id, {
      type: 'local',
      command: [cfg.command, ...cfg.args],
      ...(cfg.env ? { environment: cfg.env } : {}),
      enabled: true
    }]))
  }, null, 2);
  const genericJson = JSON.stringify({ mcpServers: servers }, null, 2);
  return {
    servers: Object.entries(servers).map(([id, cfg]) => ({ id, ...cfg })),
    clients: {
      claude: genericJson,
      cursor: genericJson,
      codex: codexToml,
      opencode: opencodeJson,
      generic: genericJson
    }
  };
}
