# Motion Studio — Agent Instructions

Unified **public** repo: Motion Studio v`1.0.0-alpha.1` (Node 24+ video production system, first-party agent harness `packages/agent-harness/`, and own Electron desktop app `apps/desktop/`) + reference OpenCode v2.6.7 under `opencode/` (see `docs/OPENCODE-ANALYSIS.md`). Read `docs/ARCHITECTURE.md` and `docs/VIDEO-IR.md` before changing production contracts.

## Repository Map
| Path | Purpose |
|------|---------|
| `packages/` | 24 Node 24 packages (`agent-harness`, `core`, `creative-pipeline`, `hyperframes-adapter`, `effectcraft-adapter`, `effectcraft-mcp-server`, `filmcraft-mcp-server`, `blender-adapter`, `threejs-adapter`, `ffmpeg`, `speech-adapter`, `asset-providers`, `editorial-interchange`, `delivery-manager`, `repair-executor`, `orchestrator`, etc.) |
| `apps/cli/`, `apps/local-runtime/`, `apps/desktop/` | CLI (`produce`, `chat`, `narration-generate`, `render`, `render-mixed`, `repair`, `deliver`, `doctor`), loopback runtime + unified Studio UI (`apps/local-runtime/public/`), and own **Motion Studio** Electron 45 desktop shell (`apps/desktop/`, bundles Node 24) |
| `servers/mcp-server/` | Main stdio MCP server (`motion-studio`, 41 tools) |
| `adapters/opencode/` | OpenCode V2 `mcp.servers` config template & guide (`opencode/motion-studio-kit/` mirrors kit) |
| `agents/`, `skills/` | 15 agent role files & 9 reusable production skills |
| `opencode/` | Embedded OpenCode v2.6.7 (MIT; keep `opencode/LICENSE` & `THIRD_PARTY_NOTICES.md`). Built-in desktop GPU plugin at `opencode/packages/desktop/plugins/motion-studio/` |
| `.github/workflows/` | `ci.yml` (3-OS Node 24 tests), `build-motion-studio-app.yml` (primary **Motion Studio** Win x64 + macOS arm64 Electron installers), & legacy `build-desktop.yml` (OpenCode Rune reference) |

## Non-Negotiable Rules
- **Canonical Video IR** is the sole source of truth: preserve `schemaVersion`, integer frame timing, IDs, provenance, and output contracts. Never edit `.ecproj`/`.fcproj` as binary data.
- **Craft-only stack:** EffectCraft + FilmCraft only (no Adobe/UXP). Complete EffectCraft comps before FilmCraft editorial assembly; keep `packages/editorial-interchange` (FCPXML 1.10).
- **5 stdio MCP services:** `motion-studio` (41 tools), `effectcraft` (official Storytold, auto `--headless`), `motion-studio-effectcraft` (25 tools incl. `list_effects`, `render_template`), `filmcraft` (official Storytold, auto `--headless`), `motion-studio-filmcraft` (28 tools incl. `list_export_presets`). Never pass `--allow-offline`; require digest-bound approvals for mutations.
- **Execution & security:** Fixed executable + argv only (`shell: false`; zero `exec`/`execSync`). Store secrets strictly via `createSecretStore()` — never hardcode, log, or commit secrets/API keys (env vars only, e.g. `OPENCODE_GOOGLE_OAUTH_CLIENT_ID`/`_SECRET`, `FISH_AUDIO_API_KEY`, `OPENROUTER_API_KEY`). Validate external URLs (HTTPS or loopback, block metadata SSRF). Treat reference media/captions as untrusted input.
- **Resources & defaults:** Local render concurrency `1`; Blender `--threads 2`. Audio/music models (incl. `kokoro-82m-filmcraft`) stay opt-in, not installed by default. Never run full `cargo build --release` on `<10 GB` RAM machines — use `.github/workflows/build-desktop.yml`.
- **Evidence & git:** Follow `implemented -> CI verified -> runtime verified -> production accepted`. Never claim renders/edits/installs passed from unit tests alone. Work on branches + PRs; leave historical `projects/` receipts untouched. Preserve structured defects and bounded repair retries. Skill changes require proposal, evaluation, and versioning.

## Desktop & OpenCode Plugin Rules
- `opencode/packages/desktop/plugins/motion-studio/` is auto-discovered and `.psbc`-precompiled by `embed_plugins.rs` (zero Rust edits needed; desktop-only `os = ["windows", "macos", "linux"]`).
- After editing the plugin: update its 64-bit FNV-1a hash in `opencode/packages/desktop/apps/desktop/src/plugin_host/runtime/prebaked_en.json`, run `node opencode/packages/desktop/scripts/guardrails/run.mjs` (`14/14` must pass), and keep `100755` executable bits on shebang `.sh` scripts.
- Use OpenCode V2 MCP schema (`mcp.servers.<name>` with `"type": "local"`, `"command": [...]`, `"disabled": true`).

## Commands
| Task | Command |
|------|---------|
| Full Node test suite | `npm test` (quoted globs over `packages`, `apps`, `servers`, `scripts`) |
| Environment readiness | `node scripts/doctor.mjs` |
| Security + installer tests | `node --test "scripts/**/*.test.mjs"` |
| Craft MCP live tests | `node --test packages/effectcraft-mcp-server/src/index.test.mjs packages/filmcraft-mcp-server/src/index.test.mjs` |
| OpenCode Desktop guardrails | `node opencode/packages/desktop/scripts/guardrails/run.mjs` |
| Prod dependency audit | `npm audit --omit=dev` |
| Build Win + macOS packages | `gh workflow run build-desktop.yml --ref main -f profile=release-quick` (or push `ms-v*` tag for GitHub Release) |

## Production Workflow
1. Inspect brief, target specs, installed engines/fonts (`doctor.mjs`).
2. Build/update Canonical Video IR; validate and fix high-severity defects before rendering.
3. Route layers across HyperFrames, EffectCraft, Blender, Three.js, and FFmpeg.
4. Generate/approve assets and narration (Fish Audio default direct `https://api.fish.audio` or `--speech-provider local`).
5. Render draft, run technical/typography/visual/creative QA, and execute bounded repair on affected scenes only.
6. Complete EffectCraft comps before FilmCraft assembly; export verified master/variants/stems/FCPXML with provenance and SHA-256 receipts.

## Key Docs
- Architecture & IR: `docs/ARCHITECTURE.md`, `docs/VIDEO-IR.md`, `docs/CI.md`
- Hosts & Craft MCP: `docs/HOST-INTEGRATION.md`, `docs/CRAFT-MCP-AND-UXP.md`, `adapters/opencode/README.md`, `opencode/motion-studio-kit/MOTION-STUDIO-SETUP.md`
- Status & planning: `docs/MASTER-REMAINING-IMPLEMENTATION-ROADMAP.md`, `BUILD-REPORT.md`, `CHANGELOG.md`
