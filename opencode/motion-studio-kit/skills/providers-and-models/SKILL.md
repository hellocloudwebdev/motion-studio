---
name: providers-and-models
description: Configure Motion Studio's 7 custom provider slots, Fish Audio speech transport/auth, and opt-in downloadable audio/music/voice models.
---

# Custom providers, credentials & optional audio models

## 7 Provider Slots (`packages/orchestrator/src/provider-config.mjs`)
Configured via the loopback Studio UI (`/settings` with `MOTION_STUDIO_TOKEN`) or `providers.json` (`0600`, non-secret fields only):
- `llm` (`openrouter`, `openai-compatible`, `anthropic`, `ollama`, `lm-studio`, `custom`)
- `image-gen` (local gradient default, OpenRouter opt-in, or custom HTTPS/loopback endpoint)
- `image-search` (Pexels opt-in or custom endpoint)
- `video-gen` (local animated-gradient MP4/WebM default or custom HTTPS/loopback endpoint)
- `video-search` (Pexels opt-in behind `MOTION_STUDIO_ENABLE_STOCK_SEARCH=true` + `PEXELS_API_KEY`)
- `audio` (default Fish Audio direct `https://api.fish.audio`, `--speech-provider local` offline fallback, custom `baseUrl`, `api` or Streamable HTTP `mcp` transport, `auto`/`api-key`/`bearer`/local-only `none` auth)
- `web-search` (opt-in custom endpoint; never leaks credentials on override)

## Security Rules
- Secrets live **exclusively** in `createSecretStore()` (OS Keychain / `secret-tool` / `aes-256-gcm` vault) or env vars — never in `providers.json`, HTML, API responses, CLI args, or git.
- All custom URLs must pass `validateProviderUrl()` (HTTPS or loopback `127.0.0.1`/`localhost`/`::1`; cloud metadata SSRF blocked).
- Paid providers stay opt-in; never incur spend without explicit producer approval.

## Optional Audio, Music & Voice Models (`/models`)
Managed by `packages/orchestrator/src/model-catalog.mjs` — **zero large models installed by default**:
- Built-in local synth (`local-synth-builtin`) is always ready offline.
- Opt-in downloads: `musicgen-small`, `musicgen-medium`, `ace-step-1-5`, `stable-audio-open-1-0`, `kokoro-82m-filmcraft` (`installedByDefault: false`), plus user-added custom HTTPS models (SHA-256 verified).
