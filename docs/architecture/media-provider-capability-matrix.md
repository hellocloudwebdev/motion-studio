# Media Provider Capability Matrix

Source of truth: [capability-registry.mjs](../../packages/asset-providers/src/capability-registry.mjs).

| Provider / Engine | Capabilities | Status | Paid / Approval | Required Env Vars (Names Only) | Notes |
|---|---|---|---|---|---|
| `ffmpeg-lavfi` | `audio.sfx`, `audio.music`, `image.generate`, `video.generate` | `implemented-verified` | No (local, `$0`) | None | Deterministic local synthesis; `rightsStatus: generated`. |
| `openrouter-image` | `image.generate` | `implemented-unverified` | Yes (approval required) | `OPENROUTER_API_KEY` | OpenRouter `chat/completions` image output; `rightsStatus: unknown`. |
| `pexels-stock` | `stock.image`, `stock.video` | `implemented-unverified` | No (API key opt-in) | `MOTION_STUDIO_ENABLE_STOCK_SEARCH`, `PEXELS_API_KEY` | Opt-in search and HTTPS download; `rightsStatus: unknown`. |
| `custom-http-media` | `image.generate`, `video.generate`, `stock.image`, `web.search` | `implemented-unverified` | Yes (approval required) | Per-slot secret store | SSRF-guarded HTTPS or loopback endpoints configured in Settings. |
| `fish-audio-tts` | `audio.tts` | `partial` | Yes (approval required) | `FISH_AUDIO_API_KEY` | MCP default (`https://api.fish.audio/mcp`) or OpenAPI `/v1/tts`. |
| `kokoro-82m-local` | `audio.tts` | `partial` | No (local opt-in) | None | Opt-in HuggingFace bundle install; local worker expects ONNX files. |
| Unavailable modalities | `image.edit`, `video.edit`, `audio.transcribe`, `audio.convert`, `embeddings` | `missing` | N/A | N/A | Never routed silently to text-only LLMs. |

## Adapter Contract

Every registered adapter implements:
`getCapabilities()`, `healthCheck()`, `validateRequest(input)`, `submit(input, idempotencyKey, options)`, `getJob(jobId)`, `cancel(jobId)`, `getResult(jobId)`, `estimateCost(input)`, `normalizeError(error)`.
