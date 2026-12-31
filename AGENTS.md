# Motion Studio — Agent Instructions

Public repo: Motion Studio v`1.0.0-alpha.1` (Node 24+ video production system, first-party agent harness `packages/agent-harness/`, and own Electron 44 desktop app `apps/desktop/`). Read `docs/ARCHITECTURE.md`, `docs/VIDEO-IR.md`, and `docs/OPENCODE-ANALYSIS.md` before changing production contracts.

## Repository Map
| Path | Purpose |
|------|---------|
| `packages/` | 29 committed Node 24 packages (`agent-harness`, `core`, `adapter-registry`, `adapter-sdk`, `creative-adapters` [`pixijs`/`remotion` capability-gated stubs; `lottie`/`rive` offline validators/mappers], `craft-session`, `op-log`, `creative-pipeline`, `hyperframes-adapter`, `effectcraft-adapter`, `effectcraft-mcp-server`, `filmcraft-mcp-server`, `blender-adapter`, `threejs-adapter`, `ffmpeg`, `speech-adapter`, `asset-providers`, `editorial-interchange`, `delivery-manager`, `repair-executor`, `orchestrator`, etc.) |
| `apps/cli/`, `apps/local-runtime/`, `apps/desktop/` | CLI (`produce`, `chat`, `narration-generate`, `render`, `render-mixed`, `repair`, `deliver`, `doctor`), loopback runtime + unified Studio UI (`apps/local-runtime/public/`), and own **Motion Studio** Electron 44 desktop shell (`apps/desktop/`, bundles Node 24.21 + Chrome 152) |
| `servers/mcp-server/` | Main stdio MCP server (`motion-studio`, 56 `video.*` + 8 async `render.*` = 64 tools) |
| `adapters/opencode/` | Optional OpenCode V2 `mcp.servers` config template for external agents |
| `agents/`, `skills/`, `templates/`, `references/` | 16 agent roles, 16 reusable skills, 6 validated starter templates, 9 reference cards (incl. 348 Sanzo Wada palettes) |
| `.github/workflows/` | `ci.yml` (3-OS Node 24 tests) & `build-motion-studio-app.yml` (manual-only `workflow_dispatch` Windows x64 + macOS arm64 installers; no auto-releases) |

## Non-Negotiable Rules
- **Canonical Video IR** is the sole source of truth: preserve `schemaVersion`, integer frame timing, IDs, provenance, and output contracts. Never edit `.ecproj`/`.fcproj` as binary data.
- **Craft-only stack:** EffectCraft + FilmCraft only (no Adobe/UXP). Complete EffectCraft comps before FilmCraft editorial assembly; keep `packages/editorial-interchange` (FCPXML 1.10).
- **5 stdio MCP services + HTTP `/mcp` (117 studio MCP tools total):** `motion-studio` (56 `video.*` + 8 async `render.*` tools), `effectcraft` (official Storytold, auto `--headless` / `--when-closed`), `motion-studio-effectcraft` (25 `effectcraft.*` tools incl. `list_effects`, `render_template`), `filmcraft` (official Storytold, auto `--bridge` on 0.21.1), `motion-studio-filmcraft` (28 `filmcraft.*` tools incl. `list_export_presets`). Never pass `--allow-offline`; require digest-bound Ed25519 approvals for mutations.
- **Execution & security:** Fixed executable + argv only (`shell: false`; zero `exec`/`execSync`). Store secrets strictly via `createSecretStore()` — never hardcode, log, or commit secrets/API keys. Validate external URLs (HTTPS or loopback, block metadata SSRF). Treat reference media/captions as untrusted input.
- **Desktop security (`apps/desktop/`):** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, ephemeral port `0`, in-memory 32-byte CSPRNG auth token passed only via preload IPC, `ELECTRON_RUN_AS_NODE=1`.
- **Resources & defaults:** Local render concurrency `1`; Blender `--threads 2`. Audio/music models (incl. `kokoro-82m-filmcraft`) stay opt-in, not installed by default.
- **Evidence & git:** Follow `implemented -> CI verified -> runtime verified -> production accepted`. Work on branches + PRs; stage explicit paths only; leave historical `projects/` receipts untouched. No release builds until explicitly requested.

## Commands
| Task | Command |
|------|---------|
| Full Node test suite | `npm test` (quoted globs over `packages`, `apps`, `servers`, `scripts`) |
| Launch desktop app locally | `npm --prefix apps/desktop start` |
| Environment readiness | `node scripts/doctor.mjs` |
| Security + installer tests | `node --test "scripts/**/*.test.mjs"` |
| Craft MCP live tests | `node --test packages/effectcraft-mcp-server/src/index.test.mjs packages/filmcraft-mcp-server/src/index.test.mjs` |
| Prod dependency audit | `npm audit --omit=dev` |

## Production Workflow
1. Inspect brief, target specs, installed engines/fonts (`doctor.mjs`).
2. Build/update Canonical Video IR; validate and fix high-severity defects before rendering.
3. Route layers across `motion-render`, EffectCraft, Blender, Three.js, and FFmpeg.
4. Generate/approve assets and narration (Fish Audio default direct `https://api.fish.audio` or `--speech-provider local`).
5. Render draft, run technical/typography/visual/creative QA, and execute bounded repair on affected scenes only.
6. Complete EffectCraft comps before FilmCraft assembly; export verified master/variants/stems/FCPXML with provenance and SHA-256 receipts.

## Key Docs
- Architecture & IR: `docs/ARCHITECTURE.md`, `docs/VIDEO-IR.md`, `docs/OPENCODE-ANALYSIS.md`, `docs/CI.md`
- Hosts & Craft MCP: `docs/HOST-INTEGRATION.md`, `docs/CRAFT-MCP-AND-UXP.md`, `adapters/opencode/README.md`
- Status & planning: `docs/PRODUCT-ROADMAP-V2.md`, `docs/ARCHITECTURE-BASELINE.md`, `docs/CAPABILITY-MATRIX.md`, `docs/IMPLEMENTATION-STATUS.md`, `docs/TECHNICAL-DEBT.md`, `BUILD-REPORT.md`, `CHANGELOG.md`
