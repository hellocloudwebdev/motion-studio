---
name: filmcraft
description: Assemble verified scenes, footage, audio, captions, and color into a final editorial timeline in FilmCraft.
---

# FilmCraft editorial assembly

- Use FilmCraft for timeline editing, pacing, track management, transitions, captions, color, sound post, and master export.
- Build `.fcproj` sequences from verified scene outputs; interchange in via **FCPXML 1.10** (`packages/editorial-interchange`), FCP7 XML, OTIO, EDL, AAF, or OMF.
- Do not use FilmCraft as the default renderer for individual motion-graphics layers; complete EffectCraft comps first.
- Keep scene order and rational integer-frame timing aligned to Canonical Video IR.
- Every mutation requires an explicit digest-bound approval record (`gateApproval`). Never pass `--allow-offline` (offline media fails closed).
- **Kokoro TTS (`kokoro-82m-filmcraft`) is NOT installed by default**; download only via explicit approval or Settings -> Audio Models (`/models`).

## Separate MCP Servers
- **`filmcraft`:** Storytold's official headless CLI MCP server (`scripts/craft-mcp-launcher.mjs filmcraft`, auto `--headless`).
- **`motion-studio-filmcraft` (28 governed tools — prefer for production):**
  - Read-only/inspection: `check_engine`, `list_export_presets` (**45 built-in presets** via `export --list-presets`), `list_commands`/`describe_command`, `inspect_project`, `inspect_sequence`, `inspect_mixer`, `list_tts_voices`, `probe_media`, `plan_editorial_assembly`.
  - Editorial & post: `import_interchange`, `apply_transition`, `add_captions`, `import_captions`, `export_captions`, `set_clip_audio_gain`, `auto_match_loudness`, `generate_ducking`, `add_markers`, `detect_scene_cuts`, `speed_clip`, `create_tts_narration`, `download_tts_voices` (approval-gated), `run_command`, `run_batch`.
  - Verified outputs: `export_master` (supports `aac`, `mp3`, `mjpeg`, `mxf-op1a`, `mxf-opatom`, `apv`, plus H.264/ProRes formats with audio-only FFprobe checks), `export_frame`, `render_frame`.
  - Optional loopback HTTP mode: `http://127.0.0.1:7430/mcp` (optional `MOTION_STUDIO_CRAFT_HTTP_TOKEN`).
- **Launcher & Settings (updated 2026-12-31):**
  - Launch via `scripts/craft-studio-mcp-launcher.mjs filmcraft` (calls `startFilmcraftStdioServer()` directly).
  - Configure all CLI flags (`binaryPath`, `mode`, `bridgePort`, `dataDir`, `gpuRendering`, `readRoots`, `writeRoots`, export format/preset/range/scale/quality, `--no-audio`, `--queue`) in **Settings → Craft Software** (`~/.motion-studio-secrets/craft-settings.json`). `--allow-offline` is strictly policy-locked **OFF**.
  - Export/render timeouts default to **`0` (unlimited)**.
  - Verified live read-only tools: `check_engine`, `list_commands`, `describe_command`, `probe_media`, `list_export_presets`, `list_tts_voices`. Mutating tools require Ed25519 human-signed approval; note `filmcraft.run_command` expects `{ command: "<id>", params?: {} }` and `filmcraft.detect_scene_cuts` expects `{ mediaPath }`.
