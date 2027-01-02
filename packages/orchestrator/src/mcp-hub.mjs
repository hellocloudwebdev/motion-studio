import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { validateProviderUrl } from './provider-config.mjs';
import { createSecretStore } from './secret-store.mjs';
import { authorizeMcpToolCall } from '../../craft-mcp-client/src/index.mjs';
import { classifyMcpToolRisk } from '../../agent-harness/src/permissions.mjs';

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
      id: 'motion-studio-effectcraft',
      name: 'EffectCraft (Motion Studio)',
      description: '25 compositing, VFX, keyframe, template, and Lottie MCP tools.',
      transport: 'stdio',
      command: process.execPath,
      args: [path.join(repoRoot, 'scripts/craft-studio-mcp-launcher.mjs'), 'effectcraft'],
      url: '',
      enabled: true,
      builtin: true
    },
    {
      id: 'motion-studio-filmcraft',
      name: 'FilmCraft (Motion Studio)',
      description: '28 editorial timeline, audio mix, captions, TTS, and export MCP tools.',
      transport: 'stdio',
      command: process.execPath,
      args: [path.join(repoRoot, 'scripts/craft-studio-mcp-launcher.mjs'), 'filmcraft'],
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
    url = validateProviderUrl(String(raw?.url ?? existing?.url ?? '').trim(), { label: 'MCP server URL' });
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
  await invalidateMcpServerCache(targetId);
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
  await invalidateMcpServerCache(safeId);
  return { ok: true, id: safeId, deleted: true };
}

const mcpClientPool = new Map();
const mcpCatalogCache = new Map();
const CATALOG_CACHE_TTL_MS = 60_000;

function serverPoolKey(server, { configDir, projectsRoot, approvalPublicKey }) {
  const fp = JSON.stringify({
    id: server.id,
    transport: server.transport,
    command: server.command || '',
    args: server.args || [],
    url: server.url || '',
    configDir: configDir || '',
    projectsRoot: projectsRoot || '',
    hasPub: Boolean(approvalPublicKey)
  });
  return `${server.id}:${createHash('sha256').update(fp).digest('hex').slice(0, 12)}`;
}

export async function invalidateMcpServerCache(serverId = null) {
  for (const key of [...mcpCatalogCache.keys()]) {
    if (!serverId || key.startsWith(serverId + ':')) mcpCatalogCache.delete(key);
  }
  for (const [key, entry] of [...mcpClientPool.entries()]) {
    if (!serverId || key.startsWith(serverId + ':')) {
      mcpClientPool.delete(key);
      await entry.client.close().catch(() => {});
    }
  }
}

export async function closeAllMcpClients() {
  await invalidateMcpServerCache(null);
}

export function getCachedMcpToolInfo(serverId, toolName) {
  for (const [key, cached] of mcpCatalogCache.entries()) {
    if (!key.startsWith(serverId + ':')) continue;
    const found = cached?.result?.tools?.find(t => t.name === toolName);
    if (found) return found;
  }
  return null;
}

async function createConnectedMcpClient(server, { configDir, env = process.env, secretStore, timeoutMs = 15_000, projectsRoot, approvalPublicKey }) {
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  let transport;
  if (server.transport === 'stdio') {
    const childEnv = { ...env };
    if (projectsRoot) childEnv.MOTION_STUDIO_PROJECTS_DIR = projectsRoot;
    // Forward only the public verification key to child MCP servers, never any private signing key.
    if (typeof approvalPublicKey === 'string' && approvalPublicKey.trim()) {
      childEnv.MOTION_STUDIO_APPROVAL_PUBLIC_KEY = approvalPublicKey;
    }
    transport = new StdioClientTransport({
      command: server.command,
      args: Array.isArray(server.args) ? server.args : [],
      env: childEnv,
      stderr: 'pipe'
    });
  } else {
    const url = validateProviderUrl(server.url, { label: 'MCP server URL' });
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
    return client;
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  } finally {
    if (handle) clearTimeout(handle);
  }
}

async function withMcpClient(server, opts, fn) {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const reuse = opts.reuseClient !== false;
  const key = serverPoolKey(server, opts);
  let entry = reuse ? mcpClientPool.get(key) : null;
  if (!entry) {
    const client = await createConnectedMcpClient(server, opts);
    entry = { client, lastUsedAt: Date.now() };
    if (reuse) mcpClientPool.set(key, entry);
  } else {
    entry.lastUsedAt = Date.now();
  }
  const runWithTimer = async activeClient => {
    let handle = null;
    const timer = new Promise((_, reject) => {
      handle = setTimeout(() => reject(new Error(`MCP server "${server.id}" timed out after ${timeoutMs}ms.`)), timeoutMs);
      handle.unref?.();
    });
    try {
      return await Promise.race([fn(activeClient), timer]);
    } finally {
      if (handle) clearTimeout(handle);
    }
  };
  try {
    return await runWithTimer(entry.client);
  } catch (err) {
    if (reuse) {
      mcpClientPool.delete(key);
      await entry.client.close().catch(() => {});
      // One reconnect attempt only for transient closed-transport errors on read/probe calls.
      if (opts.allowReconnect !== false && /closed|not connected|EPIPE|broken pipe|EOF/i.test(String(err?.message || ''))) {
        const fresh = await createConnectedMcpClient(server, opts);
        const retryEntry = { client: fresh, lastUsedAt: Date.now() };
        mcpClientPool.set(key, retryEntry);
        return await runWithTimer(fresh);
      }
    }
    throw err;
  } finally {
    if (!reuse) await entry.client.close().catch(() => {});
  }
}

export async function probeMcpServer(id, opts = {}) {
  const safeId = assertValidMcpId(id);
  const { servers } = await listMcpServers(opts);
  const server = servers.find(s => s.id === safeId);
  if (!server) throw new Error('Unknown MCP server: ' + safeId);
  const key = serverPoolKey(server, opts);
  const cached = mcpCatalogCache.get(key);
  if (opts.useCacheOnly === true) return cached?.result || null;
  if (!opts.forceRefresh && cached && Date.now() - cached.at < CATALOG_CACHE_TTL_MS) {
    return cached.result;
  }
  const result = await withMcpClient(server, { ...opts, timeoutMs: opts.timeoutMs ?? 15_000 }, async client => {
    const listed = await client.listTools();
    const tools = (listed?.tools || []).map(t => {
      const annotations = t.annotations || {};
      return {
        name: t.name,
        description: t.description || '',
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
        annotations,
        readOnlyHint: Boolean(annotations.readOnlyHint),
        risk: classifyMcpToolRisk({ serverId: safeId, toolName: t.name, annotations })
      };
    });
    const catalogVersion = createHash('sha256')
      .update(JSON.stringify(tools.map(t => ({ name: t.name, risk: t.risk, inputSchema: t.inputSchema }))))
      .digest('hex')
      .slice(0, 16);
    return {
      ok: true,
      id: safeId,
      name: server.name,
      transport: server.transport,
      catalogVersion,
      discoveredAt: new Date().toISOString(),
      toolCount: tools.length,
      tools
    };
  });
  mcpCatalogCache.set(key, { at: Date.now(), result });
  return result;
}

const DEFAULT_HUB_CONSUMED_APPROVALS = new Set();

export async function callMcpServerTool(id, toolName, args = {}, opts = {}) {
  const safeId = assertValidMcpId(id);
  if (typeof toolName !== 'string' || !toolName.trim()) throw new Error('toolName is required.');
  const cleanToolName = toolName.trim();
  const cleanArgs = args && typeof args === 'object' ? args : {};
  const { servers } = await listMcpServers(opts);
  const server = servers.find(s => s.id === safeId);
  if (!server) throw new Error('Unknown MCP server: ' + safeId);
  if (!server.enabled) throw new Error('MCP server "' + safeId + '" is disabled. Enable it in Settings -> Skills & MCP.');

  // Route every call (including raw effectcraft/filmcraft and custom servers)
  // through the shared deny-by-default Ed25519 approval policy engine.
  const decision = authorizeMcpToolCall({
    serverId: safeId,
    toolName: cleanToolName,
    args: cleanArgs,
    approval: opts.approval ?? null,
    projectId: opts.projectId ?? null,
    runId: opts.runId ?? null,
    publicKey: opts.approvalPublicKey ?? null,
    env: opts.env || process.env,
    now: opts.now,
    consumedApprovals: opts.consumedApprovals ?? DEFAULT_HUB_CONSUMED_APPROVALS,
    consume: true
  });
  if (!decision.allowed) {
    return {
      isError: true,
      governanceGate: 'mcp-hub',
      serverId: safeId,
      toolName: cleanToolName,
      risk: decision.risk,
      reason: decision.reason,
      guidance: decision.guidance || null
    };
  }
  // Forward the human-signed approval inside arguments when calling a Studio
  // server mutation tool so downstream servers verify the same signature.
  const shouldForward = opts.approval && (opts.forwardApproval === true || server.builtin === true || /^(effectcraft|filmcraft)\./.test(cleanToolName));
  const forwardedArgs = shouldForward
    ? { ...cleanArgs, approval: opts.approval }
    : cleanArgs;
  return withMcpClient(server, opts, async client => {
    return client.callTool({ name: cleanToolName, arguments: forwardedArgs });
  });
}

export function buildClientMcpConfigs({ baseUrl = 'http://127.0.0.1:47831', authEnvVar = 'MOTION_STUDIO_MCP_TOKEN' } = {}) {
  const normalizedBase = validateProviderUrl(String(baseUrl || '').trim(), { label: 'MCP base URL' });
  const endpoint = normalizedBase.endsWith('/mcp') ? normalizedBase : normalizedBase + '/mcp';
  const envVar = /^[A-Z][A-Z0-9_]{1,63}$/.test(String(authEnvVar || '')) ? String(authEnvVar) : 'MOTION_STUDIO_MCP_TOKEN';
  const escapeToml = s => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const httpConfig = {
    type: 'http',
    url: endpoint,
    headers: { Authorization: `Bearer \${${envVar}}` }
  };
  const cursorConfig = {
    url: endpoint,
    headers: { Authorization: `Bearer \${${envVar}}` }
  };
  const claudeJson = JSON.stringify({ mcpServers: { 'motion-studio': httpConfig } }, null, 2);
  const cursorJson = JSON.stringify({ mcpServers: { 'motion-studio': cursorConfig } }, null, 2);
  const codexToml = [
    '[mcp_servers."motion-studio"]',
    `url = "${escapeToml(endpoint)}"`,
    `bearer_token_env_var = "${escapeToml(envVar)}"`
  ].join('\n');
  const opencodeJson = JSON.stringify({
    mcp: {
      'motion-studio': {
        type: 'remote',
        url: endpoint,
        headers: { Authorization: `Bearer {env:${envVar}}` },
        enabled: true
      }
    }
  }, null, 2);
  return {
    transport: 'http',
    endpoint,
    authEnvVar: envVar,
    servers: [{ id: 'motion-studio', transport: 'http', url: endpoint, authEnvVar: envVar }],
    clients: {
      claude: claudeJson,
      cursor: cursorJson,
      codex: codexToml,
      opencode: opencodeJson,
      generic: claudeJson
    }
  };
}
