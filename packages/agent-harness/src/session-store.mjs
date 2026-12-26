import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Persistent chat/agent sessions stored as atomic 0600 JSON files under
// ~/.motion-studio-sessions (configurable sessionsDir). Never persists raw API
// keys or bearer tokens — only provider id, model name, messages, tool traces,
// and pending approval state.

const DEFAULT_SESSIONS_DIR = () => path.join(os.homedir(), '.motion-studio-sessions');
const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,79}$/;

export function assertValidSessionId(id) {
  if (typeof id !== 'string' || !SESSION_ID_PATTERN.test(id)) {
    throw new Error('Invalid session id.');
  }
  return id;
}

function sessionPath(id, sessionsDir = DEFAULT_SESSIONS_DIR()) {
  const safeId = assertValidSessionId(id);
  const resolved = path.resolve(sessionsDir, safeId + '.json');
  const rel = path.relative(path.resolve(sessionsDir), resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Session path escaped sessionsDir.');
  return resolved;
}

export async function createSession({
  title = 'New Motion Studio Chat',
  mode = 'build',
  permissionMode = 'ask',
  projectId = null,
  provider = null,
  model = null,
  sessionsDir = DEFAULT_SESSIONS_DIR()
} = {}) {
  const now = new Date().toISOString();
  const session = {
    schemaVersion: '1.0',
    id: 'sess-' + randomUUID().slice(0, 12),
    title: String(title || 'New Chat').trim().slice(0, 120),
    mode: mode === 'plan' ? 'plan' : 'build',
    permissionMode: permissionMode === 'allow-workspace' ? 'allow-workspace' : 'ask',
    projectId: typeof projectId === 'string' && projectId.trim() ? projectId.trim() : null,
    provider: typeof provider === 'string' ? provider : null,
    model: typeof model === 'string' ? model : null,
    messages: [],
    pendingApproval: null,
    usage: { inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0 },
    createdAt: now,
    updatedAt: now
  };
  await saveSession(session, { sessionsDir });
  return session;
}

export async function loadSession(id, { sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  const raw = await readFile(sessionPath(id, sessionsDir), 'utf8');
  return JSON.parse(raw);
}

export async function saveSession(session, { sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  const file = sessionPath(session?.id, sessionsDir);
  await mkdir(sessionsDir, { recursive: true, mode: 0o700 });
  const updated = { ...session, updatedAt: new Date().toISOString() };
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  await writeFile(tmp, JSON.stringify(updated, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, file);
  await chmod(file, 0o600).catch(() => {});
  return updated;
}

export async function listSessions({ sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  const entries = await readdir(sessionsDir, { withFileTypes: true }).catch(() => []);
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const data = JSON.parse(await readFile(path.join(sessionsDir, entry.name), 'utf8'));
      items.push({
        id: data.id,
        title: data.title,
        mode: data.mode,
        permissionMode: data.permissionMode,
        projectId: data.projectId ?? null,
        provider: data.provider ?? null,
        model: data.model ?? null,
        messageCount: Array.isArray(data.messages) ? data.messages.length : 0,
        hasPendingApproval: Boolean(data.pendingApproval),
        updatedAt: data.updatedAt,
        createdAt: data.createdAt
      });
    } catch {}
  }
  return items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export async function deleteSession(id, { sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  await rm(sessionPath(id, sessionsDir), { force: true });
  return { deleted: true, id };
}

export async function forkSession(id, { title = null, sessionsDir = DEFAULT_SESSIONS_DIR() } = {}) {
  const source = await loadSession(id, { sessionsDir });
  const copy = await createSession({
    title: title || (source.title + ' (fork)').slice(0, 120),
    mode: source.mode,
    permissionMode: source.permissionMode,
    projectId: source.projectId,
    provider: source.provider,
    model: source.model,
    sessionsDir
  });
  copy.messages = structuredClone(source.messages || []);
  copy.usage = structuredClone(source.usage || { inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0 });
  return saveSession(copy, { sessionsDir });
}

export function compactSessionMessages(messages, maxMessages = 40) {
  if (!Array.isArray(messages) || messages.length <= maxMessages) return messages || [];
  // Keep the earliest user goal plus the most recent window, never splitting
  // an assistant tool-call message from its immediately following tool results.
  const head = messages.slice(0, 1);
  let start = messages.length - (maxMessages - 1);
  while (start < messages.length && messages[start]?.role === 'tool') start += 1;
  return [...head, ...messages.slice(start)];
}
