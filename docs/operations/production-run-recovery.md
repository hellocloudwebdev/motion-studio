# ProductionRun Recovery & Rollback Guide

## Startup Reconciliation

On server listen, `productionRunRoutes.reconcileOnStartup()` runs `recoverStuckRuns(runsRoot)`:
1. Corrupt checkpoint JSON files are returned safely as `corruptCheckpoint: true`, `recoverable: true`.
2. Pending approvals remain in `waiting_for_approval` (never auto-approved).
3. Runs with `cancelRequested: true` finish transition to `cancelled`.
4. Active runs with expired leases move to `paused` and emit `run.recovered_stale_lease`.

## Manual Recovery Endpoints (Bearer Auth Required)

- `GET /api/production-runs` — list runs (optional `?projectId=`, `?status=`).
- `GET /api/production-runs/:runId/events?since=<seq|eventId>` — replay missed events.
- `POST /api/production-runs/reconcile` — run stale-lease reconciliation sweep.
- `POST /api/production-runs/:runId/pause` / `/resume` / `/retry` / `/cancel`.
- `POST /api/production-runs/:runId/approve` — digest-bound user approval/denial.

## Feature Flags & Rollback

| Env Var | Default | Effect when disabled |
|---|---|---|
| `MOTION_STUDIO_ENABLE_DURABLE_RUNS` | enabled | Set `0` or `false` to return `503` on `/api/production-runs*` without deleting stored run files. |
| `MOTION_STUDIO_ALLOW_BLENDER_FALLBACK` | disabled | Set `1` only to opt into EEVEE fallback when Cycles is missing; default fails closed. |

No destructive database migrations are required; removing or disabling the feature flag leaves all existing projects and `run-state.json` files intact.
