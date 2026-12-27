# OpenCode v2.6.7 Analysis & Motion Studio Native Design

Motion Studio ships its **own** desktop application (`apps/desktop/`) and **own** first-party agent harness (`packages/agent-harness/`), informed by a full read-only audit of `opencode/` (OpenCode v2.6.7, MIT).

## Why We Did Not Ship Stock OpenCode Desktop
- **Coupling & branding:** `opencode/packages/desktop` is hard-wired to `opencode serve`, coding-agent concepts (`/api/vcs`, worktrees, LSP, code diffs), and hardcoded `win-install` / updater branding (`opencode-desktop.exe`, `ai.opencode.desktop*`, `https://opencode.ai/update`).
- **Media preview gap:** `rune::Player` relies on OS Media Foundation / AVPlayer and already punts open web codecs (`.webm`/`.ogv`/VP8/9/AV1) to CEF; it lacks native HTML5 `<video>`, `<canvas>`, WebGL/Three.js, and HyperFrames/GSAP live preview.
- **Build weight:** Full Rust/Rune fat-LTO release builds require ~10 GB RAM and 25–60 min CI runs, blocking local verification on ~7.7 GB hosts.
- **Security model:** OpenCode stores credentials as plaintext JSON in SQLite and permits arbitrary shell/PTY execution; Motion Studio keeps `createSecretStore()` and fixed-executable `shell: false` execution.

## Patterns Adopted into Motion Studio's Own Harness (`packages/agent-harness/`)
| Pattern | OpenCode Reference | Motion Studio Implementation |
| --- | --- | --- |
| Multi-tool approval queueing | Durable `session_part` / `call_id` state | `pendingToolQueue` finishes remaining tool calls after approve/deny |
| Startup crash settlement | `settleStaleToolCalls` | `settleStaleToolCalls()` repairs orphaned `toolCalls` IDs on load |
| Composable permissions + steering rejection | `permission/policy.ts`, `CorrectedError` | `deny > ask > allow`, session-scoped `allow-always` (`write`/`render` only), SHA-256 `argumentsSha256` digest binding, optional denial feedback |
| Head+tail output truncation | `tool-output.ts` (`2000` lines / `50 KiB`) | `truncateToolOutput()` UTF-8-safe split + `0600` spill file |
| Schema-guided input repair | `tool-input-repair.ts` | `repairAndValidateToolArgs()` coerces stringified JSON/scalars + reports repairs |
| Streaming + reasoning + retries | `publish-stream-event.ts`, `model-retry.ts` | OpenAI & Anthropic SSE with `reasoning_delta` / `thinking_delta`, `retry-after` cap, typed retry budgets |
| Cache-aware compaction | `session/compaction.ts` | Clips older oversized tool outputs before dropping middle turns without splitting `toolCalls`/`tool` pairs |
| Mid-turn inbox steering | `runner/index.ts` (`steer` vs `input`) | `enqueueInbox()` drained cleanly at step boundaries |
| Slash commands & live model picker | `config/plugin/command.ts`, `plugin/provider/` | `commands.mjs` (`/plan`, `/build`, `/qa`, `/doctor`, `/compact`, `/fork`, etc.) + `listProviderModels()` |

## Improvements Added Beyond OpenCode v2
- **Runtime doom-loop breaker:** Blocks identical `(toolName, sha256(args))` repeated ≥ 2× (OpenCode v2 retained `doom_loop` only in v1 config validation).
- **Per-tool execution timeouts:** `read` 30s, `write` 60s, `external-paid`/`mcp-write` 120s, `render` 900s.
- **Cryptographic approval digests:** Every approval binds `argumentsSha256` — not just wildcard `(action, resource)` strings.
- **Zero plaintext SQLite secrets:** Credentials live exclusively in `createSecretStore()` (OS keychain / encrypted vault / env vars).

## Intentionally Excluded
- Bun / Effect 4.1 DI / Drizzle SQLite event-sourcing complexity
- Arbitrary coding shell / `node-pty` / Code Mode Deno workers / dynamic npm provider installs
- Shadow Git snapshots of multi-GB binary renders
- Stock OpenCode UI chrome, icons, or VCS/LSP/worktree workflows

## Shell Choice: Electron 44.4.3 (`apps/desktop/`)
- Bundles **Node 24** (`ELECTRON_RUN_AS_NODE=1`) — zero separate Node install required for packaged users.
- Identical **Chromium** `<video>` / `<canvas>` / WebGL / HyperFrames preview on Windows and macOS with HTTP `Range` (`206 Partial Content`) scrubbing.
- Hardened preload: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, ephemeral loopback port `0`, in-memory 32-byte CSPRNG auth token (auto-unlocks transparently inside desktop app).
- Fast local verification on ~7.7 GB RAM hosts and fast CI packaging (~5–10 min Windows + macOS).
