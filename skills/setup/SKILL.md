---
name: motion-studio-setup
description: Set up, diagnose or update the Motion Studio local video-production environment, 5 craft MCP servers, OpenCode V2 integration, and Studio UI.
---

# Motion Studio setup

1. Inspect `VERSION`, `AGENTS.md`, `docs/INSTALLATION.md`, and `docs/HOST-INTEGRATION.md` before changing setup.
2. Run `node scripts/doctor.mjs` to inspect Node 24+, npm, FFmpeg/FFprobe (`libass`), Blender (`--threads 2` cap), **`motion-render`** + installed Chrome/Edge/Chromium, EffectCraft CLI, FilmCraft CLI, and credential *presence* booleans (never read secret values).
3. On a fresh machine, run `.\install.ps1` (Windows) or `./install.sh` (macOS/Linux). Do not bypass OS package-manager prompts or auto-install optional voice/music models (`kokoro-82m-filmcraft` stays opt-in).
4. Verify the **5 separate stdio MCP servers** (craft-only stack; zero Adobe/UXP):
   - `motion-studio` (64 tools — 56 `video.*` + 8 async `render.*` incl. `render.check_health`; renders via `motion-render@1.0.0`)
   - `effectcraft` (Storytold official CLI MCP, auto `--headless` / `--when-closed`; reads `Settings → Craft Software`)
   - `motion-studio-effectcraft` (25 governed tools incl. `list_effects`, `render_template`)
   - `filmcraft` (Storytold official CLI MCP, auto `--bridge` on 0.21.1; reads `Settings → Craft Software`)
   - `motion-studio-filmcraft` (28 governed tools incl. `list_export_presets`)
5. For **OpenCode V2 CLI / Rune Desktop**, use `adapters/opencode/opencode.json` (`mcp.servers.<name>` with `"type": "local"` and `"command": [...]`; disable with `"disabled": true`).
6. For external API keys and custom providers, store secrets strictly through `createSecretStore()` or the loopback Studio UI (`MOTION_STUDIO_TOKEN` required, `http://127.0.0.1:47831/settings` and `/models`).
7. Run `npm test`, `node --test "scripts/**/*.test.mjs"`, and `npm audit --omit=dev` after setup or updates. Back up user-level configs before editing.

Report installed software, detected craft CLIs, host integrations, skipped optional items (`kokoro-82m`, paid API opt-ins), and warnings separately. Never claim an engine works solely because its package is installed.
