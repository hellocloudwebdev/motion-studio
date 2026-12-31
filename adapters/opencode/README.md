# OpenCode (V2 & Rune Desktop) integration

Motion Studio plugs directly into **OpenCode V2 CLI & Rune Desktop** (MIT License, `anomalyco/opencode`) — either the stock desktop app (`opencode-desktop`) or the customized companion fork (`D:\PROJECTS\motions\opencode-studio`, which embeds the built-in `Motion Studio` GPU panel).

1. Copy `adapters/opencode/opencode.json` to `~/.config/opencode/opencode.json` (or your video project's `opencode.json`).
   - OpenCode V2 requires servers nested under `mcp.servers.<name>` with `"type": "local"` and `"command": [...]` (use `"disabled": true` rather than `"enabled": false` if disabling one).
2. Replace `<MOTION_STUDIO_INSTALL>` with the absolute path to your `motion-studio` folder (forward slashes work on Windows, macOS, and Linux).
3. Optionally copy `agents/*.md` into `~/.config/opencode/agent/` and `skills/*` into `~/.config/opencode/skills/`.
4. Configure any LLM provider directly inside OpenCode Desktop (OpenRouter, Anthropic, OpenAI-compatible, Ollama, LM Studio, or custom endpoints).
5. Restart OpenCode (or run `opencode mcp list`) and confirm all 5 stdio services report `connected`:
   - `motion-studio` (`56` `video.*` + `8` async `render.*` = `64` tools)
   - `effectcraft` (Storytold official, auto `--headless` / `--when-closed`)
   - `motion-studio-effectcraft` (`25` `effectcraft.*` tools)
   - `filmcraft` (Storytold official, auto `--bridge` / `--headless`)
   - `motion-studio-filmcraft` (`28` `filmcraft.*` tools)

### Built-in Desktop plugin (companion fork)
When running the customized **Motion Studio Desktop** fork (`opencode-studio`), the built-in `motion-studio` panel is already embedded (`packages/desktop/plugins/motion-studio/`). Open it with `/motion` or the side-panel launcher to run `scripts/doctor.mjs`, check local runtime health (`127.0.0.1:47831/health`), open Provider Settings, or copy the V2 `mcp.servers` snippet.
