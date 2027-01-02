import { createHash } from 'node:crypto';
import { classifyMcpToolRisk } from './permissions.mjs';

// Unified Tool & Capability Catalog merging native Motion Studio tools,
// first-party MCP tools, and connected MCP servers with exact JSON schemas,
// version hashes, health state, and risk classification.

export function computeCatalogVersion(entries) {
  const sorted = [...entries]
    .map(e => ({ id: e.toolId, risk: e.risk, schema: e.inputSchema || {} }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 16);
}

export function buildUnifiedToolCatalog({
  nativeTools = [],
  mcpServers = [],
  probedServers = {},
  policyOverrides = {}
} = {}) {
  const entries = [];
  const serverHealth = {};

  for (const tool of nativeTools) {
    if (!tool?.name) continue;
    entries.push({
      toolId: `native:${tool.name}`,
      source: 'native',
      serverId: 'motion-studio-native',
      name: tool.name,
      description: String(tool.description || ''),
      inputSchema: tool.parameters || { type: 'object', properties: {} },
      risk: tool.risk || 'write',
      health: 'ready',
      discoveredAt: new Date().toISOString()
    });
  }

  for (const srv of mcpServers) {
    if (!srv?.id) continue;
    const probed = probedServers[srv.id] || null;
    if (!srv.enabled) {
      serverHealth[srv.id] = { state: 'disabled', toolCount: 0 };
      continue;
    }
    if (!probed || probed.error) {
      serverHealth[srv.id] = { state: 'offline', toolCount: 0, error: probed?.error || 'not-probed' };
      continue;
    }
    const list = Array.isArray(probed.tools) ? probed.tools : [];
    serverHealth[srv.id] = { state: 'online', toolCount: list.length, version: probed.catalogVersion || null };
    for (const tool of list) {
      if (!tool?.name) continue;
      const risk = tool.risk || classifyMcpToolRisk({
        serverId: srv.id,
        toolName: tool.name,
        annotations: tool.annotations || { readOnlyHint: tool.readOnlyHint },
        policyOverrides
      });
      entries.push({
        toolId: `mcp:${srv.id}:${tool.name}`,
        source: srv.builtin ? 'first-party-mcp' : 'connected-mcp',
        serverId: srv.id,
        name: tool.name,
        description: String(tool.description || ''),
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        risk,
        health: 'ready',
        discoveredAt: probed.discoveredAt || new Date().toISOString()
      });
    }
  }

  return {
    schemaVersion: '1.0.0',
    catalogVersion: computeCatalogVersion(entries),
    updatedAt: new Date().toISOString(),
    serverHealth,
    entries
  };
}

export function resolveCatalogEntry(catalog, toolId) {
  if (!catalog?.entries?.length || !toolId) return null;
  return catalog.entries.find(e => e.toolId === toolId) || null;
}

export function filterCatalogForAgent(catalog, { allowTools = null, allowedRisks = null, query = '' } = {}) {
  const allowSet = Array.isArray(allowTools) ? new Set(allowTools) : null;
  const riskSet = Array.isArray(allowedRisks) ? new Set(allowedRisks) : null;
  const q = String(query || '').trim().toLowerCase();
  return (catalog?.entries || []).filter(entry => {
    if (allowSet && !allowSet.has(entry.toolId) && !allowSet.has(entry.name)) return false;
    if (riskSet && !riskSet.has(entry.risk)) return false;
    if (q && !`${entry.toolId} ${entry.name} ${entry.description}`.toLowerCase().includes(q)) return false;
    return true;
  });
}
