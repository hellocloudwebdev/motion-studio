# Motion Studio — Architecture Baseline (Phase 0 Audit)

> **Audit date:** 2026-12-29  
> **Repository:** `hellocloudwebdev/motion-studio` (`v1.0.0-alpha.1`)  
> **Audited branch:** `feat/live-craft-studio-phase1` (HEAD `d4e3f214` + uncommitted live-craft WIP)  
> **Host probed:** Windows x64, Node `v24.16.0`, npm `11.13.0`

This document captures the **actual** architecture of Motion Studio as implemented today. It is the source of truth before executing Phases 1–15 of [PRODUCT-ROADMAP-V2.md](PRODUCT-ROADMAP-V2.md).

---

## 1. Product Direction (Locked)

Motion Studio is a **local-first, AI-native professional motion graphics and video production platform** built on **Electron 44 + Node.js 24+** with **HyperFrames + GSAP** as primary 2D renderer, **EffectCraft + FilmCraft** as the free open-source craft stack, **Blender** for 3D, **Three.js** for procedural WebGL, and **FFmpeg/FFprobe** for media processing and independent verification.

- No cloud account, external database, Redis/BullMQ, or paid render service is required for core operation.
- Do **not** migrate to Next.js, Fastify, PostgreSQL, Redis, Tauri, or Vercel AI SDK unless a concrete documented requirement justifies it.
- Adobe After Effects / Premiere Pro / Media Encoder / UXP were permanently removed in the 2026-12-21 craft-only pivot.

---

## 2. Actual Monorepo Topology

| Layer | Path | Count / Details |
|---|---|---|
| Workspace packages | `packages/*` | **24 committed at `HEAD` + 2 uncommitted WIP (`craft-session`, `op-log`) = 26 total** |
| Apps | `apps/cli`, `apps/local-runtime`, `apps/desktop` | CLI (`motion-studio`), loopback HTTP + `/mcp` + zero-build UI, Electron `44.4.3` shell |
| Main MCP server | `servers/mcp-server/` | `motion-studio` (**56** `server.tool()` registrations at `HEAD`) |
| Craft Studio MCP servers | `packages/effectcraft-mcp-server`, `packages/filmcraft-mcp-server` | **25** EffectCraft studio tools + **28** FilmCraft studio tools |
| External pass-through MCP | `scripts/craft-mcp-launcher.mjs` | Official Storytold `effectcraft` and `filmcraft` stdio servers |
| Agent harness tools | `packages/agent-harness/src/tool-registry.mjs` | **34** first-party agent tools with risk tiers and digest-bound approvals |
| Agent role specs | `agents/*.md` | **15** specialist role markdown specs (+ `README.md`) |
| Skills | `skills/*/SKILL.md` | **11** skills (note: `opencode-desktop` is deprecated/stale; see [TECHNICAL-DEBT.md](TECHNICAL-DEBT.md)) |
| Templates | `templates/` | **6** starter/acceptance IR projects (`startup-ad`, `kinetic-type`, `mixed-2d3d-starter`, `threejs-demo`, `vertical-short`, `acceptance/narrated-explainer`) |
| Reference cards | `references/*.json` | **6** structured reference cards + `reference.schema.json` |
| External host adapters | `adapters/` | `opencode`, `zcode`, `deepseek` MCP config templates |
| Configs | `configs/*.json` | `engines.json` (v4), `quality-gates.json` (v1), `software-lock.json` (v3), `typography.json` |
| CI workflows | `.github/workflows/` | `ci.yml` (3-OS Node 24 tests), `build-motion-studio-app.yml` (manual desktop builds) |

---

## 3. Dependency Discipline

Across all 26 packages, **zero unnecessary runtime dependencies** are used:

- Root runtime deps: `@modelcontextprotocol/sdk@1.32.1`, `@motion-studio/template-registry`, `hyperframes@0.8.86`, `gsap@3.14.2`, `three@0.181.2`, `zod@4.6.7`.
- Only `craft-mcp-client`, `effectcraft-mcp-server`, and `filmcraft-mcp-server` declare direct package deps (`@modelcontextprotocol/sdk`, `zod`).
- Persistence, crypto, SQLite, HTTP, process spawning, and testing use **Node 24 built-ins** (`node:sqlite`, `node:crypto`, `node:http`, `node:child_process`, `node:test`).

---

## 4. All 26 Packages

| Package | Workspace Name | Src / Tests | Primary Responsibility |
|---|---|---|---|
| `agent-harness` | `@motion-studio/agent-harness` | 11 / 3 | First-party agent loop, multi-provider LLM client, permissions, session store, skills CRUD, tool registry, slash commands |
| `asset-providers` | `@motion-studio/asset-providers` | 10 / 2 | Local SFX/music/gradient/motion-gradient MP4 generators, OpenRouter image, opt-in Pexels stock, custom HTTP slots |
| `asset-registry` | `@motion-studio/asset-registry` | 1 / 0 | Read-only media folder scanner, streaming SHA-256, duplicate detection, rights approval audit records |
| `blender-adapter` | `@motion-studio/blender-adapter` | 2 / 3 | Headless Blender 5.x EEVEE/Cycles driver, camera keyframes, lighting rig, materials, `.glb/.gltf/.obj`, particles, rigid-body physics, resume |
| `core` | `@motion-studio/core` | 13 / 11 | Canonical Video IR validation, routing, typography, QA, frame-time mapping, CAS 6-op patch engine, reflow, creative/visual critics, artifact contracts |
| `craft-mcp-client` | `@motion-studio/craft-mcp-client` | 3 / 1 | Headless Craft MCP launcher, binary discovery, Ed25519 approval signing/verification (`approval.mjs`, WIP), deny-by-default policy (`policy.mjs`, WIP) |
| `craft-session` *(WIP)* | `@motion-studio/craft-session` | 1 / 1 | Persistent live session broker for EffectCraft/FilmCraft (serial writer queue, atomic batches, `unknown_outcome` reconciliation) |
| `creative-pipeline` | `@motion-studio/creative-pipeline` | 2 / 2 | Intake normalization, reference video analysis, 6-stage planning schemas (brief, research, direction, script, storyboard, design system) |
| `delivery-manager` | `@motion-studio/delivery-manager` | 2 / 2 | Multi-target packaging, engine-project discovery, audio mix/stems, captions, overlays, provenance, package integrity & comparison |
| `editorial-assembly` | `@motion-studio/editorial-assembly` | 1 / 0 | Deterministic overlap-aware video/audio/graphics track assignment and footage metadata validation |
| `editorial-interchange` | `@motion-studio/editorial-interchange` | 2 / 0 | FCPXML 1.10 exporter + provenance sidecar + FilmCraft command helpers |
| `effectcraft-adapter` | `@motion-studio/effectcraft-adapter` | 1 / 1 | IR → EffectCraft command planner, live `effect.list` catalog discovery, expressions allowlist, headless runner |
| `effectcraft-mcp-server` | `@motion-studio/effectcraft-mcp-server` | 1 / 1 | Governed 25-tool EffectCraft MCP server (stdio + loopback `--http`) |
| `ffmpeg` | `@motion-studio/ffmpeg` | 3 / 2 | Transcode/probe plans, concat assembly, platform presets, color grades, `libass` captions, audio-reactive RMS envelopes |
| `filmcraft-mcp-server` | `@motion-studio/filmcraft-mcp-server` | 1 / 1 | Governed 28-tool FilmCraft MCP server (stdio + loopback `--http`) |
| `hyperframes-adapter` | `@motion-studio/hyperframes-adapter` | 3 / 3 | IR → HyperFrames + GSAP compiler, composite groups, charts, design component library, keyframes, 2D camera, font checks |
| `learning` | `@motion-studio/learning` | 2 / 1 | Governed improvement proposals (proposed → evaluated → approved → promoted) with high-risk human gate |
| `media-derivatives` | `@motion-studio/media-derivatives` | 1 / 0 | Proxies, thumbnails, waveforms, previews, footage ingest & exact-frame trims |
| `op-log` *(WIP)* | `@motion-studio/op-log` | 1 / 1 | `node:sqlite` operation log for live Craft sessions (WAL mode, intent records, undo state IDs, SSE event emitter) |
| `orchestrator` | `@motion-studio/orchestrator` | 11 / 10 | Run state machine, host readiness, `produce` pipeline, `scheduler`, `quality-gates`, `secret-store`, `provider-config`, `model-catalog`, `mcp-hub`, `failure-tracking` |
| `production-planning` | `@motion-studio/production-planning` | 3 / 0 | Production brief & planning artifact validators, append-only revision journal |
| `render-manager` | `@motion-studio/render-manager` | 3 / 3 | HyperFrames render driver, scoped segment rendering, scene cache, media analysis, mixed 2D/3D assembly |
| `repair-executor` | `@motion-studio/repair-executor` | 3 / 4 | Bounded defect → classify → patch → backup → atomic write → retest → escalate loop |
| `speech-adapter` | `@motion-studio/speech-adapter` | 4 / 3 | Local offline TTS (SAPI/`say`/`espeak`), Fish Audio direct/MCP provider, BCP-47 locale & pronunciation direction |
| `template-registry` | `@motion-studio/template-registry` | 1 / 1 | Versioned semver template registry with compatibility checks, approvals, rollback, and history |
| `threejs-adapter` | `@motion-studio/threejs-adapter` | 1 / 1 | Procedural 3D, `.glb/.gltf` imports, validated GLSL shaders, seeded particles, alpha PNG sequences |

---

## 5. Runtime, UI & Security Baseline

### Desktop & Local Runtime (`apps/desktop/`, `apps/local-runtime/`)
- **Electron 44.4.3** launches `apps/local-runtime/src/server.mjs` with `ELECTRON_RUN_AS_NODE=1`, `shell: false`, default port `47831` (fallback to ephemeral `0`), and an in-memory 32-byte CSPRNG `MOTION_STUDIO_TOKEN` passed via sandboxed `contextBridge` preload IPC.
- **Security flags:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- **Server HTTP surface** (`127.0.0.1` only):
  - Public: `GET /health`, `GET /` (plus `/projects`, `/workbench`, `/settings`, `/models`, static assets).
  - Bearer-protected (plus HttpOnly `SameSite=Strict` media cookie for `<video>` Range scrubbing): `/api/overview`, `/api/doctor`, `/api/templates`, `/api/projects` (CRUD + duplicate + artifacts), `/api/providers` (slots + multi-profile CRUD + model fetch + test + secret delete), `/api/models` (catalog + custom + download + delete), `/api/skills` (CRUD), `/api/mcp/*` (client configs + token reveal/rotate + server CRUD + test), `/api/approvals/*`, `/api/op-log` (+ SSE stream), `/api/craft/sessions/*` (status/connect/disconnect/pause/resume/reconcile/frame/undo/execute), `/api/chat/*` (commands, skills, models, sessions CRUD/fork/compact/steer/cancel/turn NDJSON stream), `/api/validate`, `/api/route`, `/api/qa`, `/api/settings/info`.
  - External MCP endpoint: `POST /mcp` (Streamable HTTP protected by persistent scoped `MCP_ACCESS_TOKEN`).
- **Studio UI** (`apps/local-runtime/public/`, zero-build vanilla JS/HTML/CSS, `app.js` 3,640 lines):
  - Views: Thread-first AI Studio (`studio`), Projects browser (`projects`), IR Workbench (`workbench`), Settings (`settings` with `general`, `shortcuts`, `models`, `mcp`, `engines`, `about` panes).
  - Right drawer tabs: `preview` (2D `<canvas>` live IR preview + `<video>` playback synced to scrub bar), `activity` (live op-log / craft session controls), `files`, `qa`.
  - **Key gap:** No direct-manipulation canvas gizmos, multi-track timeline, keyframe/easing curve editor, layer tree editor, or standalone undo/redo stack for manual visual authoring.

### Environment & Installed Binaries (Live Probe 2026-12-29)
- **Node.js:** `v24.16.0` (compatible with `>=24.0.0`)
- **npm:** `11.13.0`
- **HyperFrames:** `0.8.86`, Chrome headless shell `152.0.7977.30` prepared in `~/.cache/hyperframes/chrome`
- **Blender:** `5.3.1` (available on PATH)
- **EffectCraft:** `effectcraft-cli 0.27.0` (`C:\Users\Hellocloud\effectcraft\effectcraft-cli.exe`, native `--when-closed error`, 28 MCP tools)
- **FilmCraft:** `filmcraft-cli 0.21.1` (`C:\Users\Hellocloud\filmcraft\filmcraft-cli.exe`, `--bridge` live mode, 17 MCP tools; no `--headless` or `--when-closed` yet)
- **FFmpeg / FFprobe:** **Not on default shell PATH**, though installed via WinGet at `Gyan.FFmpeg` (`ffmpeg-9.1-full_build\bin`). `scripts/doctor.mjs` currently reports both missing until PATH is updated or fallback detection is added.
- **Credentials:** `OPENROUTER_API_KEY` present in environment; `FISH_AUDIO_API_KEY` absent from environment (may be present in local vault).

### Uncommitted WIP Preserved on `feat/live-craft-studio-phase1`
17 modified files + 5 untracked items (`benchmarks/`, `packages/craft-mcp-client/src/{approval,policy}.mjs`, `packages/craft-session/`, `packages/op-log/`) implement live Craft session brokering, Ed25519 human-signed approvals, deny-by-default MCP policy enforcement, and SQLite op logging. All WIP is preserved intact.

---

## 6. Target Architecture (Phases 1–15)

The target evolves the existing platform cleanly without replacing its core:

1. **Contracts & IR (Phases 1–2):** Formal typed contracts around Video IR + adapters + skills + providers + render jobs + MCP; backward-compatible IR extensions (markers, transitions, namespaced adapter data, migrations, undo/redo history).
2. **Modular Adapter SDK & Skills System (Phases 3–5):** Manifest-driven `adapter-registry` wrapping existing adapters (HyperFrames, GSAP, Blender, Three.js, EffectCraft, FilmCraft, FFmpeg) + extension points for future adapters; 3-scope skill inheritance (`global` → `project` → `thread`) with dynamic task-based skill packing; unified Settings UI for Integrations, Skills, AI Providers, and Agent Profiles.
3. **Professional Visual Editor (Phase 6):** Direct-manipulation canvas, multi-track timeline, keyframe/easing curve editor, properties inspector, asset/effects panels, autosave, and undo/redo — all operating directly on Canonical Video IR.
4. **AI Workspace + Advanced Motion + Rendering + 3D (Phases 7–11):** Proposal diff apply/reject cards on CAS patches, rich typography/effects/procedural capabilities, persistent local render job manager with checkpoint/recovery, expanded Blender workflows, and capability-gated adapters (PixiJS, Lottie/dotLottie, Rive, optional Remotion).
5. **MCP Ecosystem, Creative Critique, Hardening & Release (Phases 12–15):** Hardened scoped MCP hub, frame-grounded visual review loops, performance/security audits, benchmarks, end-to-end verification, and final documentation.
