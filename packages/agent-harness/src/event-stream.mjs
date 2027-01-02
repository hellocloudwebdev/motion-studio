import { randomUUID } from 'node:crypto';

// Normalized, versioned event envelope for Motion Studio chat and production runs.
// Guarantees monotonic per-run sequence numbers, secret redaction, bounded replay
// for Last-Event-ID / cursor reconnect, and safe status summaries instead of raw
// chain-of-thought reasoning leakage.

export const EVENT_SCHEMA_VERSION = '1.0.0';

const LEGACY_TO_NORMALIZED = Object.freeze({
  turn_ack: 'run.started',
  session_start: 'run.started',
  active_context: 'run.updated',
  step_start: 'run.updated',
  context_compacted: 'run.updated',
  steer_applied: 'run.updated',
  queued_input_ready: 'run.updated',
  text_delta: 'assistant.message.delta',
  reasoning_delta: 'assistant.reasoning.status',
  tool_call: 'tool.started',
  tool_running: 'tool.progress',
  tool_result: 'tool.completed',
  tool_approval_required: 'approval.required',
  turn_complete: 'run.completed',
  error: 'stream.error'
});

const SECRET_KEY_RE = /(api[_-]?key|auth[_-]?token|authorization|bearer|secret|password|private[_-]?key|cookie|signature)/i;
const SECRET_VALUE_RE = /\b(sk-[a-zA-Z0-9_-]{16,}|AIza[a-zA-Z0-9_-]{20,}|gh[pousr]_[a-zA-Z0-9]{20,}|mst_[a-zA-Z0-9_-]{16,})\b/g;

export function redactEventPayload(value, depth = 0) {
  if (depth > 6) return '[truncated]';
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
      .replace(SECRET_VALUE_RE, '[redacted]');
  }
  if (Array.isArray(value)) return value.map(item => redactEventPayload(item, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[redacted]' : redactEventPayload(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function normalizeEventName(type, evt = {}) {
  if (type === 'tool_result' && evt.ok === false) return 'tool.failed';
  if (type === 'turn_complete') {
    if (evt.status === 'cancelled') return 'run.cancelled';
    if (evt.status === 'failed') return 'run.failed';
    return 'run.completed';
  }
  if (type === 'snapshot') {
    if (evt.status === 'cancelled') return 'run.cancelled';
    if (evt.status === 'failed') return 'run.failed';
    if (evt.status === 'awaiting-approval') return 'approval.required';
    return 'run.completed';
  }
  return LEGACY_TO_NORMALIZED[type] || String(type || 'run.updated');
}

export function summarizeSafeReasoningStatus(step = 1) {
  return step <= 1 ? 'Reviewing your request and context…' : `Planning step ${step}…`;
}

export function createRunEventBuffer({ maxEvents = 500 } = {}) {
  const cap = Math.max(10, Math.min(5000, Number(maxEvents) || 500));
  const items = [];
  let seq = 0;

  return {
    get latestSeq() { return seq; },
    append(rawEvt, { runId = null, sessionId = null, correlationId = null, causationId = null } = {}) {
      seq += 1;
      const safe = redactEventPayload(rawEvt && typeof rawEvt === 'object' ? rawEvt : { type: 'run.updated', message: String(rawEvt) });
      const normalizedType = safe.event || normalizeEventName(safe.type, safe);
      const envelope = {
        ...safe,
        schemaVersion: EVENT_SCHEMA_VERSION,
        eventId: safe.eventId || `${runId || sessionId || 'run'}:${seq}:${randomUUID().slice(0, 8)}`,
        event: normalizedType,
        seq,
        runId: safe.runId || runId || null,
        sessionId: safe.sessionId || sessionId || null,
        ts: safe.ts || new Date().toISOString(),
        ...(correlationId || safe.correlationId ? { correlationId: safe.correlationId || correlationId } : {}),
        ...(causationId || safe.causationId ? { causationId: safe.causationId || causationId } : {})
      };
      items.push(envelope);
      if (items.length > cap) items.splice(0, items.length - cap);
      return envelope;
    },
    replaySince(cursor = null) {
      if (cursor === null || cursor === undefined || cursor === '') {
        return { events: [...items], resumedFrom: 0, latestSeq: seq, truncated: items.length > 0 && items[0].seq > 1 };
      }
      const raw = String(cursor).trim();
      const asNum = Number(raw);
      if (Number.isInteger(asNum) && asNum >= 0) {
        return {
          events: items.filter(e => e.seq > asNum),
          resumedFrom: asNum,
          latestSeq: seq,
          truncated: items.length > 0 && items[0].seq > asNum + 1
        };
      }
      const idx = items.findIndex(e => e.eventId === raw);
      if (idx >= 0) {
        return { events: items.slice(idx + 1), resumedFrom: items[idx].seq, latestSeq: seq, truncated: false };
      }
      return { events: [...items], resumedFrom: 0, latestSeq: seq, truncated: items.length > 0 && items[0].seq > 1 };
    },
    snapshot() {
      return [...items];
    }
  };
}
