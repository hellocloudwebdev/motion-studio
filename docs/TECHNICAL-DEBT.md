# Motion Studio — Technical Debt & Documentation Drift (Phase 0 Audit)

> **Audit date:** 2026-12-29

Tracked findings from inspecting all 29 committed packages, 3 apps, configs, skills, MCP servers, and docs.

## 1. Documentation Drift (High Signal)

| ID | File | Drift Found | Resolution |
|---|---|---|---|
| TD-DOC-01 | `AGENTS.md` | Previously listed `24` packages and `41` tools on `motion-studio` (actual `29` packages; `56 video.*`, `8 render.*`, `25 effectcraft.*`, `28 filmcraft.*`, total `117`). | **Synced in Phases 0, 2 & 2026-12-31:** counts updated, `pixijs`/`remotion` marked as capability-gated stubs and `lottie`/`rive` as offline validators/mappers; enforced by `scripts/check-tool-count-docs.test.mjs`. |
| TD-DOC-02 | `BUILD-REPORT.md` | Previously listed `23`/`24` workspace packages and `41` MCP tools; referenced EffectCraft `0.24.1` and Blender `5.3.0`. | **Synced in Phases 0, 2 & 2026-12-31:** counts updated to `29` packages and `117` studio MCP tools (`56 video.*` + `8 render.*` + `25 effectcraft.*` + `28 filmcraft.*`); creative-adapter stub/validator statuses noted and enforced by `scripts/check-tool-count-docs.test.mjs`. |
| TD-DOC-03 | `docs/MASTER-REMAINING-IMPLEMENTATION-ROADMAP.md` | Opening banner still carries the superseded `2026-11-14 dual-stack` Adobe After Effects / Premiere Pro note. | Add superseded banner pointing to the `2026-12-21` craft-only pivot and `PRODUCT-ROADMAP-V2.md`. |
| TD-DOC-04 | `docs/CRAFT-MCP-AND-UXP.md` | States `24` tools for `motion-studio-effectcraft` (actual `25`), describes removed `uxp/` panels in active tense, and omits Ed25519 approval upgrades. | Update banner/counts/approval description. |
| TD-DOC-05 | `docs/COMPATIBILITY-MATRIX.md` | Records EffectCraft `0.24.1`, FilmCraft `0.20.1`, FFmpeg `9.0.2`, Blender `5.3.0`; current host has `0.27.0`, `0.21.1`, `9.1` (WinGet, off-PATH), `5.3.1`. | Append 2026-12-29 host probe row. |
| TD-DOC-06 | `docs/IMPLEMENTATION-STATUS-1.0.md` | Banner cites `23 + 27 tools` (actual `25 + 28`). | Correct counts. |
| TD-DOC-07 | `skills/opencode-desktop/SKILL.md` | Still describes removed Rust/Rune OpenCode Desktop fork (`opencode/packages/desktop/`). | **Resolved (2026-12-31):** deleted `skills/opencode-desktop/` and removed its stale entry from `skills-registry.mjs` and `skills/README.md`. |
| TD-DOC-08 | `ROADMAP.md` | Historical plan still describes Adobe/UXP (has historical banner; keep as historical archive). | Keep banner; cross-link `PRODUCT-ROADMAP-V2.md`. |

## 2. Environment & Toolchain Debt

| ID | Area | Issue | Impact / Mitigation |
|---|---|---|---|
| TD-ENV-01 | Windows FFmpeg PATH | `ffmpeg.exe` / `ffprobe.exe` are installed via WinGet (`Gyan.FFmpeg` 9.1) but not present in the default shell `PATH`. `scripts/doctor.mjs` reports `missing: ["FFmpeg", "FFprobe"]`. | Add fallback WinGet detection or document PATH setup in doctor/installer (do not silently hide missing PATH in production checks). |
| TD-ENV-02 | FilmCraft `0.21.1` CLI flags | `filmcraft-cli 0.21.1` lacks `--when-closed`, `--headless`, `--automation-read-root`/`--automation-write-root`, and dedicated undo/history MCP tools (documented in `benchmarks/orbit/engines.lock.json`). | External upstream dependency; keep bridge-mode fallback and `command_run edit.undo`. |
| TD-ENV-03 | `narration-generate-cli.test.mjs` & `narration.mjs` | **Fixed in Phase 0:** test leaked the user's real `~/.motion-studio-secrets/vault.enc` (`FISH_AUDIO_API_KEY`) because `envWithoutFishCredentials()` didn't isolate `HOME`/`USERPROFILE`/`HOMEDRIVE`/`HOMEPATH`; also `narration.mjs:45` lacked a `frameRate` validation guard and threw raw `TypeError`. | Fixed hermetically; all 5/5 CLI tests now pass. |
| TD-ENV-04 | `speech-adapter/src/index.test.mjs:22` | Calls `ffprobe` without skipping when FFmpeg isn't on PATH (unlike `fish-audio.test.mjs`). | Documented; passes when WinGet FFmpeg bin is on PATH. |
| TD-ENV-05 | Upstream `hyperframes@0.8.86` Chromium sandbox flags | **Resolved (2026-12-31):** `hyperframes` npm package removed (`65` packages dropped). Replaced by zero-dependency `packages/render-manager/src/motion-render.mjs` (`motion-render@1.0.0`), which keeps Chromium sandboxing enabled by default and only passes `--no-sandbox` when `MOTION_STUDIO_CONTAINER === '1'` or `MOTION_STUDIO_DISABLE_SANDBOX === '1'`. | Keep container boundary when running untrusted scenes in CI/containers. |
| TD-ENV-06 | Upstream `hyperframes@0.8.86` `descriptions.md` Gemini `503` without retry | **Resolved (2026-12-31):** `hyperframes` npm package removed; native Chromium CDP QA (`runNativeBrowserQa`) and snapshot capture (`captureCompositionSnapshots`) perform local deterministic checks with no unretried Gemini `503` side calls. | None required. |
| TD-ENV-07 | Optional Fish Audio narration key | When `fishAudioApiKey` is unset, `narration-generate` falls back cleanly to local `windows-sapi` speech synthesis. | Intentional default (`kokoro-82m-filmcraft` and extra voice models stay opt-in, not installed by default). |

## 3. Architectural & Code Debt

| ID | Area | Issue | Target Phase |
|---|---|---|---|
| TD-ARCH-01 | Monolithic Studio UI | `apps/local-runtime/public/app.js` is `3,640` lines in one file, making Phase 5–6 Settings + Visual Editor work harder to maintain safely. | Modularize incrementally into ES modules under `apps/local-runtime/public/` (zero build step preserved). |
| TD-ARCH-02 | Monolithic Runtime Server | `apps/local-runtime/src/server.mjs` is `1,657` lines handling auth, projects, providers, skills, MCP, craft sessions, op-log, and agent turns in one file. | Split route handlers only as touched in Phases 3–9 (avoid drive-by refactors). |
| TD-ARCH-03 | Hardwired Adapter Discovery | `route-scenes.mjs`, `engines.json`, `host-readiness.mjs`, and `tool-registry.mjs` duplicate engine capability maps instead of reading a single manifest-driven Adapter Registry. | Phase 3 (`adapter-sdk` / `adapter-registry`). |
| TD-ARCH-04 | Skills Lack Runtime Scoping & Selection | `skills-manager.mjs` handles `SKILL.md` CRUD only; `system-prompt.mjs` only lists skill names rather than loading active task-matched skills across global/project/thread scopes. | Phase 4 (Skills Management System). |
| TD-ARCH-05 | Zero Direct Package Unit Tests | `asset-registry`, `media-derivatives`, `editorial-assembly`, `editorial-interchange`, and `production-planning` have `0` `*.test.mjs` inside `src/` (only CLI-level integration coverage). | Add direct unit/contract tests progressively when touched (Phases 2 & 14). |
| TD-ARCH-06 | Single-Source Engine Version Comments | Comments across `effectcraft-adapter`, `system-prompt.mjs` (`308 effects`, `Blender 5.3`), and `mcp-hub.mjs` hardcode counts/versions. | Replace hardcoded claims with live probe outputs where practical. |
| TD-ARCH-07 | Uncommitted WIP Mixed State | `feat/live-craft-studio-phase1` has 17 modified files + 5 untracked items (`craft-session`, `op-log`, Ed25519 `approval.mjs`, `policy.mjs`, `benchmarks/`). | Keep intact; ensure Phase 0/1 commits only stage explicit phase files without accidentally mixing unrelated WIP. |
| TD-ARCH-08 | `package.json` `main` Missing | Most workspace packages omit `"main"` / `"exports"` (only `repair-executor` sets `"main"`), forcing cross-package relative imports like `../../core/src/index.mjs`. | Standardize `"exports"` carefully in Phase 1/3 without breaking existing relative imports. |
| TD-BUG-01 | `video.capture_learning` argument shape (`servers/mcp-server/src/register-tools.mjs:352`) | **Fixed on `fix/td-bug-01-capture-learning`:** previously called `captureProductionLearning(project)` instead of `captureProductionLearning({ project })` (expected by `packages/learning/src/capture.mjs:12`). | Fixed with regression test `servers/mcp-server/test/capture-learning-tool.test.mjs`. |
