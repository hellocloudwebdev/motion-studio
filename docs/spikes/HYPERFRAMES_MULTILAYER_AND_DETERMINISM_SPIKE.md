# Spike 2.4 — HyperFrames 0.8.86 Multi-Layer Stage & F1150 GPU Variance

- **Date:** 2026-12-30
- **Baseline:** `hellocloudwebdev/motion-studio` (`35bd8b6f`, `hyperframes@0.8.86`, `three@0.181.2`, `gsap@3.14.2`)
- **Mode:** Read-only code inspection (zero new packages installed; neither `puppeteer-core` nor `sharp` added)
- **Decision:** **NO-GO / DEFER Task 3.2** (do not add `packages/browser-motion-adapter` without explicit human Go approval)

---

## 1. Can `hyperframes@0.8.86` Natively Host a 6-Layer Stage?

**Partial at the Chromium runtime layer; intentionally constrained in Motion Studio's IR compiler.**

- **Runtime capability (`node_modules/hyperframes/dist/cli.js`):**
  - Chromium is launched with `--enable-webgl` (`cli.js:68095`) and `--ignore-gpu-blocklist` (`cli.js:68096`).
  - `layout-audit.browser.js:1334` confirms WebGL `<canvas>` elements are readable when created with `preserveDrawingBuffer: true` (otherwise blank during audit/readback).
  - HyperFrames Studio's WebGL VFX blocks note a dependency on experimental `chrome://flags/#html-in-canvas` (`dist/studio/index.js:83696, 83800`) for HTML-in-Canvas effects.
  - Non-screenshot frame capture adds `--deterministic-mode`, `--enable-begin-frame-control`, `--disable-new-content-rendering-timeout`, `--run-all-compositor-stages-before-draw`, `--disable-threaded-animation`, `--disable-threaded-scrolling`, `--disable-checker-imaging`, `--disable-image-animation-resync`, and `--enable-surface-synchronization` (`cli.js:68141-68151`).
- **Adapter capability boundary (`docs/HYPERFRAMES-CAPABILITIES.md`):**
  - `hyperframes-adapter` natively compiles `text`, `shape`, `image`, `video`, `audio`, `chart`, and `composite` layers with GSAP timelines, CSS `clip-path`/`filter` allowlists, and 2D camera transforms.
  - `3d`, `camera`, `light`, `effect`, `particle`, and `other` explicitly emit `UNSUPPORTED_LAYER_KIND` / `NON_HYPERFRAMES_LAYER` and route to `threejs`, `blender`, or `effectcraft`.
- **Current multi-engine workaround already shipped:**
  - `packages/render-manager/src/mixed-render.mjs` composites RGBA PNG sequences from `threejs-adapter` and `blender-adapter` over `hyperframes` base segments using FFmpeg `overlay`.
  - This covers most 2D+3D compositions cleanly without a second Chromium runtime. The only scenario it cannot do natively is *single-page* cross-layer CSS blending/refraction between DOM foreground/background layers and a live WebGL canvas in the same compositor pass.

---

## 2. Root Cause of F1150 1-Level GPU Pixel Variance & Sandbox Findings

### GPU Rasterization Path (`node_modules/hyperframes/dist/cli.js:68180-68203`)
| `browserGpuMode` | Platform | Chromium Flags |
|---|---|---|
| `software` (`--no-browser-gpu`, `lowMemoryMode`, `disableGpu`) | All | `--use-gl=angle`, `--use-angle=swiftshader`, `--enable-unsafe-swiftshader`, plus `--disable-gpu-compositing` (`cli.js:68138`) |
| `hardware` | `win32` | `--use-gl=angle`, `--use-angle=d3d11`, `--enable-gpu-rasterization` |
| `hardware` | `darwin` | `--use-gl=angle`, `--use-angle=metal`, `--enable-gpu-rasterization` |
| `hardware` | `linux` | `--use-gl=angle`, `--use-angle=gl-egl`, `--enable-gpu-rasterization`, `--ignore-gpu-blocklist`, `--disable-software-rasterizer` |
| `auto` (initial args before probe) | All | Starts from SwiftShader flags (`cli.js:68184-68186`), then switches after `probeAutoBrowserGpuMode()` (`cli.js:67909-67936`) |

- **Root cause of F1150 1-LSB variance:** Hardware GPU rasterization (D3D11/Metal/gl-egl) uses driver-dependent floating-point rounding, texture filtering, and tile blending, producing 1-level RGB differences even with `--deterministic-mode` and `--force-color-profile=srgb`.
- **Mitigation already built into `hyperframes@0.8.86`:** Passing `--no-browser-gpu` forces software SwiftShader + `--disable-gpu-compositing`, which `cli.js:67953` explicitly calls out as the deterministic path (`"Pass --no-browser-gpu to select deterministic SwiftShader"`).
- **Regression/detection coverage now shipped:** Phase 2 Task 2.2 adds FFmpeg-based `computeSsimPsnr` (`packages/render-manager/src/media-analysis.mjs`) and two-session `runDeterminismProbe` (`packages/render-manager/src/determinism-probe.mjs`) with configurable `requireExactBytes` vs. `minSsim`/`minPsnrDb` tolerance.

### Sandbox Finding (ADR-011 Security Constraint)
- **`--no-sandbox` and `--disable-setuid-sandbox` are hardcoded** inside `hyperframes@0.8.86` at `cli.js:67889` (GPU probe) and `cli.js:68091-68092` (main browser launch), alongside `--no-zygote` (`cli.js:68121`).
- Motion Studio cannot force sandboxed Chromium through `hyperframes@0.8.86` CLI flags alone; any strict sandbox requirement must either wait for an upstream `hyperframes` option or run renders inside an OS/container isolation boundary.

---

## 3. VRAM & Concurrency Headroom Notes
- `buildChromeArgs` caps GPU memory with `--force-gpu-mem-available-mb=${getGpuMemBudgetMb()}` (`cli.js:68123`) and `--disk-cache-size=268435456` (`cli.js:68124`).
- Motion Studio's `RenderJobQueue` enforces `maxConcurrency = 1` by default and `assessHostResources` clamps workers to `1` when free RAM `< 2 GiB` or CPU count `<= 2`.
- Running multiple concurrent Chromium GPU contexts increases VRAM contention and D3D11 fallback risk; keep local render concurrency at `1`.

---

## 4. Recommendation for Task 3.2 (`packages/browser-motion-adapter`)

- **Recommendation: NO-GO / Defer Task 3.2.**
- **Why:**
  1. `mixed-render.mjs` + `threejs-adapter` + `hyperframes-adapter` already deliver verified multi-engine 2D/3D alpha compositing via FFmpeg without adding `puppeteer-core` or a duplicate browser runtime.
  2. Avoiding a new adapter keeps the dependency surface at 6 pinned root packages and preserves `ADR-011` (no new code introducing `--no-sandbox` defaults).
  3. Phase 2's `computeSsimPsnr` and `runDeterminismProbe` give CI and QA full visibility into F1150 1-LSB variance using existing FFmpeg.
- **Revisit trigger (explicit human "GO on Task 3.2" required):** Only approve a narrow opt-in Tier A `packages/browser-motion-adapter` if a concrete production requires *same-page* DOM-fg/DOM-bg CSS compositing directly around a live WebGL/Three.js canvas (e.g., CSS `backdrop-filter` or `mix-blend-mode` over live 3D pixels), with sandbox **enabled by default** and `--no-sandbox` restricted strictly to an explicit, warned container-only env flag.
