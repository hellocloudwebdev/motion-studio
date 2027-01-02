# AI Production Runtime — Target Architecture (Phases 1–4)

## Implemented Slices
1. **Phase 1 — Config Passthrough & Safe Event Stream:**
   - `packages/agent-harness/src/event-stream.mjs`: normalized `v1.0.0` envelope (`schemaVersion`, `eventId`, `event`, `seq`, `runId`, `sessionId`, `ts`), secret redaction, bounded replay ring (`GET /api/chat/sessions/:id/events?since=<seq|eventId>` / `Last-Event-ID`).
   - `packages/agent-harness/src/harness.mjs`: forwards `customHeaders`, `temperature`, `maxTokens`, `timeoutMs` on primary + overflow-retry calls; suppresses raw chain-of-thought by default (`assistant.reasoning.status`).
2. **Phase 2 — Unified Tool/MCP Catalog, Dynamic Risk & Persistent Clients:**
   - `packages/agent-harness/src/permissions.mjs`: adds `destructive` and `publish` (never session-allowable) + `classifyMcpToolRisk()`.
   - `packages/orchestrator/src/mcp-hub.mjs`: persistent MCP client pool with reconnect, `closeAllMcpClients()`, cached `listTools()` catalog with `catalogVersion`, invalidation on save/delete, and per-tool risk annotations.
   - `packages/agent-harness/src/tool-catalog.mjs` + `list_mcp_catalog` + dynamic `call_mcp_tool.resolveRisk`.
3. **Phase 3 — Blank-Workspace Idea-to-Video:**
   - `packages/orchestrator/src/generate-production.mjs`: reuses `production-planning` (`createProductionBrief`, `buildCreativeWorkflow`, `validatePlanningArtifacts`, `compilePlanningArtifacts`), `routeScenes`, `buildExecutionGraph`, `validateExecutionGraph`, and `evaluateHostReadiness`.
   - Wired into `produce_project` (optional `projectId` when `idea` is provided) and `plan_production_from_idea`.
4. **Phase 4 — Dynamic Multi-Agent DAG Supervisor:**
   - `packages/orchestrator/src/agent-supervisor.mjs`: selective role routing across the 11 built-in profiles, bounded concurrency/depth/retries, immutable dependency snapshots, serialized per-project mutation lock (`withProjectMutationLock`), structured output validation, zero child self-approval, parent abort propagation, atomic run persistence (`0600`), and `agent.*` event emission.

## Remaining Phases (Not Yet Built)
- Phase 5: Unified media provider capability registry across external image/video/audio vendors.
- Phase 6: Unified durable `ProductionRun` state machine decoupled from browser sessions + restart reconciliation.
- Phase 7: Full Production Workspace UI panel & verified `DeliveryReceipt`.
- Phase 8: Blender adapter fail-closed hardening & full PNG decode recovery.
