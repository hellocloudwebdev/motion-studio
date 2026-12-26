# Motion Studio Desktop (OpenCode Rune Fork)

This companion repo is a shallow fork of [`anomalyco/opencode`](https://github.com/anomalyco/opencode) (MIT License — original `LICENSE` and `THIRD_PARTY_NOTICES.md` preserved intact) customized for **Motion Studio** (craft-only stack: EffectCraft + FilmCraft + HyperFrames + Blender + Three.js + FFmpeg).

## What Is Added (Cleanly Isolated from Core OpenCode)
1. **Built-in native GPU Desktop plugin** (`packages/desktop/plugins/motion-studio/`):
   - Auto-discovered and `.psbc`-precompiled by `apps/desktop/embed_plugins.rs` (zero Rust modifications needed).
   - Opens as a **Motion Studio** side panel and `/motion` slash command.
   - Runs `node scripts/doctor.mjs` safely via fixed-argv `Process.RunAsync` (no shell), checks loopback local runtime health (`http://127.0.0.1:47831/health`), opens Provider Settings UI, and copies the OpenCode V2 `mcp.servers` JSON snippet.
   - Never reads, logs, or stores secrets.
2. **Pre-packaged kit** (`motion-studio-kit/`):
   - `opencode.jsonc` — OpenCode V2 `mcp.servers` template for all 5 stdio MCP services (`motion-studio`, `effectcraft`, `motion-studio-effectcraft`, `filmcraft`, `motion-studio-filmcraft`).
   - `agents/` — all 15 Motion Studio agent role files.
   - `skills/` — all 9 Motion Studio skill folders.
3. **GitHub Actions Desktop builder** (`.github/workflows/build-motion-studio-desktop.yml`):
   - Builds on standard GitHub-hosted runners (`windows-latest`, `ubuntu-latest`, `macos-latest`) using `--profile release-quick`, branded with:
     - `OPENCODE_RUNE_WINDOW_TITLE=Motion Studio Desktop`
     - `OPENCODE_RUNE_BUNDLE_ID=com.hellocloudwebdev.motion-studio-desktop`
     - `OPENCODE_RUNE_URL_SCHEME=motionstudio`
   - Bundles `motion-studio-kit/`, `LICENSE`, and `THIRD_PARTY_NOTICES.md` alongside the native binary.

## Connect Motion Studio MCP Servers
1. Copy `motion-studio-kit/opencode.jsonc` to `~/.config/opencode/opencode.jsonc` (or your video project's `opencode.jsonc`).
2. Replace `<MOTION_STUDIO_INSTALL>` with the absolute path to your `motion-studio` folder (forward slashes work on Windows, macOS, and Linux).
3. Copy `motion-studio-kit/agents/*` to `~/.config/opencode/agent/` and `motion-studio-kit/skills/*` to `~/.config/opencode/skills/` if desired.
4. Connect any LLM provider directly inside OpenCode Desktop (OpenRouter, Anthropic, OpenAI-compatible, Ollama, LM Studio, or custom base URL) — OpenCode's native provider manager handles keys securely.
5. Verify in OpenCode Desktop or CLI:
   ```sh
   opencode mcp list
   ```
   All 5 servers should report `connected`.

## Build Custom Desktop Binaries
Do **not** run a full plain release build on a `<10 GB` RAM machine (OpenCode's README notes `rustc` release builds need `~10 GB RAM` and `25–60 min`). Instead, push this repo to GitHub and trigger **Actions -> Build Motion Studio Desktop** (`workflow_dispatch` or push a `ms-v*` tag).
