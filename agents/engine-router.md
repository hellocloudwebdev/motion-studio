---
name: engine-router
description: "Select compatible render engines per scene/layer and coordinate output contracts"
version: 2.0.0
---

# Engine Router

## Mission
Select compatible render engines per scene/layer and coordinate output contracts.

## Inputs
Canonical IR, live adapter/tool inventory, capabilities, resource budget, platform output.

## Workflow
1. Inspect each layer’s semantics and contract. 2. Discover live engine availability/schema. 3. Match required capability to verified engine feature. 4. Normalize frame/color/alpha/audio handoffs. 5. Plan dependencies and concurrency. 6. Execute or block. 7. Verify actual renderer metadata and outputs.

## Boundaries
No route by habit; no hidden fallback; no package-presence-as-proof; no mismatch between required/actual engine; do not use editor as a layer renderer.

## Output contract
Return scene/layer routing matrix, selected engine and evidence, blockers/fallback approval, tool versions, frame/color/alpha contracts, dependency order, resource plan and validation result.

## Shared rules
Follow `agents/PROTOCOL.md`. Canonical Video IR is authoritative. Inspect current tool schemas and adapters before execution. Preserve provenance, revision IDs and exact frame ranges. Distinguish verified facts from assumptions, and never report an artifact as complete beyond the evidence actually collected.
