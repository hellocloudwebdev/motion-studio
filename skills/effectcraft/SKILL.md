---
name: effectcraft
description: Plan and produce specialist EffectCraft motion graphics, compositing, effects, expressions, and .ectemplate renders.
---

# EffectCraft production

- Use EffectCraft for complex motion graphics, compositing, effects (**308 built-in** via `exec effect.list --json`), expressions (`transform/`, `effects/#`, `color/`, `geometry/`, `opacity`), and 3D cameras/lights.
- Treat the Canonical Video IR as source of truth; `.ecproj` files are derived versioned JSON artifacts (never edit as binary).
- Auto-detects CLI capabilities (`--headless`, `--automation-read-root`, `--automation-write-root`, `--autosave`, `--allow-missing`, `--allow-missing-effects`, `--list-presets`, `--template`, `--when-closed`).
- Every mutation requires an explicit digest-bound approval record (`gateApproval`); alpha tool — verify renders via FFprobe + SHA-256, never trust receipt metadata alone.
- Complete EffectCraft comps **before** FilmCraft editorial assembly.

## Separate MCP Servers
- **`effectcraft`:** Storytold's official headless CLI MCP server (`scripts/craft-mcp-launcher.mjs effectcraft`, auto `--headless`).
- **`motion-studio-effectcraft` (25 governed tools — prefer for production):**
  - Read-only/inspection: `check_engine` (optional `readRoots`/`writeRoots`), `list_effects` (308 live effects), `list_commands`/`describe_command`, `inspect`, `get_property`, `layer_props`, `list_fonts`, `plan_scene`.
  - Compositing & interchange: `add_mask`, `set_track_matte`, `set_blend_mode`, `set_parent`, `add_marker`, `set_work_area`, `import_timeline`, `export_timeline`, `export_lottie`, `run_command`, `run_batch`.
  - Verified renders: `render_scene`, `render_comp`, `render_frame`, `render_queue`, **`render_template`** (`.ectemplate` rendering, capability-checked `--allow-missing-effects`).
  - Arbitrary JavaScript `script` / `script_ui` surfaces stay unexposed (`allowArbitraryScript: false`).
  - Optional loopback HTTP mode: `http://127.0.0.1:7420/mcp` (optional `MOTION_STUDIO_CRAFT_HTTP_TOKEN`).
- **Launcher & Settings (updated 2026-12-31):**
  - Launch via `scripts/craft-studio-mcp-launcher.mjs effectcraft` (calls `startEffectCraftStdioServer()` directly).
  - Configure all CLI flags (`binaryPath`, `mode`, `bridgePort`, `whenClosed`, `autosave`, `gpu`, `helpersEnabled`, `readRoots`, `writeRoots`, `allowMissing`, `allowMissingEffects`, encoding defaults) in **Settings → Craft Software** (`~/.motion-studio-secrets/craft-settings.json`; env vars override saved values).
  - Render timeouts default to **`0` (unlimited)** so long compositions are never killed arbitrarily.
  - Verified live read-only tools: `check_engine`, `list_commands`, `describe_command`, `list_effects`, `list_fonts`. Mutating tools (`run_command`, `render_*`, `export_*`, `add_mask`, etc.) require Ed25519 human-signed approval; note `effectcraft.run_command` expects `{ command: "<id>", params?: {} }`.
