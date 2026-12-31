// Phase 12: Scoped MCP project tokens, sliding-window rate limiting, audit log,
// motion://project/... resources, and prompt templates.
// Plaintext tokens are returned ONCE at creation and stored strictly as SHA-256
// hashes (timingSafeEqual comparison) in 0600 JSON files.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MCP_PERMISSION_SCOPES } from '../../core/src/contracts.mjs';

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_AUDIT_ENTRIES = 1000;

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function constantTimeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

async function atomicWriteJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export const MCP_PROMPT_TEMPLATES = Object.freeze([
  Object.freeze({
    name: 'create-explainer',
    description: 'Draft a Canonical Video IR explainer brief with scene pacing and engine routing.',
    arguments: ['topic', 'durationSeconds', 'audience'],
    template: ({ topic = 'product overview', durationSeconds = 30, audience = 'general' } = {}) =>
      `Plan a ${durationSeconds}s explainer video about "${topic}" for ${audience}. Emit validated Canonical Video IR scenes with integer frame timing, safe-area typography, and explicit engineHint routing.`
  }),
  Object.freeze({
    name: 'review-cut',
    description: 'Inspect QA, creative critique, and caption sync on an existing project.',
    arguments: ['projectId', 'preset'],
    template: ({ projectId = '', preset = 'editorial-saas' } = {}) =>
      `Review project "${projectId}" using the "${preset}" creative preset. Separate deterministic blockers from advisory findings and never waive timing, media, or rights checks.`
  }),
  Object.freeze({
    name: 'route-scenes',
    description: 'Assign scene layers across HyperFrames, EffectCraft, Blender, Three.js, and FFmpeg.',
    arguments: ['projectId'],
    template: ({ projectId = '' } = {}) =>
      `Inspect project "${projectId}" and route layers to the simplest capable local engine. Complete EffectCraft comps before FilmCraft assembly.`
  }),
  Object.freeze({
    name: 'repair-defects',
    description: 'Create a bounded compare-and-swap IR patch proposal for detected QA defects.',
    arguments: ['projectId', 'maxCycles'],
    template: ({ projectId = '', maxCycles = 2 } = {}) =>
      `Generate a reversible patch proposal for project "${projectId}" (maxCycles=${maxCycles}) targeting only affected scenes with zero new validation errors.`
  }),
  Object.freeze({
    name: 'prepare-delivery',
    description: 'Verify master/variants/stems/FCPXML handoff and SHA-256 receipts.',
    arguments: ['projectId'],
    template: ({ projectId = '' } = {}) =>
      `Run pre-export checks for project "${projectId}", verify FFprobe metadata and SHA-256 provenance receipts, and prepare delivery artifacts.`
  })
]);

export function renderMcpPrompt(name, args = {}) {
  const tpl = MCP_PROMPT_TEMPLATES.find(p => p.name === name);
  if (!tpl) {
    const err = new Error(`Unknown MCP prompt template: ${String(name)}`);
    err.code = 'PROMPT_NOT_FOUND';
    throw err;
  }
  return { name: tpl.name, description: tpl.description, text: tpl.template(args || {}) };
}

export function createMcpGovernance({ configDir = null } = {}) {
  const tokensFile = configDir ? path.join(configDir, 'mcp-tokens.json') : null;
  const auditFile = configDir ? path.join(configDir, 'mcp-audit.json') : null;
  let tokens = [];
  let audit = [];
  let loaded = false;
  const rateWindows = new Map(); // tokenId -> array of epoch ms

  async function load() {
    if (loaded) return;
    if (tokensFile) {
      try {
        const raw = JSON.parse(await readFile(tokensFile, 'utf8'));
        if (Array.isArray(raw?.tokens)) tokens = raw.tokens;
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
    if (auditFile) {
      try {
        const raw = JSON.parse(await readFile(auditFile, 'utf8'));
        if (Array.isArray(raw?.entries)) audit = raw.entries;
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
    loaded = true;
  }

  async function saveTokens() {
    if (tokensFile) await atomicWriteJson(tokensFile, { schemaVersion: '1.0.0', tokens });
  }
  async function saveAudit() {
    if (auditFile) await atomicWriteJson(auditFile, { schemaVersion: '1.0.0', entries: audit });
  }

  function sanitizeToken(rec) {
    const { tokenHash: _hidden, ...safe } = rec;
    return structuredClone(safe);
  }

  async function createToken({ label, clientName = 'external-agent', scopes = ['read'], projectIds = ['*'], rateLimitPerMin = 60, ttlHours = null } = {}) {
    await load();
    const safeLabel = String(label || '').trim().slice(0, 80);
    if (!safeLabel) throw new Error('Token label is required.');
    const normalizedScopes = [...new Set((Array.isArray(scopes) ? scopes : []).filter(s => MCP_PERMISSION_SCOPES.includes(s)))];
    if (!normalizedScopes.length) {
      throw new Error(`At least one valid scope is required (${MCP_PERMISSION_SCOPES.join(', ')}).`);
    }
    const normalizedProjects = [...new Set((Array.isArray(projectIds) ? projectIds : ['*']).map(String).filter(p => p === '*' || ID_RE.test(p)))];
    if (!normalizedProjects.length) throw new Error('projectIds must contain "*" or valid project IDs.');

    const plaintext = `mst_${randomBytes(24).toString('hex')}`;
    const createdAt = new Date().toISOString();
    const expiresAt = ttlHours && Number(ttlHours) > 0
      ? new Date(Date.now() + Number(ttlHours) * 3600 * 1000).toISOString()
      : null;

    const record = {
      id: `tok-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
      label: safeLabel,
      clientName: String(clientName || 'external-agent').slice(0, 60),
      tokenPrefix: plaintext.slice(0, 10) + '…',
      tokenHash: sha256Hex(plaintext),
      scopes: normalizedScopes,
      projectIds: normalizedProjects,
      rateLimitPerMin: Math.max(1, Math.min(600, Math.round(Number(rateLimitPerMin) || 60))),
      revoked: false,
      createdAt,
      expiresAt,
      lastUsedAt: null
    };
    tokens.push(record);
    await saveTokens();
    return { token: plaintext, record: sanitizeToken(record) };
  }

  async function listTokens() {
    await load();
    return tokens.slice().reverse().map(sanitizeToken);
  }

  async function revokeToken(id) {
    await load();
    const rec = tokens.find(t => t.id === id);
    if (!rec) return null;
    rec.revoked = true;
    rec.revokedAt = new Date().toISOString();
    await saveTokens();
    return sanitizeToken(rec);
  }

  async function rotateToken(id) {
    await load();
    const rec = tokens.find(t => t.id === id);
    if (!rec) return null;
    if (rec.revoked) {
      const err = new Error('Cannot rotate a revoked token. Create a new scoped token instead.');
      err.status = 409;
      throw err;
    }
    const plaintext = `mst_${randomBytes(24).toString('hex')}`;
    rec.tokenPrefix = plaintext.slice(0, 10) + '…';
    rec.tokenHash = sha256Hex(plaintext);
    rec.rotatedAt = new Date().toISOString();
    await saveTokens();
    await recordAudit({
      tokenId: rec.id,
      clientName: 'local-admin',
      toolName: 'mcp.token.rotate',
      scope: 'admin',
      projectId: null,
      allowed: true,
      reason: 'rotated'
    });
    return { token: plaintext, record: sanitizeToken(rec) };
  }

  async function recordAudit(entry) {
    await load();
    audit.push({
      ts: new Date().toISOString(),
      tokenId: entry.tokenId || null,
      clientName: entry.clientName || null,
      toolName: String(entry.toolName || 'unknown').slice(0, 120),
      scope: entry.scope || 'read',
      projectId: entry.projectId || null,
      allowed: Boolean(entry.allowed),
      reason: String(entry.reason || '').slice(0, 200)
    });
    if (audit.length > MAX_AUDIT_ENTRIES) {
      audit.splice(0, audit.length - MAX_AUDIT_ENTRIES);
    }
    await saveAudit();
  }

  async function listAudit({ tokenId = null, projectId = null, limit = 100 } = {}) {
    await load();
    const max = Math.max(1, Math.min(MAX_AUDIT_ENTRIES, Math.round(Number(limit) || 100)));
    return audit
      .filter(e => (!tokenId || e.tokenId === tokenId) && (!projectId || e.projectId === projectId))
      .slice(-max)
      .reverse();
  }

  async function authorizeOperation({ plaintextToken, scope = 'read', projectId = null, toolName = 'mcp.call', nowMs = Date.now() } = {}) {
    await load();
    if (!plaintextToken || typeof plaintextToken !== 'string') {
      await recordAudit({ toolName, scope, projectId, allowed: false, reason: 'missing-token' });
      return { allowed: false, status: 401, reason: 'missing-token' };
    }
    const candidateHash = sha256Hex(plaintextToken);
    const rec = tokens.find(t => constantTimeHexEqual(t.tokenHash, candidateHash));
    if (!rec) {
      await recordAudit({ toolName, scope, projectId, allowed: false, reason: 'invalid-token' });
      return { allowed: false, status: 401, reason: 'invalid-token' };
    }
    if (rec.revoked) {
      await recordAudit({ tokenId: rec.id, clientName: rec.clientName, toolName, scope, projectId, allowed: false, reason: 'revoked' });
      return { allowed: false, status: 403, reason: 'revoked' };
    }
    if (rec.expiresAt && Date.parse(rec.expiresAt) <= nowMs) {
      await recordAudit({ tokenId: rec.id, clientName: rec.clientName, toolName, scope, projectId, allowed: false, reason: 'expired' });
      return { allowed: false, status: 403, reason: 'expired' };
    }
    if (!rec.scopes.includes(scope) && !rec.scopes.includes('admin')) {
      await recordAudit({ tokenId: rec.id, clientName: rec.clientName, toolName, scope, projectId, allowed: false, reason: `missing-scope:${scope}` });
      return { allowed: false, status: 403, reason: `missing-scope:${scope}` };
    }
    if (projectId && !rec.projectIds.includes('*') && !rec.projectIds.includes(projectId)) {
      await recordAudit({ tokenId: rec.id, clientName: rec.clientName, toolName, scope, projectId, allowed: false, reason: 'project-out-of-scope' });
      return { allowed: false, status: 403, reason: 'project-out-of-scope' };
    }

    // Sliding 60s window rate limit
    const windowStart = nowMs - 60_000;
    const timestamps = (rateWindows.get(rec.id) || []).filter(ts => ts > windowStart);
    if (timestamps.length >= rec.rateLimitPerMin) {
      rateWindows.set(rec.id, timestamps);
      await recordAudit({ tokenId: rec.id, clientName: rec.clientName, toolName, scope, projectId, allowed: false, reason: 'rate-limited' });
      return { allowed: false, status: 429, reason: 'rate-limited' };
    }
    timestamps.push(nowMs);
    rateWindows.set(rec.id, timestamps);
    rec.lastUsedAt = new Date(nowMs).toISOString();
    await recordAudit({ tokenId: rec.id, clientName: rec.clientName, toolName, scope, projectId, allowed: true, reason: 'ok' });
    return { allowed: true, status: 200, reason: 'ok', token: sanitizeToken(rec) };
  }

  return { createToken, listTokens, revokeToken, rotateToken, authorizeOperation, listAudit, recordAudit };
}

export async function listMcpResources(projectsRoot) {
  let entries = [];
  try {
    entries = await readdir(projectsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const resources = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !ID_RE.test(entry.name)) continue;
    resources.push(
      { uri: `motion://project/${entry.name}/ir`, name: `${entry.name} Video IR`, mimeType: 'application/json' },
      { uri: `motion://project/${entry.name}/scenes`, name: `${entry.name} Scenes Summary`, mimeType: 'application/json' },
      { uri: `motion://project/${entry.name}/qa`, name: `${entry.name} QA Status`, mimeType: 'application/json' }
    );
  }
  return resources;
}

export async function readMcpResource(uri, { projectsRoot } = {}) {
  const m = /^motion:\/\/project\/([a-zA-Z0-9_-]{1,80})\/(ir|scenes|qa)$/.exec(String(uri || ''));
  if (!m) {
    const err = new Error(`Invalid MCP resource URI: ${String(uri)}`);
    err.code = 'INVALID_RESOURCE_URI';
    throw err;
  }
  const [, projectId, kind] = m;
  const projectDir = path.resolve(projectsRoot, projectId);
  const rel = path.relative(path.resolve(projectsRoot), projectDir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Resource path escapes projects root.');
  const doc = JSON.parse(await readFile(path.join(projectDir, 'project.json'), 'utf8'));
  if (kind === 'ir') return { uri, mimeType: 'application/json', data: doc };
  if (kind === 'scenes') {
    return {
      uri,
      mimeType: 'application/json',
      data: (doc.scenes || []).map(s => ({
        id: s.id,
        name: s.name,
        durationFrames: s.durationFrames,
        layerCount: (s.layers || []).length
      }))
    };
  }
  return { uri, mimeType: 'application/json', data: doc.qa || { status: 'not-run' } };
}
