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
- `audio` (default Fish Audio `s3-pro-free` direct `https://api.fish.audio`, supports `s3-pro`, `drama-3`, `s2.1-pro`, voice library search via `list_voices` / `GET /model`, inline `[emotion]` cues, `prosody.speed`/`volume`, `temperature`/`topP`, `--speech-provider local` offline fallback, custom `baseUrl`, `api` or Streamable HTTP `mcp` transport, `auto`/`api-key`/`bearer`/local-only `none` auth)
- `web-search` (opt-in custom endpoint; never leaks credentials on override)

## Security Rules
- Secrets live **exclusively** in `createSecretStore()` (OS Keychain / `secret-tool` / `aes-256-gcm` vault) or env vars — never in `providers.json`, HTML, API responses, CLI args, or git.
- All custom URLs must pass `validateProviderUrl()` (HTTPS or loopback `127.0.0.1`/`localhost`/`::1`; cloud metadata SSRF blocked).
- Paid providers stay opt-in; never incur spend without explicit producer approval.

## Optional Audio & Voice Models (`/models`)
Managed by `packages/orchestrator/src/model-catalog.mjs` — **zero large models installed by default**:
- Single default opt-in download: `kokoro-82m-filmcraft` (`335 MB`, `Apache-2.0`, `installedByDefault: false`).
- Custom models can be uploaded or imported directly from the user's PC (`.onnx`, `.safetensors`, `.bin`, `.gguf`, `.pt`, `.pth`, `.ckpt`, `.npz`, `.zip`, `.tar`, `.gz`, `.tgz`, `.model`; streamed with SHA-256 verification and `0600` atomic copy under `~/.motion-studio-models/<id>/`), or registered via a custom HTTPS download URL.
