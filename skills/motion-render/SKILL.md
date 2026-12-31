---
name: motion-render
description: Zero-dependency native Chromium CDP + FFmpeg rendering engine (motion-render) for HTML/Canvas/SVG Reels, GSAP 2D compositions, multi-scene IR projects, and single-session Three.js RGBA alpha PNG sequences.
---

# motion-render (Native Chromium CDP + FFmpeg Engine — `v1.1.0`)

`motion-render` (`packages/render-manager/src/motion-render.mjs`, `motion-render@1.1.0`) is Motion Studio's built-in video renderer and QA engine. It replaced the removed `hyperframes` npm package (`65` packages dropped) with zero npm dependencies.

## Why `motion-render`
- **Zero extra packages:** uses Node 24's built-in `WebSocket` to talk directly to your installed Chrome, Edge, or Chromium over CDP (`shell: false`, loopback-only HTTP server).
- **Deterministic by default (`v1.1.0`):** injects a seeded mulberry32 `Math.random()` via `Page.addScriptToEvaluateOnNewDocument` before any page script runs (`seedRandom: true`). Opt in to `freezeClock: true` to also virtualize `Date.now()` / `performance.now()` tied to `window.__msSeekTo`.
- **Optional 180° shutter motion blur (`v1.1.0`):** pass `motionBlur: true` (`4` sub-frames) or `motionBlurSamples: 2..8` to `renderCompositionToMp4()` for smooth FFmpeg `tmix` motion blur on fast kinetic/cartoon motion (keep `1` on fast drafts).
- **Lossless-to-encode quality:** streams raw PNG frames over `image2pipe` straight into FFmpeg (`libx264`, `yuv420p`, `bt709`, `+faststart`, exact rational frame rate):
  - `draft`: preset `veryfast`, `crf 22`
  - `standard`: preset `medium`, `crf 18`
  - `high`: preset `slow`, `crf 16`
- **Safer by default:** Chromium sandboxing stays **ON** (only adds `--no-sandbox` when `MOTION_STUDIO_CONTAINER === '1'` or `MOTION_STUDIO_DISABLE_SANDBOX === '1'`).
- **No hard render timeout:** supports unlimited duration with `AbortSignal` cancellation, MCP `notifications/progress` heartbeats, and `render.check_health` monitoring.
- **No unretried Gemini 503 side calls:** `runNativeBrowserQa` and `captureCompositionSnapshots` run deterministic local checks only.

## Visual Debugging, Claims & Video Scopes (`v1.1.0`)
- **`captureDebugViews({ mode: 'onion' | 'slice' | 'before-after', ... })`**:
  - `onion`: overlays sampled moments into one PNG to reveal arcs, spacing, and collisions.
  - `slice`: slit-scan horizontal strip over time so moving edges literally draw their own easing curve.
  - `before-after`: side-by-side frame A, frame B, and amplified pixel-difference panel.
- **`evaluateClaimsInBrowser({ claims: [{ that: 'title.bottom < caption.top - 20', from: 0, to: 3 }], ... })`**: zero-`eval` parser checks numeric invariants on real measured DOM boxes (including active multi-scene `data-composition-src` iframes).
- **`scopes.mjs` (`scopesOf`, `analyzeImageScopes`)**: pure-JS Waveform, RGB Parade, Rec.709 Vectorscope (with `123°` skin-tone line), Histogram, shadow/highlight RGB cast, and clipping percentages.

## Universal Frame Seek Bridge
`motion-render` automatically drives whichever clock the page exposes:
1. `window.__reel.renderFrame(tSec)` — standalone HTML5 `<canvas>` / `<svg>` Reels
2. `window.__msCustomSeek(tSec, frameIdx)` — custom engines / rigs
3. `window.renderAtFrame(frameIdx)` / `window.__threeRenderAtFrame(frameIdx)` — Three.js WebGL scenes
4. `window.__timelines` — root GSAP timelines **plus multi-scene `data-composition-src` iframes** (fixes the old multi-scene `sweep_static` issue)
5. `document.getAnimations()` — CSS / WAAPI animations

## Browser Resolution Order
Checks `MOTION_STUDIO_BROWSER_PATH`, `CHROME_PATH`, `PRODUCER_HEADLESS_SHELL_PATH`, `HYPERFRAMES_BROWSER_PATH` → installed Chrome / Edge / Chromium → local Playwright / Puppeteer / `~/.cache/hyperframes/chrome` cache. Verify anytime with `node scripts/doctor.mjs`.

## Three.js Alpha PNG Sequences
`renderCompositionToAlphaSequence()` keeps **one** Chromium CDP session open for the entire sequence, sets transparent default background override, verifies every PNG's IHDR color type byte `25 === 6` (RGBA), and caps sequences at `600` frames.

## Key Exports (`packages/render-manager/src/motion-render.mjs`)
- `MOTION_RENDER_NAME` (`'motion-render'`), `MOTION_RENDER_VERSION` (`'1.0.0'`)
- `resolveChromiumExecutable()`
- `runNativeBrowserQa()`
- `captureCompositionSnapshots()`
- `renderCompositionToMp4()`
- `renderCompositionToAlphaSequence()`

## Standalone Compatibility Note
Canonical Video IR keeps `engineHint: 'hyperframes'` and the pure HTML compiler package `packages/hyperframes-adapter` (zero `hyperframes` npm dependency) so existing templates and IR snapshots continue working seamlessly.
