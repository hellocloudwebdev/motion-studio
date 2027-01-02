# Durable ProductionRun State Machine

Source of truth: [production-run.mjs](../../packages/orchestrator/src/production-run.mjs).

## Pipeline Stages

`queued` → `briefing` → `planning` → `planning_validation` → `asset_preparation` → `scene_authoring` → `project_compilation` → `project_validation` → `host_readiness` → `execution` → `rendering` → `technical_qa` → `visual_qa` → `repair` (bounded loop) → `editorial_assembly` → `packaging` → `delivery_verification` → `completed`.

## Durable Side States

- `waiting_for_approval`: persists across runtime restarts; blocks forward progression until digest-matching user/operator approval.
- `waiting_for_provider`: tracks submitted external paid job IDs so restarts reconcile before retrying.
- `waiting_for_host`: tracks missing external render hosts/tools.
- `paused`: also applied by `recoverStuckRuns()` when an active run lease expires.
- `cancelling` / `cancelled`: durable `cancelRequested` flag survives runtime restart and blocks retries/advancement.
- `failed`: includes structured `lastError` or `corruptCheckpoint: true` when JSON parsing fails.

## Invariants

- Forward stage skipping requires an explicit `skipReason`.
- Transitioning to `completed` requires a `DeliveryReceipt` with `verified: true`, `playable: true`, and a 64-hex `sha256`.
- Child agents and supervisors cannot resolve their own approvals (`actor` must be `user` or `operator` with matching digest).
- Events are assigned monotonic `seq` numbers for replay (`replayRunEvents(run, cursor)`).
- Writes are atomic (`tmp` + `rename`, mode `0600`).
