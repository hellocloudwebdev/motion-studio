# AI Production Runtime Acceptance Report

## Phases 1 → 8 Automated Coverage

| Area | Test File(s) | Status |
|---|---|---|
| Event stream, config passthrough, safe reasoning & replay | `packages/agent-harness/src/event-stream.test.mjs`, `apps/local-runtime/test/runtime.test.mjs` | Automated |
| Unified tool/MCP catalog, risk classification, pooling | `packages/agent-harness/src/tool-catalog.test.mjs`, `packages/orchestrator/src/mcp-hub.test.mjs` | Automated |
| Blank-workspace idea-to-IR generation | `packages/orchestrator/src/generate-production.test.mjs` | Automated |
| Dynamic specialist DAG supervisor & locking | `packages/orchestrator/src/agent-supervisor.test.mjs` | Automated |
| Media capability registry, paid guard, idempotency, error redaction | `packages/asset-providers/src/capability-registry.test.mjs` | Automated |
| Durable `ProductionRun`, recovery, approvals, cancel survival, corrupt checkpoint | `packages/orchestrator/src/production-run.test.mjs` | Automated |
| Verified `DeliveryReceipt` (missing/empty/unplayable/valid) | `packages/delivery-manager/src/delivery-receipt.test.mjs` | Automated |
| Blender PNG structural integrity & honest recipe labels | `packages/blender-adapter/src/hardening.test.mjs`, `packages/blender-adapter/src/advanced.test.mjs` | Automated |
| Security invariants (`shell: false`, zero `exec`/`execSync`) & tool-count docs | `scripts/security-invariants.test.mjs`, `scripts/check-tool-count-docs.test.mjs` | Automated |

## Known Limitations / Manual Follow-Up

- Live Blender renders (`cycles`, `ptcache.bake_all`, PNG recovery) are skipped automatically when `blender` is not on `PATH` in the test shell.
- External paid providers (`openrouter-image`, `pexels-stock`, `custom-http-media`, `fish-audio-tts`) are verified with fake/contract tests only; live smoke tests remain opt-in to avoid unexpected spend.
- Blender procedural recipes (`scatter-grid`, `radial-array`, `bevel-extrude`, `smooth-subdiv`) compile to native Blender 5.x `GeometryNodeTree` graphs (`RECIPE_IMPLEMENTATION_KIND = 'geometry-nodes'`) and are verified live on Blender 5.3.1.
- Local `kokoro-82m-filmcraft` supports both Hugging Face PyTorch (`.pth`/`.pt`) and ONNX (`int8`/`fp16`/fp32 `.onnx` + `voices-v1.0.bin`) layouts; optional Python/espeak-ng runtime dependencies stay user-installed.
