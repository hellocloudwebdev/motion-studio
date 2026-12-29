# Motion Studio — Release Candidate Verification Checklist (RC-02)

> **RC-02 Verification Date:** 2026-12-29 · **Branch:** `feat/live-craft-studio-phase1` · **Recommended Decision:** **`CONDITIONAL GO` to commit & trigger branch CI/installer build** — **`NO-GO` for public release tag** until branch 3-OS CI, desktop installer clean-install/launch, and human creative/audio acceptance complete.

Status key: `PASS` · `FAIL` · `BLOCKED` · `NOT TESTED`

| Gate | Status | Evidence / Notes |
|---|---|---|
| Baseline & Git hygiene | `PASS` | Pre-existing WIP preserved untouched; zero resets/discards; zero commits/pushes made. |
| Lockfile & `npm ci --dry-run` | `PASS` | Synced `package-lock.json` (`npm ci --dry-run` exits `0`). |
| Full monorepo `npm test` (default `PATH`, browser tests **enabled**) | `PASS` | **`610` total: `572` passed, `0` failed, `38` skipped** (`task-434`, `75.0s`), incl. real Three.js RGBA alpha PNG sequence (`58.7s`). *38 skips are test-level raw-`PATH` FFmpeg guards (not counted as passing).* |
| Full monorepo `npm test` (WinGet FFmpeg `9.1` on `PATH`, browser tests skipped) | `PASS` | Prior RC run (`task-248`): **`607` total: `594` passed, `0` failed, `13` skipped** (before RC-02 added `resolve.test.mjs`). |
| Security invariants & prod audit | `PASS` | `security-invariants.test.mjs` green (`no exec/execSync`, `no shell: true`); `npm audit --omit=dev` → `0 vulnerabilities`. |
| FFmpeg & FFprobe automatic discovery | `PASS` | Shared [resolve.mjs](file:///d:/PROJECTS/motion-studio/packages/ffmpeg/src/resolve.mjs) wired into 8 production modules + `doctor.mjs` + `platform-routes.mjs` (no hardcoded username). `node scripts/doctor.mjs` on default `PATH` reports `missing: []`, `source: "winget-packages"`; `packages/ffmpeg/src/{resolve,index}.test.mjs`: `24/24` passed. |
| Visual Editor responsive layout (`1440×900`, `1280×800`, `1024×768`, `900×700`) | `PASS` | Fixed missing `width:100%;min-width:0;overflow:hidden` wrapper + CSS grid/timeline constraints + `<=1160px` single-col inspector + `<=960px` full-width stacked inspector + `Inspector` toggle button. All 4 viewports: `docOverflow: false`, `rightVisible: true`, `zoomInsideViewport: true`, `0` console/page errors. *(Minor UX note: resizing down leaves canvas zoom until clicking `Fit`.)* |
| Locked-screen UX (`Render Queue`, `MCP Access`) | `PASS` | Disabled while `!state.token` with explanatory tooltips; **`0` unauthorized `401` fetches** while locked; unlocks cleanly after auth. |
| `/mcp` scoped `mst_*` tokens + global reveal disabled | `PASS` | `/mcp` enforces RBAC/project scope/rate limit/audit (`200`/`403`/`429`/`401`, `secretLeaked: false`). `POST /api/mcp/token/reveal` now returns **`403`** by default with migration hint + audit log (opt-in only via `MOTION_STUDIO_ALLOW_LEGACY_MCP_TOKEN_REVEAL=1`); `Settings → Skills & MCP` directs users to `Scoped Tokens`. |
| Creative adapter status accuracy (`lottie`, `rive`, `pixijs`, `remotion`) | `PASS` (honest gating) | `lottie`/`rive` validate offline only; `pixijs`/`remotion` remain honest `missing-dependency` adapters with no placeholder renderers and Remotion license notice intact. |
| Creative acceptance 2D & 3D MP4 renders | `PASS` | 2D HyperFrames (`97,534` B, `640×360`, `h264`, `1.5s`, `verified: true`) + 3D Three.js PBR/GLSL/DoF/cloner (`8,940` B, `320×180`, `h264`, `0.5s`, `verified: true`). |
| 3-OS CI on `feat/live-craft-studio-phase1` | `NOT TESTED` | `main` @ `d4e3f214` is green (`52481544645`); current branch not yet committed/pushed to CI. |
| Desktop installer builds (`build-motion-studio-app.yml`) | `NOT TESTED` | `apps/desktop/dist` absent; manual `workflow_dispatch`, Windows x64 + macOS arm64 (unsigned `identity: null`), no Linux target. |
| Clean install & first launch test | `NOT TESTED` | Requires packaged installer build. |
| Paid AI provider live smokes | `BLOCKED` / `NOT TESTED` | `OPENROUTER_API_KEY` & `ANTHROPIC_API_KEY` present (not invoked to avoid spend); `FISH_AUDIO_API_KEY` & `PEXELS_API_KEY` absent. |
| Human audio / caption / creative acceptance | `NOT TESTED` | Requires producer sign-off on rendered media outputs. |
