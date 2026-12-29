# Motion Studio — Product Roadmap V2 (Local-First Phases 0–15)

> **Created:** 2026-12-29  
> **Direction:** Local-first, AI-native professional motion graphics and video production platform.  
> **Primary Architecture:** Electron `44.4.3` + Node.js `24+` + HyperFrames `0.8.86` + GSAP `3.14.2` + EffectCraft + FilmCraft + Blender + Three.js + FFmpeg + Multi-Provider AI Harness + MCP.  
> **Companion docs:** [ARCHITECTURE-BASELINE.md](ARCHITECTURE-BASELINE.md) · [CAPABILITY-MATRIX.md](CAPABILITY-MATRIX.md) · [TECHNICAL-DEBT.md](TECHNICAL-DEBT.md) · [IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md)

This roadmap reconciles the 16-phase master product specification with the **actual** `motion-studio` codebase (`v1.0.0-alpha.1`, 26 packages including WIP). Already-built foundations are preserved and extended rather than rewritten.

## Phase Dependency Order

```mermaid
flowchart LR
  P0["P0: Audit & Baseline"] --> P1["P1: Contracts"]
  P1 --> P2["P2: Video IR Core"]
  P1 --> P3["P3: Adapter SDK & Registry"]
  P1 --> P4["P4: Skills System"]
  P3 --> P5["P5: Integrations & AI Settings UI"]
  P4 --> P5
  P2 --> P6["P6: Visual Editor"]
  P3 --> P6
  P5 --> P7["P7: In-App AI Workspace"]
  P6 --> P7
  P2 --> P8["P8: Advanced Motion & FX"]
  P6 --> P8
  P3 --> P9["P9: Render Job Manager"]
  P3 --> P10["P10: Blender & 3D"]
  P3 --> P11["P11: PixiJS/Lottie/Rive/Remotion"]
  P3 --> P12["P12: MCP Ecosystem"]
  P4 --> P12
  P7 --> P13["P13: AI Visual Review & Quality"]
  P9 --> P14["P14: Perf, Security & Reliability"]
  P12 --> P14
  P13 --> P14
  P14 --> P15["P15: Polish & Release"]
```

## Phase Summary & Reuse Strategy

| Phase | Scope | Reuses From Repo | Net-New Work |
|---|---|---|---|
| **0** | Repo audit, baseline, capability matrix, debt, doc drift | All 26 pkgs, 3 apps, docs, `doctor.mjs`, `npm test` | 5 audit docs, drift fixes, runtime smoke check |
| **1** | Stable contracts (IR, adapters, renderers, skills, providers, jobs, MCP, security, inheritance) | `core/src/artifact-contract.mjs`, `engines.json`, `quality-gates.json`, `permissions.mjs` | `docs/contracts/` + `@motion-studio/contracts` (or `packages/core/src/contracts.mjs`) with runtime validators & tests |
| **2** | Canonical Video IR completeness & migrations | `packages/core/src/{validate-project,patch,frame-time,typography,layout-reflow}.mjs` | Schema extensions (`markers`, `transitions`, `tracks`, `effects`, `svg`/`lottie`/`rive` asset kinds, namespaced `extensions`), versioned migrations, IR undo/redo history stack |
| **3** | Adapter SDK & manifest-driven Integration Registry | `hyperframes-adapter`, `blender-adapter`, `threejs-adapter`, `effectcraft-adapter`, `filmcraft-mcp-server`, `ffmpeg`, `route-scenes.mjs` | `packages/adapter-sdk` + `packages/adapter-registry` (manifest schema, lifecycle states, health checks, capability registry, settings persistence, enable/disable without restart, example adapter + developer contract) |
| **4** | Dynamic Skills Management System | `packages/agent-harness/src/skills-manager.mjs`, 11 existing `skills/*/SKILL.md` | Skill manifest/frontmatter extension, 3-scope inheritance (`global` → `project` → `thread`), dependency & compatibility validation, dynamic task-intent packing, explanation output, user overrides, custom skills |
| **5** | Integration, Skills, Provider & Agent Profile Settings UI | `apps/local-runtime/public/app.js` Settings panes (`models`, `mcp`, `engines`) | Dedicated Integrations pane (status/toggle/config/health/docs), Skills pane (scope toggles/custom instructions/auto-select), Agent Profiles pane (7 built-in + custom profiles), persistence validation |
| **6** | Professional Visual Editor on Video IR | Live 2D `<canvas>` preview, `<video>` scrub bar, IR Workbench, `validateProject` | Modular ES-module editor under `apps/local-runtime/public/editor/`: direct-manipulation canvas (select/multi-select/drag/scale/rotate/snap/guides/zoom/pan), multi-track timeline, clip trim/move/markers, keyframe & easing curve editor, properties inspector, asset/effects panels, autosave, undo/redo |
| **7** | In-App AI Workspace & Patch Proposals | `packages/agent-harness/`, `apps/local-runtime/src/server.mjs` NDJSON stream, `patch.mjs` | Provider/agent/model selectors, conversation search/edit/regenerate, attachments, specialist invocation only when needed, visual before/after IR patch proposal cards (apply/reject/undo/conflict detection) |
| **8** | Advanced Motion & Graphics Capabilities | `hyperframes-adapter` (GSAP, charts, `clipPath`, CSS filters), `threejs-adapter` (GLSL, particles) | Char/word/line text split & stagger, variable fonts, motion paths, SVG text, GLSL finishing (glass, liquid, bloom, grain, chromatic aberration), procedural cloners, PBR/depth-of-field controls |
| **9** | Persistent Rendering Infrastructure | `render-manager`, `orchestrator/{scheduler,run-state,produce}.mjs`, `ffmpeg` | Persistent local render job queue & lifecycle (`created` → `validating` → `queued` → `preparing` → `rendering` → `encoding` → `verifying` → `completed`/`failed`/`cancelled`), idempotency, heartbeat/timeouts, cancellation, crash recovery, UI export & job panel |
| **10** | Blender & Advanced 3D Integration | `blender-adapter` (EEVEE, camera, lights, `.glb/.gltf/.obj`, particles, rigid body, resume) | Cycles profile & explicit settings UI, Geometry Nodes recipe interface (no arbitrary host exec), material presets, live render logs & recovery, Blender skill pack integration |
| **11** | Additional Creative Adapters | Adapter SDK (P3) | Real capability-gated adapters in order: **Lottie/dotLottie** import & sync, **PixiJS** GPU 2D layer, **Rive** import/state machines, optional **Remotion** adapter (license-documented) |
| **12** | MCP & External AI Agent Ecosystem | `mcp.json`, `servers/mcp-server`, `mcp-hub.mjs`, HTTP `/mcp`, `policy.mjs`, `approval.mjs` | Scoped project tokens (read/write/render/delete separation), rate limits, audit log viewer, MCP resources (`motion://project/...`), MCP prompt templates, Claude Code / Codex verification |
| **13** | Advanced AI Quality & Creative Intelligence | `visual-critic.mjs`, `creative-critic.mjs`, `repair-executor` | Actual rendered-frame inspection via image-capable providers (explicitly flagged when unavailable), generate→inspect→propose→apply→re-render→compare loop, 9 creative quality presets |
| **14** | Performance, Security & Reliability Hardening | `security-invariants.test.mjs`, `scripts/benchmark.mjs`, `failure-tracking.mjs` | Timeline virtualization, texture/memory cleanup, large-project benchmarks, full security audit, missing direct package unit tests, project backup/recovery |
| **15** | Final Polish & Production Release | `apps/desktop/`, `build-motion-studio-app.yml`, `scripts/{install,uninstall}.mjs` | UI polish pass, full 20-step end-to-end verification, `FINAL-ARCHITECTURE.md`, `FINAL-IMPLEMENTATION-REPORT.md`, `RELEASE-CHECKLIST.md`, `USER-GUIDE.md`, `ADAPTER-DEVELOPER-GUIDE.md`, `SKILL-DEVELOPER-GUIDE.md`, `MCP-INTEGRATION-GUIDE.md` |

## Explicit Non-Goals (Unless Requested Later)
- Replacing Electron / Node 24 / local-runtime with Next.js / Fastify / PostgreSQL / Redis / Tauri.
- Cloud-only accounts or mandatory paid APIs for core local authoring.
- Arbitrary shell or arbitrary untrusted Python/JS execution tools.
- Fake/stubbed adapters claiming support for uninstalled engines.
