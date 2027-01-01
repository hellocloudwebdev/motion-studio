---
name: providers-and-models
description: "Configure and route LLM, image, video, audio, search, TTS, and optional local model providers securely. Use for API providers, credentials, custom endpoints, voices, model downloads, or provider failures."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["provider config", "api key", "model provider", "fish audio", "text to speech", "tts voice", "voice model", "local model download", "openrouter", "ollama", "custom endpoint"]
requiredCapabilities: ["planning"]
dependencies: []
defaultEnabled: true
deprecated: false
---
# Providers, credentials and models

## Provider policy
Motion Studio may expose LLM, image generation/search, video generation/search, audio/TTS and web-search slots. The currently documented seven-slot inventory is a repository snapshot; inspect the active provider configuration and live settings for exact IDs and support.

## Secure credential handling
- Secrets belong only in the OS keychain/secret store or environment variables supported by the app. Never place secret values in JSON config, project IR, HTML, logs, command-line arguments, prompts, screenshots, generated files or Git.
- Do not echo secrets while diagnosing auth. Report only presence/validity status and masked identifiers.
- Validate custom URLs with the application's URL validator. Require HTTPS for remote endpoints and permit loopback only when intended. Block metadata-service, private-network and redirect-based SSRF paths. Revalidate redirects and DNS/IP resolution at connection time where applicable.
- Preserve existing secrets when a UI field is left blank/masked. Do not replace a stored secret with placeholder text.

## Provider selection
1. Define task needs: modality, language, quality, latency, context, streaming, structured output, privacy and offline requirement.
2. Check provider status, model availability, account readiness, rate limits, request schema, pricing and current terms.
3. Prefer local/no-cost paths for preview when sufficient; use paid services only after explicit producer approval. Estimate usage/cost before dispatch when data is available.
4. Configure fallback chains with explicit criteria (auth error, timeout, rate limit, unsupported feature). Never silently send private user content to a different provider.
5. Record provider/model/version, settings, input/output hashes and user approval.

## Voice/TTS production
Select voice by language/script coverage, accent, style, license, pronunciation control, emotional range and character consistency. Generate a short sample before committing. Maintain a pronunciation dictionary and stable voice ID per character. For Hindi/Hinglish/Devanagari, verify pronunciation and glyphs separately. Timestamp words/phrases where available; align to frame clock and preserve human-readable script.

## Optional models
Large audio/music/voice models are opt-in. Do not download or install them without explicit approval. Verify official origin, license, checksum, required disk/RAM/VRAM, runtime compatibility and intended usage. A model downloaded successfully is not proof it can run on the current hardware.

## Rights and privacy
Check model/provider content rights and retention terms for commercial use. Record asset/model licenses and consent for voice cloning or identifiable speakers. Do not imitate a real person's voice without appropriate authorization. Do not use a stock or generated voice as an endorsed testimonial.

## Failure handling
On provider failure, inspect status and structured error. Do not dump tokens or repeat paid requests blindly. Idempotency keys or job lookup should be used where available. Stop on unexpected billing, credential disclosure, region/privacy conflict or unclear voice rights.

## Handoff
Return provider and model IDs, configuration profile (not secrets), price/usage approval, language/voice metadata, pronunciation overrides, rights status, generation job IDs, output hashes and validation result.

## Live Motion Studio Defaults & Model Store
- **Audio & Narration (`audio` slot):** defaults to Fish Audio `s3-pro-free` via Streamable HTTP MCP **`https://api.fish.audio/mcp`**; both Fish Audio and `custom` providers can switch freely between **`mcp`** and **`api`** (`POST /v1/tts`, supporting `s3-pro-free`, `s3-pro`, `drama-3`, `s2.1-pro`, `s2.1-pro-free`, `s2-pro`, `s1`, `chunk_length`, `latency`, `normalize`, `repetition_penalty`, `prosody.normalize_loudness`, and multi-speaker `reference_id`). Live MCP tools can be probed via `POST /api/providers/audio/mcp-tools` without spend.
- **Optional Audio & Voice Models (`/models`):** `DEFAULT_MODEL_CATALOG` keeps only **`kokoro-82m-filmcraft`** (`~334 MB`, `Apache-2.0`, `installedByDefault: false`), downloaded directly from **`https://huggingface.co/hexgrad/Kokoro-82M`** (`config.json`, `kokoro-v1_0.pth`, 9 EN + 4 HI voice `.pt` files) with streaming progress and SHA-256 verification. Custom model files can be uploaded or imported from PC (`.onnx`, `.safetensors`, `.bin`, `.gguf`, `.pt`, `.pth`, `.ckpt`, `.npz`, `.zip`, `.tar`, `.gz`, `.tgz`, `.model`; up to 2 GiB, symlink-guarded, `0600` atomic copy).
