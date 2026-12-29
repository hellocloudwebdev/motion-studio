import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { argumentDigest, stableStringify } from '../../craft-mcp-client/src/approval.mjs';

// SQLite-backed operation log for live Craft studio sessions using Node 24's
// built-in `node:sqlite` (DatabaseSync, zero external dependencies).
// Records every AI intent, command batch, approval identity, undo state ids,
// unknown-outcome inspection state, and emits live events for SSE streaming.

const VALID_APPS = new Set(['effectcraft', 'filmcraft', 'studio']);
const VALID_STATUSES = new Set([
  'pending',
  'paused',
  'running',
  'succeeded',
  'failed',
  'unknown_outcome',
  'reconciled',
  'undone',
  'denied'
]);

function safeJsonParse(raw, fallback = null) {
  if (raw === null || raw === undefined) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

function rowToOp(row) {
  if (!row) return null;
  return {
    seq: row.seq,
    opId: row.op_id,
    projectId: row.project_id,
    sessionId: row.session_id,
    app: row.app,
    intentLabel: row.intent_label,
    toolName: row.tool_name,
    args: safeJsonParse(row.args_json, {}),
    argsSha256: row.args_sha256,
    risk: row.risk,
    approvalId: row.approval_id,
    approvedBy: row.approved_by,
    status: row.status,
    historyStateBefore: row.history_state_before,
    historyStateAfter: row.history_state_after,
    result: safeJsonParse(row.result_json, null),
    error: row.error_text,
    previewPngPath: row.preview_png_path,
    undoneAt: row.undone_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function rowToSessionState(row) {
  if (!row) return null;
  return {
    key: row.key,
    projectId: row.project_id,
    app: row.app,
    paused: row.paused === 1,
    lastHistoryStateId: row.last_history_state_id,
    lastProjectPath: row.last_project_path,
    updatedAt: row.updated_at
  };
}

function stateKey(projectId, app) {
  return projectId + ':' + app;
}

export function createOpLog({ dbPath = ':memory:' } = {}) {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS operations (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      op_id TEXT UNIQUE NOT NULL,
      project_id TEXT NOT NULL,
      session_id TEXT,
      app TEXT NOT NULL CHECK (app IN ('effectcraft', 'filmcraft', 'studio')),
      intent_label TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      args_json TEXT NOT NULL,
      args_sha256 TEXT NOT NULL,
      risk TEXT NOT NULL,
      approval_id TEXT,
      approved_by TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending', 'paused', 'running', 'succeeded', 'failed', 'unknown_outcome', 'reconciled', 'undone', 'denied')),
      history_state_before TEXT,
      history_state_after TEXT,
      result_json TEXT,
      error_text TEXT,
      preview_png_path TEXT,
      undone_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_operations_project_seq ON operations (project_id, seq);
    CREATE INDEX IF NOT EXISTS idx_operations_project_app_status ON operations (project_id, app, status, seq);
    CREATE TABLE IF NOT EXISTS session_state (
      key TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      app TEXT NOT NULL,
      paused INTEGER NOT NULL DEFAULT 0,
      last_history_state_id TEXT,
      last_project_path TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);

  const insertOpStmt = db.prepare(`
    INSERT INTO operations (
      op_id, project_id, session_id, app, intent_label, tool_name,
      args_json, args_sha256, risk, approval_id, approved_by, status,
      history_state_before, history_state_after, result_json, error_text,
      preview_png_path, undone_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const getByOpIdStmt = db.prepare('SELECT * FROM operations WHERE op_id = ?');
  const getStateStmt = db.prepare('SELECT * FROM session_state WHERE key = ?');
  const upsertStateStmt = db.prepare(`
    INSERT INTO session_state (key, project_id, app, paused, last_history_state_id, last_project_path, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      paused = excluded.paused,
      last_history_state_id = excluded.last_history_state_id,
      last_project_path = excluded.last_project_path,
      updated_at = excluded.updated_at
  `);

  function recordOp({
    opId = randomUUID(),
    projectId,
    sessionId = null,
    app,
    intentLabel,
    toolName,
    args = {},
    risk = 'mutate',
    approvalId = null,
    approvedBy = null,
    status = 'pending',
    historyStateBefore = null,
    historyStateAfter = null,
    result = null,
    error = null,
    previewPngPath = null,
    now = new Date().toISOString()
  } = {}) {
    if (!projectId || typeof projectId !== 'string') throw new Error('projectId is required.');
    if (!VALID_APPS.has(app)) throw new Error('app must be effectcraft, filmcraft, or studio.');
    if (!intentLabel || typeof intentLabel !== 'string') throw new Error('intentLabel is required.');
    if (!toolName || typeof toolName !== 'string') throw new Error('toolName is required.');
    if (!VALID_STATUSES.has(status)) throw new Error('Invalid op status: ' + String(status));
    const argsJson = stableStringify(args ?? {});
    const argsSha256 = argumentDigest(args ?? {});
    insertOpStmt.run(
      opId,
      projectId,
      sessionId,
      app,
      intentLabel.slice(0, 300),
      toolName,
      argsJson,
      argsSha256,
      String(risk || 'mutate'),
      approvalId,
      approvedBy,
      status,
      historyStateBefore !== null && historyStateBefore !== undefined ? String(historyStateBefore) : null,
      historyStateAfter !== null && historyStateAfter !== undefined ? String(historyStateAfter) : null,
      result !== null && result !== undefined ? JSON.stringify(result) : null,
      error !== null && error !== undefined ? String(error).slice(0, 4000) : null,
      previewPngPath,
      status === 'undone' ? now : null,
      now,
      now
    );
    const saved = rowToOp(getByOpIdStmt.get(opId));
    emitter.emit('op', { kind: 'created', op: saved });
    return saved;
  }

  function updateOp(opId, patch = {}) {
    const existing = getByOpIdStmt.get(opId);
    if (!existing) throw new Error('Unknown opId: ' + opId);
    const now = patch.now || new Date().toISOString();
    const nextStatus = patch.status !== undefined ? patch.status : existing.status;
    if (!VALID_STATUSES.has(nextStatus)) throw new Error('Invalid op status: ' + String(nextStatus));
    const nextApprovalId = patch.approvalId !== undefined ? patch.approvalId : existing.approval_id;
    const nextApprovedBy = patch.approvedBy !== undefined ? patch.approvedBy : existing.approved_by;
    const nextBefore = patch.historyStateBefore !== undefined
      ? (patch.historyStateBefore === null ? null : String(patch.historyStateBefore))
      : existing.history_state_before;
    const nextAfter = patch.historyStateAfter !== undefined
      ? (patch.historyStateAfter === null ? null : String(patch.historyStateAfter))
      : existing.history_state_after;
    const nextResult = patch.result !== undefined
      ? (patch.result === null ? null : JSON.stringify(patch.result))
      : existing.result_json;
    const nextError = patch.error !== undefined
      ? (patch.error === null ? null : String(patch.error).slice(0, 4000))
      : existing.error_text;
    const nextPreview = patch.previewPngPath !== undefined ? patch.previewPngPath : existing.preview_png_path;
    const nextUndoneAt = patch.undoneAt !== undefined
      ? patch.undoneAt
      : (nextStatus === 'undone' ? (existing.undone_at || now) : existing.undone_at);
    db.prepare(`
      UPDATE operations SET
        status = ?,
        approval_id = ?,
        approved_by = ?,
        history_state_before = ?,
        history_state_after = ?,
        result_json = ?,
        error_text = ?,
        preview_png_path = ?,
        undone_at = ?,
        updated_at = ?
      WHERE op_id = ?
    `).run(nextStatus, nextApprovalId, nextApprovedBy, nextBefore, nextAfter, nextResult, nextError, nextPreview, nextUndoneAt, now, opId);
    const updated = rowToOp(getByOpIdStmt.get(opId));
    emitter.emit('op', { kind: 'updated', op: updated });
    return updated;
  }

  function getOp(opId) {
    return rowToOp(getByOpIdStmt.get(opId));
  }

  function listOps({ projectId = null, app = null, status = null, afterSeq = 0, limit = 200 } = {}) {
    const clauses = [];
    const params = [];
    if (projectId) { clauses.push('project_id = ?'); params.push(projectId); }
    if (app) { clauses.push('app = ?'); params.push(app); }
    if (status) { clauses.push('status = ?'); params.push(status); }
    if (Number.isInteger(afterSeq) && afterSeq > 0) { clauses.push('seq > ?'); params.push(afterSeq); }
    const safeLimit = Math.min(1000, Math.max(1, Number(limit) || 200));
    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    const rows = db.prepare(`SELECT * FROM operations ${where} ORDER BY seq ASC LIMIT ?`).all(...params, safeLimit);
    return rows.map(rowToOp);
  }

  function getLatestUndoableOp({ projectId, app }) {
    const row = db.prepare(`
      SELECT * FROM operations
      WHERE project_id = ? AND app = ? AND status = 'succeeded'
        AND risk != 'read' AND history_state_before IS NOT NULL
      ORDER BY seq DESC
      LIMIT 1
    `).get(projectId, app);
    return rowToOp(row);
  }

  function findUnknownOutcomeOps({ projectId = null, app = null } = {}) {
    const clauses = ["status = 'unknown_outcome'"];
    const params = [];
    if (projectId) { clauses.push('project_id = ?'); params.push(projectId); }
    if (app) { clauses.push('app = ?'); params.push(app); }
    return db.prepare(`SELECT * FROM operations WHERE ${clauses.join(' AND ')} ORDER BY seq ASC`).all(...params).map(rowToOp);
  }

  function getSessionState(projectId, app) {
    return rowToSessionState(getStateStmt.get(stateKey(projectId, app))) || {
      key: stateKey(projectId, app),
      projectId,
      app,
      paused: false,
      lastHistoryStateId: null,
      lastProjectPath: null,
      updatedAt: null
    };
  }

  function patchSessionState(projectId, app, patch = {}) {
    const prev = getSessionState(projectId, app);
    const now = patch.now || new Date().toISOString();
    const nextPaused = patch.paused !== undefined ? Boolean(patch.paused) : prev.paused;
    const nextHist = patch.lastHistoryStateId !== undefined
      ? (patch.lastHistoryStateId === null ? null : String(patch.lastHistoryStateId))
      : prev.lastHistoryStateId;
    const nextPath = patch.lastProjectPath !== undefined ? patch.lastProjectPath : prev.lastProjectPath;
    upsertStateStmt.run(stateKey(projectId, app), projectId, app, nextPaused ? 1 : 0, nextHist, nextPath, now);
    const saved = getSessionState(projectId, app);
    emitter.emit('state', saved);
    return saved;
  }

  function setPaused(projectId, app, paused) {
    return patchSessionState(projectId, app, { paused });
  }

  function isPaused(projectId, app) {
    return getSessionState(projectId, app).paused;
  }

  function setLastHistoryState(projectId, app, historyStateId) {
    return patchSessionState(projectId, app, { lastHistoryStateId: historyStateId });
  }

  function subscribe(listener) {
    const onOp = evt => listener({ type: 'op', ...evt });
    const onState = state => listener({ type: 'session_state', state });
    emitter.on('op', onOp);
    emitter.on('state', onState);
    return () => {
      emitter.off('op', onOp);
      emitter.off('state', onState);
    };
  }

  function close() {
    db.close();
  }

  return {
    dbPath,
    recordOp,
    updateOp,
    getOp,
    listOps,
    getLatestUndoableOp,
    findUnknownOutcomeOps,
    getSessionState,
    patchSessionState,
    setPaused,
    isPaused,
    setLastHistoryState,
    subscribe,
    close
  };
}
