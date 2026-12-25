# Speech providers

`narration-generate` (and MCP tool `video.generate_narration`) produces one narrated audio asset per production-script segment, plus narration cues with integer frame offsets and captions. The narration text comes from the Canonical Video IR; the default provider is **Fish Audio direct** (`https://api.fish.audio`), with `--speech-provider local` available as an offline fallback.

## Providers

| Provider | Flag value | Transport | Network | Credentials (env / `secretStore` only) | Asset `source` |
| --- | --- | --- | --- | --- | --- |
| Fish Audio (default) | `fish-audio` | `api` (default) or `mcp` | HTTPS (or loopback HTTP) | `FISH_AUDIO_API_KEY` (`FISH_API_KEY`), `FISH_AUDIO_AUTH_TOKEN`, or `none` on custom local endpoints | `fish-audio` |
| Platform offline TTS | `local` | local executable | none | none | `generated-local-speech` |

Both providers write 16-bit PCM WAV assets inside the project workspace, verify them with an independent FFprobe pass, and remove trailing silence with the same FFmpeg filter chain. Generated assets always keep `rightsStatus: "unknown"` and the command prints `rightsReviewRequired: true`; a provider-generated voice line is never automatically rights-cleared and needs producer review before publication.

## Fish Audio provider (default)

```bash
# Default direct API: POST https://api.fish.audio/v1/tts
node --env-file=.env.local apps/cli/src/index.mjs narration-generate projects/<project-id>/project.json \
  [--speech-model <fish-audio-model-id>] [--speech-voice <fish-audio-voice-id>]

# Custom base URL (e.g. proxy or self-hosted Fish Speech)
node --env-file=.env.local apps/cli/src/index.mjs narration-generate projects/<project-id>/project.json \
  --speech-base-url https://tts-proxy.example.com --speech-auth-mode bearer

# Local custom endpoint without auth
node apps/cli/src/index.mjs narration-generate projects/<project-id>/project.json \
  --speech-base-url http://127.0.0.1:8080 --speech-auth-mode none

# MCP transport (Streamable HTTP MCP server) with API key or bearer auth
node --env-file=.env.local apps/cli/src/index.mjs narration-generate projects/<project-id>/project.json \
  --speech-transport mcp --speech-mcp-url https://tts-mcp.example.com/mcp --speech-mcp-tool text_to_speech \
  --speech-auth-mode bearer
```

### Transport, base URL, and auth options

| Setting | CLI flag | Env var | Default | Notes |
| --- | --- | --- | --- | --- |
| Transport | `--speech-transport` | `FISH_AUDIO_TRANSPORT` | `api` | `api` (direct `POST <baseUrl>/v1/tts`) or `mcp` (Streamable HTTP MCP client) |
| Base URL | `--speech-base-url` | `FISH_AUDIO_BASE_URL` | `https://api.fish.audio` | Trailing slashes and optional `/v1/tts` suffix normalized; `https://` required except `http://` on `localhost`/`127.0.0.1`/`[::1]` |
| MCP URL | `--speech-mcp-url` | `FISH_AUDIO_MCP_URL` | — | Required when `transport` is `mcp`; same HTTPS/loopback validation |
| MCP Tool | `--speech-mcp-tool` | `FISH_AUDIO_MCP_TOOL` | `text_to_speech` | Must match `/^[a-zA-Z0-9_.:-]{1,100}$/` |
| Auth mode | `--speech-auth-mode` | `FISH_AUDIO_AUTH_MODE` | `auto` | `auto` (prefers `FISH_AUDIO_AUTH_TOKEN`, then `FISH_AUDIO_API_KEY`), `api-key`, `bearer`, or `none` (custom endpoints only) |
| Model | `--speech-model` | `FISH_AUDIO_MODEL` | `s2.1-pro-free` | Sent in the `model` header (API) or tool args/header (MCP) |
| Voice | `--speech-voice` | `FISH_AUDIO_VOICE_ID` | unset | Unset uses Fish Audio's server default voice |

Via MCP (`servers/mcp-server`), call `video.generate_narration` with `{ projectId, provider, transport, baseUrl, mcpUrl, mcpTool, authMode, model, voiceId, speed, locale, pronunciation, gain, timeoutMs }`. Secrets are **never** accepted as tool parameters or CLI flags (`--api-key`, `--speech-api-key`, `--auth-token`, `--speech-auth-token` are rejected).

### Credentials

Fish Audio is a separate account and subscription from OpenRouter; an `OPENROUTER_API_KEY` does **not** work against Fish Audio. Create the key at [fish.audio](https://fish.audio).

Set `FISH_AUDIO_API_KEY` (or `FISH_AUDIO_AUTH_TOKEN` for bearer/OAuth proxy/MCP auth) in a protected local environment or Motion Studio's `secretStore` — never in project JSON, CLI arguments, source control, logs or MCP tool inputs. For local development, keep it in the ignored `.env.local` and invoke Node with `--env-file=.env.local` as shown above. Failures print the HTTP status plus the provider message only; secrets are never echoed.

## Local offline fallback

```bash
node apps/cli/src/index.mjs narration-generate projects/<project-id>/project.json --speech-provider local
```

Uses the fixed platform executable: Windows SAPI (through a PowerShell script), macOS `say`, or Linux `espeak`. No key, no network.

### Free tier model and terms

The default model is `s2.1-pro-free` — the same weights as the paid `s2.1-pro`, priced at $0 and free through 2026-11-30 per the provider's documentation. Fish Audio's free tier gives **no text-to-speech or digital-persona availability guarantees (no TTFA/DPA)**, and the provider may use submitted requests to improve its models: do not send confidential script material you are not licensed to share. These terms are recorded verbatim in each generated asset's metadata (`providerFreeTier: true` plus a `terms` note) and in the command receipt (`providerTerms`).

## Rights

Generated narration is machine output whose provenance, model and provider terms are stored in the project, but clearance for a real publication is a producer decision. Keep `rightsStatus: "unknown"` until the producer reviews the voice, and use `assets approve-rights` to record that review explicitly.
