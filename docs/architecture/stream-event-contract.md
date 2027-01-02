# Stream Event Contract (`v1.0.0`)

Every event emitted by `apps/local-runtime/src/chat-routes.mjs` and `packages/agent-harness/src/event-stream.mjs` uses a normalized versioned envelope:

```json
{
  "schemaVersion": "1.0.0",
  "eventId": "turn-1700000000000:4:a1b2c3d4",
  "event": "tool.started",
  "type": "tool_call",
  "seq": 4,
  "runId": "turn-1700000000000",
  "sessionId": "sess_...",
  "ts": "2027-01-02T14:00:00.000Z"
}
```

- **Replay & deduplication:** `GET /api/chat/sessions/:id/events?since=<seq|eventId>` (also honors `Last-Event-ID`). Each session maintains a bounded in-memory ring (`maxEvents = 500`) with monotonic `seq`.
- **Safe reasoning policy:** Raw provider `reasoning_content` / `reasoning` is suppressed by default (`exposeRawReasoning: false`) and replaced by a single concise `assistant.reasoning.status` event per step.
- **Secret redaction:** Keys matching `api_key`, `auth_token`, `authorization`, `bearer`, `secret`, `password`, `private_key`, `cookie`, `signature` and known token prefixes (`sk-`, `AIza`, `gh*_`, `mst_`) are redacted before publishing or buffering.
- **Event mappings:** `turn_ack`/`session_start` → `run.started`, `text_delta` → `assistant.message.delta`, `reasoning_delta` → `assistant.reasoning.status`, `tool_call` → `tool.started`, `tool_running` → `tool.progress`, `tool_result` → `tool.completed`/`tool.failed`, `tool_approval_required` → `approval.required`, `turn_complete` → `run.completed`/`run.cancelled`/`run.failed`.
