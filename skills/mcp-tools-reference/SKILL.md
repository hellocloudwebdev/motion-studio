---
name: mcp-tools-reference
description: Verified live reference for all 117 Motion Studio MCP tools (56 video.*, 8 render.*, 25 effectcraft.*, 28 filmcraft.*) plus raw EffectCraft/FilmCraft CLI servers, exact parameter keys, and unlimited-render watchdog usage.
---

# Motion Studio MCP Tools Reference (Live Verified 2026-12-31)

## The 5 Stdio MCP Servers
| Server ID | Launcher | Tools | Notes |
|---|---|---|---|
| `motion-studio` | `scripts/mcp-launcher.mjs` | **64** (`56 video.*` + `8 render.*`) | Canonical IR, planning, SFX, narration, **`motion-render@1.0.0`** (zero-dep Chromium CDP + FFmpeg, `hyperframes` npm package removed; auto-muxes audio), async queue watchdog |
| `motion-studio-effectcraft` | `scripts/craft-studio-mcp-launcher.mjs effectcraft` | **25** `effectcraft.*` | Approval-gated compositing/VFX wrapper (calls `startEffectCraftStdioServer()`) |
| `motion-studio-filmcraft` | `scripts/craft-studio-mcp-launcher.mjs filmcraft` | **28** `filmcraft.*` | Approval-gated editorial/export wrapper (calls `startFilmcraftStdioServer()`) |
| `effectcraft` | `scripts/craft-mcp-launcher.mjs effectcraft` | **28** raw CLI tools | Reads `Settings → Craft Software` (`craft-settings.json`); auto `--headless` / `--when-closed` |
| `filmcraft` | `scripts/craft-mcp-launcher.mjs filmcraft` | **17** raw CLI tools | Reads `Settings → Craft Software` (`craft-settings.json`); `--allow-offline` locked OFF |

*(MCP Hub IDs now match `adapters/opencode/opencode.json` exactly: `motion-studio-effectcraft` and `motion-studio-filmcraft`.)*

## Key Parameter Shapes (Avoiding Validation Mistakes)
- **Canonical Video IR layer:** use `transform: { x, y, width, height }`, `style: { backgroundColor, color, ... }`, `typography: { family, sizePx, weight }`, `content: { text }`. Never use `bounds`, `style.fill`, or `style.fontSize` (now rejected explicitly by `validate_project`).
- **`video.create_production_brief`:** `{ intake: { idea: "non-empty string", platform?, durationSeconds?, ... } }`.
- **`video.build_design_component`:** `title-card` requires `{ headline: "...", subheadline? }`.
- **`video.generate_narration`:** accepts top-level `script: [{ narration: "..." }]`, `production.script`, `planning.script`, **or** per-scene `scene.narration`. Auto-fits segments to scene durations (`fitToScene: true`), backs up previous takes as `.prev.<ext>`, and bumps `project.revision`.
- **`video.generate_sfx`:** 13 deterministic FFmpeg `lavfi` kinds: `whoosh`, `shimmer`, `pop`, `riser`, `impact`, `thud`, `ding`, `boing`, `record_scratch`, `clock_tick`, `keyboard`, `party_horn`, `camera_click`.
- **`effectcraft.run_command` / `filmcraft.run_command`:** require digest-bound Ed25519 human approval for mutations.
- **Craft read-only verified tools:** `effectcraft.check_engine`, `effectcraft.list_commands`, `effectcraft.describe_command`, `effectcraft.list_effects`, `effectcraft.list_fonts`; `filmcraft.check_engine`, `filmcraft.list_commands`, `filmcraft.describe_command`, `filmcraft.probe_media`, `filmcraft.list_export_presets`, `filmcraft.list_tts_voices`.

## Unlimited Render Timeout & Agent Watchdog Workflow
- **Policy:** Render/export timeouts default to **`0` (unlimited)** across `job-queue.mjs`, `effectcraft-adapter`, `threejs-adapter`, `effectcraft-mcp-server`, and `filmcraft-mcp-server`. Large videos are never killed by an arbitrary clock cap.
- **Sync renders (`video.render_project`):** auto-mux `project.audio.tracks` into AAC 48 kHz stereo inside the MP4, emit periodic MCP `notifications/progress` heartbeats, and set `productionReady: false` with `AUDIO_MISSING_IN_OUTPUT` if audio was declared/required but missing.
- **Async renders (`render.*`):** call `render.create_job` → `render.start` → poll **`render.check_health`** periodically. Inspect `elapsedSeconds`, `idleSeconds`, `stalled`, `lowMemory`, `errorLines`, and `recommendation` (`continue` | `inspect-errors` | `consider-cancel`). Cancel explicitly with `render.cancel` only on real errors or user request.

## Craft Software Settings
Open **Settings → Craft Software** in the Studio UI (backed by `/api/craft/settings` & `~/.motion-studio-secrets/craft-settings.json`) to configure EffectCraft & FilmCraft binary paths, `headless`/`live` mode, bridge ports, `--when-closed`, `--autosave`, `--gpu`, `EFFECTCRAFT_HELPERS`, `--data-dir`, read/write confinement roots, default encoding/EXR/export settings, and render watchdog intervals.
