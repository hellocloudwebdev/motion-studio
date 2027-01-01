---
name: motion-render
description: "Render deterministic 2D, Canvas, SVG, GSAP, multi-scene, and supported Three.js compositions through Motion Studio’s Chromium CDP and FFmpeg pipeline. Use for motion-render, browser capture, MP4 rendering, alpha PNG sequences, frame seeking, or render QA."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["motion-render", "chromium cdp", "headless browser render", "alpha png sequence", "render mp4", "frame seek", "gsap render", "threejs capture", "onion debug", "slice debug"]
adapterId: "motion.hyperframes"
requiredCapabilities: ["2d-motion", "media-probe"]
dependencies: ["engine-routing"]
defaultEnabled: true
deprecated: false
---
# Motion-render operations

## Renderer role
Motion-render is the built-in Chromium CDP + FFmpeg render path for supported HTML/Canvas/SVG/GSAP scenes and selected Three.js capture workflows. Existing `engineHint: "hyperframes"` can remain valid for compatibility, but do not assume a removed external HyperFrames package is installed. Confirm the installed renderer version and exports before use.

## Determinism checklist
- Localize scripts, fonts, images, video and audio; no remote fetches during render. Hash all source assets.
- Pin a deterministic seed before application scripts execute. Freeze/virtualize clocks when the scene depends on time and verify the active seek bridge.
- Use a single authoritative frame clock. Every layer and caption must seek to an exact integer frame, including non-sequential frame jumps.
- Wait for `document.fonts.ready` and image/video decode before sampling a frame. Record browser build and renderer options.
- Use no `Date.now()`, unseeded random values, network-dependent layout, timer-only animations or animation API that cannot be deterministically sought.

## Supported seek bridge
Check the current implementation's supported hooks (e.g. `window.__reel.renderFrame`, `window.__msCustomSeek`, `window.renderAtFrame`, `window.__threeRenderAtFrame`, GSAP timelines or other registered animation sources). A hook being present is not enough: test frame order 0 → N → middle → 0 and compare pixel hashes or deterministic tolerances.

## Rendering procedure
1. Run doctor/preflight and verify Chromium executable, FFmpeg/FFprobe, renderer package and permissions.
2. Validate IR and route scene/layers. Use a draft render with one worker.
3. Capture contact sheets, scene boundaries and layout assertions. Fix fonts and bounds before increasing output quality.
4. Render to a new staging path. For alpha sequences, verify RGBA channel type, true transparency, exact dimensions and each frame's decode. Current documented sequence cap is 600 frames; confirm live.
5. Encode via FFmpeg with explicit codec, pixel format, color tags, rational FPS and audio policy. Avoid accidental frame duplication or variable frame rate.
6. FFprobe final file; inspect beginning, midpoint, ending, cuts and any risky animation.
7. Atomically publish only verified artifacts, plus render manifest and source hashes.

## Debug tools
Use available `onion` views for trajectories/spacing, `slice` for temporal motion traces, `before-after` for pixel diffs, browser claims for measured layout constraints, and scopes for color analysis. These tools support review; they do not replace full-playback inspection or human judgment.

## Cache rules
Cache keys must include canonical IR hash, compile fingerprint, renderer/browser version and all local asset hashes. Any change invalidates the relevant cache. Never reuse a cache based solely on file existence or a stale receipt.

## Operations and watchdog
Respect default local render concurrency of one. Monitor asynchronous jobs through live health APIs; distinguish slow from stalled. Use explicit cancellation for actual failures/user request. Never blindly retry a timed-out render without checking output/job state.

## Acceptance
Check frame count, dimensions, rational FPS, exact duration, codec/pixel format/color tags, audio stream and sync, alpha, decoded frames, checksums, reproducibility and visual inspection.

## Handoff
Return source IR hash, renderer/browser/FFmpeg versions, clock/seed settings, frame range/count, output contract, cache evidence, output hash, FFprobe, contact sheet, claims and unresolved issues.
