---
name: opencode-desktop
description: "[DEPRECATED] Legacy notes for the removed Rust/Rune OpenCode Desktop fork. Motion Studio now ships its own Electron 44 desktop app in apps/desktop/."
---

# [DEPRECATED] Motion Studio Desktop (Legacy OpenCode Rune fork)

> **Deprecated (2026-12-29):** The embedded Rust/Rune `opencode/packages/desktop/` fork referenced below is **no longer shipped** in this repository. Motion Studio now ships its own **Electron 44.4.3** desktop app under `apps/desktop/` wrapping `apps/local-runtime/` and `packages/agent-harness/` (see `docs/OPENCODE-ANALYSIS.md` and `docs/ARCHITECTURE-BASELINE.md`). External OpenCode users can connect via `adapters/opencode/`.

The original reference notes are kept below for historical provenance only.

The unified public repo embeds `anomalyco/opencode` v2.6.7 (MIT License) under `opencode/`. Keep `opencode/LICENSE` and `opencode/packages/desktop/THIRD_PARTY_NOTICES.md` intact.

## Built-in GPU plugin (`opencode/packages/desktop/plugins/motion-studio/`)
- Auto-discovered and `.psbc`-precompiled by `embed_plugins.rs` (zero Rust edits needed). Scoped to `os = ["windows", "macos", "linux"]` because `Process.RunAsync` is desktop-only.
- Uses fixed-argv `Process.RunAsync` (`node scripts/doctor.mjs`, no shell), loopback-only `Http.FetchAsync` (`/health`), `Store`, `Toast.Show({ title, variant })` / `Toast.Success`/`Error`, and `@opencode/ui` props (`px`/`py`, `scrollY`, never shorthand `p`).
- Never read, print, or persist secrets in the plugin.

## Mandatory checks after editing `opencode/packages/desktop/`
1. Recompute the 64-bit FNV-1a hash of `plugins/motion-studio/` and update `opencode/packages/desktop/apps/desktop/src/plugin_host/runtime/prebaked_en.json` (`19/19` native hashes must match).
2. Run `node opencode/packages/desktop/scripts/guardrails/run.mjs` — all **14/14** checks must pass.
3. Preserve git mode `100755` (`+x`) and LF endings on all shebang `.sh` scripts under `opencode/`.
4. Keep `opencode/packages/core/src/plugin/provider/google-ai-plan.ts` reading `OPENCODE_GOOGLE_OAUTH_CLIENT_ID` / `_SECRET` from env (Push Protection safe).
5. Mirror updated `skills/` into `opencode/motion-studio-kit/skills/`.

## Building & Packaging (Windows + macOS focus)
- Do **not** run a full plain `cargo build --release` on `<10 GB` RAM machines (~10 GB `rustc`, 25–60 min).
- Run `.github/workflows/build-desktop.yml` (`gh workflow run build-desktop.yml --ref main -f profile=release-quick`):
  - **Windows x64:** `MotionStudioDesktop-<ver>-windows-x64.zip` (`Motion Studio Desktop.exe`, `icon.ico`, `Install-MotionStudioDesktop.ps1`, `INSTALL-NOTES.md`, clean `git archive` of `motion-studio/`, `motion-studio-kit/`, licenses) + `.sha256`.
  - **macOS arm64:** ad-hoc signed `Motion Studio Desktop.app` inside `.dmg` + `.zip` + `.sha256`.
  - Push an `ms-v*` tag to publish a GitHub Release with `SHA256SUMS.txt`. Linux builds are paused until Windows & macOS packaging is accepted.
