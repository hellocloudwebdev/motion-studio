# Motion Studio — Self-Contained Antigravity Implementation Handoff

**Repository:** `hellocloudwebdev/motion-studio` (audited baseline commit `35bd8b6f2d48e52e29d5a2faec9cb24975c6f0e1`, `1.0.0-alpha.1`)
**Runtime:** Pure-ESM Node.js 24+ monorepo (29 packages under `packages/*`, 3 apps under `apps/*`, 3 MCP servers, 105 `*.test.mjs` files, 6 pinned root dependencies)
**How to use this file:** Drop `ANTIGRAVITY_HANDOFF.md` into your repo (e.g., `docs/ANTIGRAVITY_HANDOFF.md`) and run the per-phase prompts in **Section 5** one phase at a time.

---

## 1. Non-Negotiable Guardrails (Read Before Editing Any File)

### MUST PRESERVE (Do Not Rewrite or Break)
1. **Canonical Video Project IR `1.0.0` (`packages/core`):** Keep `schemaVersion: "1.0.0"`, rational `frameRate { numerator, denominator }`, integer frame timing, path-safe `ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/`, namespaced `extensions` (`validateExtensionNamespace`), lossless `0.9.0 -> 1.0.0` migrations (`packages/core/src/document-migrations.mjs`), deterministic SHA-256 hashing (`projectIrSha256` in `patch.mjs`), undo/redo (`history-stack.mjs`), backup/restore (`project-backup.mjs`), and `animation-evaluator.mjs`.
2. **Existing MCP Tool Surfaces:** Keep all **56 `video.*`** tools in `servers/mcp-server/src/register-tools.mjs` (including synchronous `video.render_project`), all **25 `effectcraft.*`** tools in `packages/effectcraft-mcp-server/src/index.mjs`, and all **28 `filmcraft.*`** tools in `packages/filmcraft-mcp-server/src/index.mjs` backward compatible.
3. **Shared Media, QA, Repair & Asset Packages:** Reuse `packages/ffmpeg`, `packages/core/src/render-qa.mjs`, `packages/render-manager/src/media-analysis.mjs`, `packages/repair-executor` (`maxCycles: 2`, `GAIN_BUDGET_DB`), `packages/asset-providers` (`generate-music-bed.mjs`, `generate-sfx.mjs`), and `packages/speech-adapter`.
4. **Security Controls:** Keep `scripts/security-invariants.test.mjs` passing across all existing and new code (zero `child_process.exec`, `execSync`, or `shell: true`), preserve Ed25519 human-signed approvals (`packages/craft-mcp-client/src/approval.mjs`), and preserve `packages/orchestrator/src/secret-store.mjs`.

### EXPLICITLY REJECTED (Do Not Build or Install)
- **NO Tier B (`R3-06`) generic IR layer compiler** inside a new browser adapter (duplicates `hyperframes-adapter` and `threejs-adapter`).
- **NO adapter-local `src/encode.mjs` or `src/qa.mjs`** and **NO `sharp` dependency** (use `packages/ffmpeg` and `packages/render-manager/src/media-analysis.mjs`).
- **NO standalone procedural audio adapter (`R3-08`)** (use `packages/asset-providers`).
- **NO `puppeteer-core` or `packages/browser-motion-adapter` (Task 3.2)** until **Spike 2.4** finishes and receives explicit human Go approval.
- **NO `--no-sandbox` or `--disable-gpu-sandbox` as default Chromium flags** (only behind an explicit, warned container-only opt-in env flag).
- **NO standalone `project.config.json`** competing with Canonical Video Project IR `1.0.0`.
- **NO second `RenderJobQueue` instance** in stdio MCP mode (single queue owner = `apps/local-runtime`).

---

## 2. Verified Defects & Target Architecture

### Line-Verified Defects to Fix in Phase 1
| File & Line | Verified Defect | Target Fix |
|---|---|---|
| `packages/render-manager/src/job-queue.mjs:65` | `persist()` swallows disk write failures with `.catch(() => {})` | Capture `lastPersistError`, emit error hook/warning, preserve atomic tmp+rename |
| `packages/render-manager/src/job-queue.mjs:289` | `retryJob()` does not clear `job.artifact` | Clear `job.artifact = null`, archive prior attempt metadata under `job.attempts[]`, increment `job.attempt` |
| `packages/render-manager/src/job-queue.mjs:296` | `sweepStaleJobs()` only runs on manual POST or startup | Add opt-in periodic sweep timer (`unref()`), plus `stats()` and `position(jobId)` |
| `apps/local-runtime/src/render-jobs-routes.mjs:43-48` | Hardcodes `if (job.engine !== 'hyperframes')` → throws `ENGINE_RUNNER_UNSUPPORTED` | Dispatch via unified `engineRunners` map (`hyperframes`, `threejs`, `blender`, `effectcraft`, `mixed`) |
| `apps/local-runtime/src/render-jobs-routes.mjs:70` | `verified: Boolean(receipt.verified ?? true)` defaults missing `verified` to `true` | Enforce strict `verified: receipt.verified === true` |
| `packages/render-manager/src/index.mjs:435-446` | Fixed-name `qa-report.json`/`repair-plan.json` overwrite in shared `outputRoot`; plain `new Error(...)` on QA failure | Isolate under `jobs/<jobId>/attempt-<n>/`; throw structured `RENDER_QA_FAILED` with evidence paths |
| `packages/core/src/route-scenes.mjs` | Duplicates hardcoded `DEFAULT_CAPABILITIES` instead of reading `packages/adapter-registry` (`TD-ARCH-03`) | Inject capability descriptors from `packages/adapter-registry` while keeping `packages/core` zero-dep |
| `apps/local-runtime/src/server.mjs:659-673` | Regex `inferMcpOperation` over-privileges read `render.*` tools as `'render'` and passes `projectId: null`, bypassing `mcp-governance.mjs:227` whitelist | Replace with explicit `TOOL_SCOPE_MAP` + `jobId -> projectId` lookup before `authorize()` |
| `apps/local-runtime/src/server.mjs:715-722` | `createMotionStudioMcpServer` is not passed `renderJobQueue` or `renderSupportedEngines` | Wire live `renderJobQueue` and `renderSupportedEngines`; forward stdio MCP calls to `MOTION_STUDIO_RUNTIME_URL` or return `RUNTIME_REQUIRED` |
| `apps/local-runtime/src/server.mjs:65, 93` | Tokens & audit logs are in-memory only when `MOTION_STUDIO_CONFIG_DIR` is unset (no warning) | Emit explicit startup warning when `MOTION_STUDIO_CONFIG_DIR` is unset |

### Source-of-Truth Boundaries
| Domain | Single Source of Truth |
|---|---|
| Project state, scenes, timelines, extensions | Canonical Video Project IR `1.0.0` (`packages/core`) |
| Engine capabilities & routing | `packages/adapter-registry` (injected into `route-scenes.mjs`) |
| Render job lifecycle & queue state | `RenderJobQueue` owned exclusively by `apps/local-runtime` |
| MCP authorization & project scoping | `TOOL_SCOPE_MAP` + `packages/orchestrator/src/mcp-governance.mjs` |
| Intermediate frames & attempt evidence | `<outputRoot>/jobs/<jobId>/attempt-<n>/{frames/frame_%06d.png, qa-report.json, repair-plan.json, telemetry.jsonl}` |
| Encoding, probing & SSIM/PSNR | `packages/ffmpeg` + `packages/render-manager/src/media-analysis.mjs` |
| QA verdicts & bounded repair | `packages/core/src/render-qa.mjs` + `packages/repair-executor` |

### Target Architecture Diagram
```mermaid
flowchart TB
  subgraph L1["Layer 1: AI Agents & External Clients"]
    A1["MCP Clients / Coding Agents"]
    A2["16 Agent Personas & 12 Skills"]
    A3["CLI & Desktop UI (apps/cli, apps/desktop)"]
  end

  subgraph L12["Layer 12: MCP Interface & Governance"]
    M1["Motion Studio MCP Server (56 video.* + 7 async render.*)"]
    M2["EffectCraft MCP (25) & FilmCraft MCP (28)"]
    M3["MCP Governance (Explicit TOOL_SCOPE_MAP + jobId->projectId)"]
    M4["Stdio Forwarder (MOTION_STUDIO_RUNTIME_URL / RUNTIME_REQUIRED)"]
    M5["Ed25519 Approvals & Secret Store (env / keychain / AES-256-GCM)"]
  end

  subgraph L2["Layer 2: Planning, Orchestration & Local Runtime"]
    O1["apps/local-runtime (HTTP API + Modular Routes + Single Queue Owner)"]
    O2["RenderJobQueue (Hardened Persistence, Retry Cleanup, Stale Sweep, Stats)"]
    O3["Preflight & Scheduler (statfs Disk Check + JSONL Telemetry)"]
    O4["Scene Router (route-scenes.mjs -> adapter-registry Source of Truth)"]
  end

  subgraph L3_L4["Layers 3 & 4: Canonical Project Representation & Validation"]
    IR["Canonical Video Project IR 1.0.0 (packages/core — Sole Source of Truth)"]
    V1["Schema & Extension Validator (ID_PATTERN, validateExtensionNamespace)"]
    V2["Lossless Migrations (0.9.0->1.0.0), SHA-256 Hash, Undo/Redo, Op-Log"]
    V3["Engine-Independent Frame Evaluator (animation-evaluator.mjs)"]
  end

  subgraph L5_L6["Layers 5 & 6: Scene Generation & Unified Adapter Layer"]
    SDK["Adapter Registry & adapter-sdk (validate / prepare / render / cancel / dispose)"]
    E1["HyperFrames Adapter (DOM/SVG/GSAP)"]
    E2["Three.js Adapter (3D WebGL)"]
    E3["Blender Adapter (3D Offline)"]
    E4["EffectCraft Adapter (VFX / Craft Session)"]
    E5["Optional Tier A Browser-Motion Adapter (Gated on Spike 2.4)"]
  end

  subgraph L7_L8_L9["Layers 7, 8 & 9: Execution, Assets & Media Processing"]
    FS["Canonical Attempt Frame Store (jobs/jobId/attempt-n/frames/frame_%06d.png)"]
    CP["Frame Checkpoint & Resume (IR SHA-256 Guarded)"]
    AS["Asset Registry, Asset Providers (Procedural Music/SFX) & Speech Adapter"]
    FF["Shared FFmpeg & FFprobe Engine (packages/ffmpeg — Array-Arg spawn Only)"]
  end

  subgraph L10_L11["Layers 10 & 11: Evidence-Based QA, Bounded Repair & Delivery"]
    QA["Unified Media Analysis (black/freeze/silence/loudnorm/OCR/flicker + SSIM/PSNR)"]
    DT["Two-Session Determinism Probe (determinism-probe.mjs)"]
    RP["Bounded Repair Executor (maxCycles=2, GAIN_BUDGET_DB)"]
    EV["Attempt-Scoped Evidence (qa-report.json, repair-plan.json, telemetry.jsonl)"]
    DL["Delivery Manager & Truthful Receipt (verified === true)"]
  end

  A1 --> M3
  A2 --> M1
  A3 --> O1
  M4 --> O1
  M3 --> M1
  M3 --> M2
  M5 -.-> M2
  M5 -.-> M3
  M1 --> O1
  O1 --> O2
  O2 --> O3
  O3 --> O4
  O1 --> IR
  M1 --> IR
  IR --> V1
  IR --> V2
  IR --> V3
  O4 --> SDK
  V3 --> SDK
  SDK --> E1
  SDK --> E2
  SDK --> E3
  SDK --> E4
  SDK -.->|"Only if Spike 2.4 = Go"| E5
  E1 --> FS
  E2 --> FS
  E3 --> FS
  E4 --> FS
  E5 -.-> FS
  FS <--> CP
  AS --> FF
  FS --> FF
  FF --> QA
  FS --> DT
  QA --> EV
  DT --> EV
  EV --> RP
  RP -->|"Targeted Re-render (<=2 cycles)"| O2
  EV --> DL
  FF --> DL
  DL -->|"Artifact + verified === true"| O2
```

---

## 3. Architecture Decision Records Summary (ADR-001 to ADR-012)

| ADR | Decision | Summary |
|---|---|---|
| **ADR-001** | `PRESERVE` | Keep Canonical Video Project IR `1.0.0` as sole project source of truth; engine metadata lives under validated `extensions["<namespace>"]`. |
| **ADR-002** | `INTEGRATE` + `PRESERVE` | Add 7 async `render.*` MCP tools (`validate`, `create_job`, `start`, `get_status`, `cancel`, `get_artifacts`, `get_qa_report`) alongside preserved 56 `video.*` tools (total 63 in `servers/mcp-server`). |
| **ADR-003** | `INTEGRATE` | Single Queue Owner: `apps/local-runtime` owns `RenderJobQueue`; stdio MCP forwards to `MOTION_STUDIO_RUNTIME_URL` or returns `RUNTIME_REQUIRED`. |
| **ADR-004** | `INTEGRATE` | Replace regex scope inference with explicit `TOOL_SCOPE_MAP` (`read` vs `render`), resolve `jobId -> projectId` before `mcpGovernance.authorize`, and warn on startup if `MOTION_STUDIO_CONFIG_DIR` is unset. |
| **ADR-005** | `INTEGRATE` | Harden `RenderJobQueue` (`R1-09`), enforce `receipt.verified === true`, isolate evidence in `jobs/<jobId>/attempt-<n>/`, and throw structured `RENDER_QA_FAILED`. |
| **ADR-006** | `ADAPT` | Unified `engine-runners.mjs` covering `hyperframes`, `threejs`, `blender`, `effectcraft`, `mixed`; feed `route-scenes.mjs` from `adapter-registry` (`TD-ARCH-03`); fail fast (`ENGINE_NOT_IMPLEMENTED`) on `pixijs`/`remotion` stubs. |
| **ADR-007** | `REUSE` / `REJECT` | Reuse `packages/ffmpeg`, `render-qa.mjs`, `media-analysis.mjs`, and `asset-providers` across all adapters. Reject adapter-local `encode.mjs`/`qa.mjs`, `sharp`, and `R3-08`. |
| **ADR-008** | `ADAPT` | Add FFmpeg-based SSIM/PSNR and two-session `determinism-probe.mjs` directly into `media-analysis.mjs` and `render-qa.mjs` (zero new deps, works for all engines). |
| **ADR-009** | `INVESTIGATE` / `REJECT` | Permanently reject Tier B (`R3-06`). Gate narrow opt-in Tier A `browser-motion-adapter` on Spike 2.4 (`hyperframes@0.8.86` multi-layer + F1150 GPU variance investigation). |
| **ADR-010** | `ADAPT` | Converge active adapters onto `packages/adapter-sdk` 5-method lifecycle (`validate/prepare/render/cancel/dispose`) with backward-compatible facades. |
| **ADR-011** | `REJECT` | Reject `--no-sandbox` / `--disable-gpu-sandbox` as default Chromium flags; permit only via explicit, warned container-only env flag. |
| **ADR-012** | `PRESERVE` | Keep `scripts/security-invariants.test.mjs`, Ed25519 approvals, and `secret-store.mjs` intact and apply security invariants to all new code. |

---

## 4. File-Level Implementation Roadmap (Phases 0–4)

### Phase 0 — Preserve and Protect
- **Task 0.1 (P0) — Freeze Canonical IR & 56 `video.*` MCP Tool Contracts**
  - *New files:* `servers/mcp-server/test/tool-surface-contract.test.mjs`, `packages/core/test/ir-compat-snapshot.test.mjs`
  - *Changes:* Snapshot all 56 `video.*` tool names, schema property names/types, and error shapes; add round-trip tests validating all 18 fixtures through `validateProject`, `migrateProjectDocument`, and `projectIrSha256`.
  - *Unchanged:* All `packages/core/src/*` and `servers/mcp-server/src/register-tools.mjs`.
- **Task 0.2 (P0) — Baseline Local-Runtime, Queue & Security-Invariant Tests**
  - *New files:* `apps/local-runtime/test/render-jobs-baseline.test.mjs`
  - *Changes:* Add ephemeral-port (`0`) HTTP integration tests for `/api/render-jobs`, `/:id`, `/:id/cancel`, `/:id/retry`, `/sweep`, and `/mcp` with mock runners; verify `scripts/security-invariants.test.mjs` passes.
- **Task 0.3 (P2) — Reconcile Doc Drift (Tool Counts & Stub Status)**
  - *Existing files:* `AGENTS.md`, `BUILD-REPORT.md`, `skills/video-production/SKILL.md`, `docs/TECHNICAL-DEBT.md`
  - *New files:* `scripts/check-tool-count-docs.test.mjs`
  - *Changes:* Sync documented counts (`56 video.*`, `25 effectcraft.*`, `28 filmcraft.*`, total `109`), mark `pixijs`/`remotion` as capability-gated stubs and `lottie`/`rive` as offline validators/mappers, and enforce via test script.

### Phase 1 — Critical Improvements
- **Task 1.1 (P0) — Harden `RenderJobQueue` (`R1-09`)**
  - *Existing files:* `packages/render-manager/src/job-queue.mjs`
  - *New files:* `packages/render-manager/test/job-queue-hardening.test.mjs`
  - *Changes:* Replace `.catch(() => {})` at L65 with `lastPersistError` tracking + warning/error hook; clear `job.artifact = null` on `retryJob` (L289), archive prior attempts in `job.attempts[]`, and increment `job.attempt`; add `stats()`, `position(jobId)`, and opt-in `.unref()` periodic stale-job sweep (`startStaleSweepInterval`/`stopStaleSweepInterval`).
- **Task 1.2 (P0) — Truthful Receipts, Attempt-Scoped Evidence & Structured `RENDER_QA_FAILED`**
  - *Existing files:* `apps/local-runtime/src/render-jobs-routes.mjs`, `packages/render-manager/src/index.mjs`
  - *New files:* `packages/render-manager/test/attempt-evidence-and-qa-error.test.mjs`
  - *Changes:* Change L70 of `render-jobs-routes.mjs` to `verified: receipt.verified === true` (+ `verificationStatus`); write `qa-report.json`, `repair-plan.json`, `project-with-qa.json` into `<outputRoot>/jobs/<jobId>/attempt-<n>/` when `jobId`/`attempt` are present (preserving legacy root path only when `jobId` is omitted); throw structured error (`code: 'RENDER_QA_FAILED'`, `qaReportPath`, `repairPlanPath`, `failedChecks`, `attempt`).
- **Task 1.3 (P0) — Unified Engine Runner Map & Registry-Backed Routing (`TD-ARCH-03`)**
  - *Existing files:* `apps/local-runtime/src/render-jobs-routes.mjs`, `packages/core/src/route-scenes.mjs`, `packages/adapter-registry/src/index.mjs`, `packages/render-manager/src/index.mjs`
  - *New files:* `packages/render-manager/src/engine-runners.mjs`, `packages/render-manager/test/engine-runners.test.mjs`
  - *Changes:* Remove `if (job.engine !== 'hyperframes')` (L43–48) and dispatch via registry-backed `engineRunners` (`hyperframes`, `threejs`, `blender`, `effectcraft`, `mixed`); inject `adapter-registry` capabilities into `routeScenes(project, { capabilities })` (keeping `packages/core` zero-dep); fail fast with `ENGINE_NOT_IMPLEMENTED` on `pixijs`/`remotion`.
- **Task 1.4 (P1) — Explicit MCP Governance Scopes, `jobId -> projectId` Resolution & `/mcp` Extraction**
  - *Existing files:* `apps/local-runtime/src/server.mjs`, `packages/orchestrator/src/mcp-governance.mjs`
  - *New files:* `apps/local-runtime/src/mcp-http-routes.mjs`, `packages/orchestrator/test/mcp-governance-render-scopes.test.mjs`
  - *Changes:* Extract `/mcp` HTTP route into `mcp-http-routes.mjs`; replace regex `inferMcpOperation` (L659–673) with explicit `TOOL_SCOPE_MAP` (`render.validate`/`get_status`/`get_artifacts`/`get_qa_report` → `'read'`; `render.create_job`/`start`/`cancel` → `'render'`); resolve `jobId -> job.projectId` before `mcpGovernance.authorize()` (denying unknown/cross-project jobs); log explicit startup warning when `MOTION_STUDIO_CONFIG_DIR` is unset.

### Phase 2 — Selective Integration & Spike
- **Task 2.1 (P1) — 7 Async `render.*` MCP Tools & Single-Queue-Owner Wiring**
  - *Existing files:* `servers/mcp-server/src/register-tools.mjs`, `servers/mcp-server/src/index.mjs`, `apps/local-runtime/src/server.mjs` (L715–722), `apps/local-runtime/src/mcp-http-routes.mjs`
  - *New files:* `servers/mcp-server/src/register-render-tools.mjs`, `servers/mcp-server/src/runtime-queue-client.mjs`, `servers/mcp-server/test/render-tools.test.mjs`
  - *Changes:* Register `render.validate`, `render.create_job` (with optional `idempotencyKey`), `render.start`, `render.get_status`, `render.cancel` (propagating `AbortSignal`), `render.get_artifacts`, `render.get_qa_report`. Pass `renderJobQueue` and `renderSupportedEngines` in `local-runtime`; forward stdio calls to `MOTION_STUDIO_RUNTIME_URL` or return `RUNTIME_REQUIRED`.
- **Task 2.2 (P1) — FFmpeg SSIM/PSNR & Two-Session Determinism Probes**
  - *Existing files:* `packages/render-manager/src/media-analysis.mjs`, `packages/core/src/render-qa.mjs`, `packages/ffmpeg/src/index.mjs`
  - *New files:* `packages/render-manager/src/determinism-probe.mjs`, `packages/render-manager/test/ssim-psnr-determinism.test.mjs`
  - *Changes:* Add `computeSsimPsnr(referencePath, candidatePath)` using `packages/ffmpeg` (`ssim`/`psnr` filters via array-arg `spawn`); extend `render-qa.mjs` with optional `referenceComparison` and `determinism` fields; implement `determinism-probe.mjs` for checkpoint frames across two isolated sessions.
- **Task 2.3 (P2) — `statfs` Disk Preflight, Canonical Frame Store & Incremental `telemetry.jsonl`**
  - *Existing files:* `packages/render-manager/src/scheduler.mjs`, `packages/render-manager/src/job-queue.mjs`, `packages/render-manager/src/index.mjs`
  - *New files:* `packages/render-manager/src/preflight.mjs`, `packages/render-manager/src/telemetry-log.mjs`, `packages/render-manager/test/preflight-and-telemetry.test.mjs`
  - *Changes:* Add `checkDiskHeadroom` using Node 24 `fs.promises.statfs` (`INSUFFICIENT_DISK_SPACE` error); standardize attempt frame path `<outputRoot>/jobs/<jobId>/attempt-<n>/frames/frame_%06d.png`; append stage/frame events to `telemetry.jsonl`.
- **Task 2.4 (P1 — Investigation Gate) — HyperFrames Multi-Layer & F1150 GPU Variance Spike**
  - *New files:* `docs/spikes/HYPERFRAMES_MULTILAYER_AND_DETERMINISM_SPIKE.md`
  - *Scope:* Test whether `hyperframes@0.8.86` natively hosts a 6-layer stage (DOM bg + transparent WebGL/Three.js + DOM fg + 2D-FX + GSAP), root-cause F1150 1-level GPU pixel variance without `--no-sandbox`, and measure VRAM concurrency headroom. Output a Go/No-Go decision for Task 3.2.

### Phase 3 — Advanced Capabilities
- **Task 3.1 (P2) — Converge Adapters onto `packages/adapter-sdk` 5-Method Lifecycle**
  - *Existing files:* `packages/adapter-sdk/src/index.mjs`, `packages/render-manager/src/engine-runners.mjs`, `packages/{hyperframes,threejs,blender,effectcraft}-adapter/src/index.mjs`
  - *New files:* `packages/adapter-sdk/test/adapter-lifecycle-conformance.test.mjs`
  - *Changes:* Wrap active adapters with `defineAdapter({ validate, prepare, render, cancel, dispose })` keeping existing exports as facades; guarantee `dispose()` in `finally`.
- **Task 3.2 (P3 — CONDITIONAL ON SPIKE 2.4 GO) — Opt-In Tier A `packages/browser-motion-adapter`**
  - *Only if Spike 2.4 confirms a gap:* Implement Tier A component-backed scenes (`extensions["motion.browser-motion"]`) conforming to `defineAdapter`, writing to the canonical frame store and reusing `packages/ffmpeg` + `render-qa.mjs`. Sandbox enabled by default.
- **Task 3.3 (P2) — IR-Hash-Guarded Frame Checkpoint/Resume & Procedural Audio Preset Bridge**
  - *Existing files:* `packages/render-manager/src/scheduler.mjs`, `packages/asset-providers/src/{generate-music-bed,generate-sfx}.mjs`
  - *New files:* `packages/render-manager/src/frame-checkpoint.mjs`, `packages/render-manager/test/frame-checkpoint.test.mjs`
  - *Changes:* Atomic frame writes (`tmp` → rename) with PNG header/EOF validation and `projectIrSha256` match check so interrupted renders resume from `lastContiguousValidFrame + 1`; expose procedural audio presets via `packages/asset-providers`.
- **Task 3.4 (P3) — Modularize `apps/local-runtime/src/server.mjs` & Add `apps/desktop` Smoke Tests**
  - *Existing files:* `apps/local-runtime/src/server.mjs` (reduce <500 LOC)
  - *New files:* `apps/local-runtime/src/{project-routes,media-routes}.mjs`, `apps/desktop/test/desktop-smoke.test.mjs`

### Phase 4 — Verification & Release Readiness
- **Task 4.1 (P0 — Release Gate) — Full Verification Matrix**
  - *Existing files:* `.github/workflows/ci.yml`
  - *New files:* `.github/workflows/integration-browser.yml`, `scripts/benchmark-render-pipeline.mjs`
  - *Must pass:* Multi-OS Node 24 unit + integration tests, all 116 MCP tools (`56 video.*` + `7 render.*` + `25 effectcraft.*` + `28 filmcraft.*`) schema/scope/isolation tests, two-session determinism probe, performance benchmark, backward-compatibility snapshot suite, and `scripts/security-invariants.test.mjs`.

---

## 5. Copy-Paste Per-Phase Prompts for Antigravity

Run these strictly **in order**, waiting for `npm test` to pass after each phase before pasting the next.

### Prompt 1 — Phase 0 (Preserve & Protect)
```text
Read docs/ANTIGRAVITY_HANDOFF.md completely before making any edits.
Follow every rule in Section 1 (Non-Negotiable Guardrails) strictly.

Implement ONLY Phase 0 (Tasks 0.1, 0.2, and 0.3):
- Task 0.1: Add contract snapshot tests for all 56 `video.*` MCP tools and all 18 Canonical IR fixtures without modifying production source code.
- Task 0.2: Add baseline local-runtime HTTP tests for `/api/render-jobs/*` and `/mcp` using ephemeral port `0` and mock runners.
- Task 0.3: Reconcile documented tool counts and stub statuses in docs + add `scripts/check-tool-count-docs.test.mjs`.

Run `npm test` and `scripts/security-invariants.test.mjs`. Report exact files created/modified and full test results, then STOP for my review before Phase 1.
```

### Prompt 2 — Phase 1 (Critical Improvements)
```text
Phase 0 is approved. Now implement ONLY Phase 1 (Tasks 1.1, 1.2, 1.3, and 1.4) from docs/ANTIGRAVITY_HANDOFF.md:
- Task 1.1: Harden `packages/render-manager/src/job-queue.mjs` (`lastPersistError`, clear `job.artifact` on `retryJob`, `stats()`, `position()`, opt-in `.unref()` periodic stale sweep).
- Task 1.2: Enforce `receipt.verified === true` in `apps/local-runtime/src/render-jobs-routes.mjs`, isolate QA/repair evidence under `jobs/<jobId>/attempt-<n>/`, and throw structured `RENDER_QA_FAILED` with evidence paths.
- Task 1.3: Build `packages/render-manager/src/engine-runners.mjs` for `hyperframes`, `threejs`, `blender`, `effectcraft`, and `mixed`; sync `route-scenes.mjs` with `adapter-registry` via dependency injection (`TD-ARCH-03`); fail fast with `ENGINE_NOT_IMPLEMENTED` on `pixijs`/`remotion`.
- Task 1.4: Extract `/mcp` into `apps/local-runtime/src/mcp-http-routes.mjs`, replace regex scope inference with explicit `TOOL_SCOPE_MAP`, add `jobId -> projectId` governance resolution before `authorize()`, and add startup warning when `MOTION_STUDIO_CONFIG_DIR` is unset.

Keep all Phase 0 contract snapshots and `scripts/security-invariants.test.mjs` passing. Run `npm test`, report exact files changed and test results, then STOP for my review.
```

### Prompt 3 — Phase 2 (Selective Integration & Spike 2.4)
```text
Phase 1 is approved. Now implement ONLY Phase 2 (Tasks 2.1, 2.2, 2.3, and 2.4) from docs/ANTIGRAVITY_HANDOFF.md:
- Task 2.1: Add the 7 async `render.*` MCP tools in `servers/mcp-server/src/register-render-tools.mjs`, pass `renderJobQueue` and `renderSupportedEngines` in `local-runtime`, and add `runtime-queue-client.mjs` for stdio forwarding (`RUNTIME_REQUIRED` if offline). Do NOT break any of the 56 `video.*` tools.
- Task 2.2: Add FFmpeg-based `computeSsimPsnr` in `packages/render-manager/src/media-analysis.mjs`, extend `packages/core/src/render-qa.mjs`, and add `packages/render-manager/src/determinism-probe.mjs` (zero new dependencies; array-arg `spawn` only).
- Task 2.3: Add `preflight.mjs` (Node 24 `fs.promises.statfs` disk headroom check), canonical attempt frame store path (`jobs/<jobId>/attempt-<n>/frames/frame_%06d.png`), and `telemetry-log.mjs` (`telemetry.jsonl`).
- Task 2.4: Run the read-only HyperFrames multi-layer + F1150 GPU variance spike and write `docs/spikes/HYPERFRAMES_MULTILAYER_AND_DETERMINISM_SPIKE.md` with a clear Go/No-Go recommendation for Task 3.2. Do NOT install `puppeteer-core` or `sharp`.

Run `npm test` and `scripts/security-invariants.test.mjs`, report results + the Spike 2.4 recommendation, then STOP for my review.
```

### Prompt 4 — Phase 3 (Advanced Capabilities)
```text
Phase 2 is approved. Now implement Phase 3 from docs/ANTIGRAVITY_HANDOFF.md:
- Task 3.1: Converge active adapters (`hyperframes`, `threejs`, `blender`, `effectcraft`) onto `packages/adapter-sdk` `defineAdapter` (`validate/prepare/render/cancel/dispose`) with backward-compatible facades and `adapter-lifecycle-conformance.test.mjs`.
- Task 3.2: [SKIP unless I explicitly reply "GO on Task 3.2" after reviewing Spike 2.4 — if skipped, do NOT install `puppeteer-core` or create `packages/browser-motion-adapter`.]
- Task 3.3: Add `frame-checkpoint.mjs` (atomic frame writes + PNG validation + `projectIrSha256` invalidation) and expose procedural audio presets via existing `packages/asset-providers`.
- Task 3.4: Split remaining routes out of `apps/local-runtime/src/server.mjs` (<500 LOC) and add `apps/desktop/test/desktop-smoke.test.mjs`.

Run `npm test` and `scripts/security-invariants.test.mjs`, report exact files changed and test results, then STOP for my review.
```

### Prompt 5 — Phase 4 (Verification & Release Readiness)
```text
Phase 3 is approved. Complete Phase 4 (Task 4.1) from docs/ANTIGRAVITY_HANDOFF.md:
- Add `.github/workflows/integration-browser.yml` (nightly/manual-dispatch real browser + FFmpeg determinism workflow with sandbox enabled by default) and `scripts/benchmark-render-pipeline.mjs`.
- Run the full verification matrix: unit, integration, MCP (all 56 `video.*` + 7 `render.*` + 25 `effectcraft.*` + 28 `filmcraft.*`), determinism probe, backward-compatibility snapshots, doc-count check, and `scripts/security-invariants.test.mjs`.

Report the complete verification summary and confirm zero regressions.
```
