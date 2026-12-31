---
name: reels-skill
description: Build repeatable 9:16 vertical Instagram Reels, YouTube Shorts, and TikToks with dynamic 3-5 word yellow-keyword captions inside safe zones using Remotion (with license check) or standalone HTML5 Canvas + Playwright + FFmpeg.
---

# Reels Skill (`reels-skill`) — Repeatable Vertical Caption Reels

Use this skill whenever the user wants a **9:16 vertical Reel / Short / TikTok** (`1080×1920`, `30fps`), especially repeatable series with **dynamic captions**, punchy pacing, sound effects, and voiceover.

## Choose the Right Renderer
| Goal | Best Choice | Runs Inside Motion Studio? |
|---|---|---|
| One-off original cartoon storytime Reel | **Standalone HTML5 `<canvas>`/`<svg>` + Web Audio + `edge-tts` + `motion-render` (zero Python/Playwright) or Playwright + FFmpeg** | Works **separately** (zero Motion Studio IR required) via `renderCompositionToMp4()` in `packages/render-manager/src/motion-render.mjs`, OR wrapped for audio muxing & FFprobe receipts |
| Repeatable Reel series with React components & dynamic captions | **Remotion** (`buildRemotionReelScaffold()` in `packages/creative-adapters/src/remotion.mjs`) | Generates a clean Remotion project scaffold; rendering requires opt-in `remotion` install |
| Hand-rigged cartoon characters with reusable bones/lip-sync | **Blender Grease Pencil** (toggle **Blender ON** in chat) or **Rive** | Blender runs locally (`--threads 2`); Rive has offline validator in `creative-adapters` |
| Polished team/business/brand videos & final edit | **Motion Studio + EffectCraft + FilmCraft** (user toggles ON/OFF per chat or in External MCP Settings) | Yes — full IR, Ed25519 approvals, FCPXML 1.10 handoff |

## Non-Negotiable Vertical Reel Rules
1. **Canvas & Timing:** Always `1080×1920` (9:16), integer `30fps` (`900` frames for `30.000s`). Drive every animation from a **single clock** (`useCurrentFrame()` in Remotion or `t` in HTML5 Canvas) so scenes and captions never drift.
2. **Instagram / TikTok Safe Zones:**
   - Keep **all text and key UI** below **`y = 250px`** (top bar) and above **`y = 1520px`** (`1920 - 400`, bottom buttons/caption overlay).
   - Recommended caption pill center: `y ≈ 1340–1370px`.
   - Test with a translucent safe-zone overlay before final export.
3. **Dynamic Captions (3–5 words per chunk):**
   - Display every spoken line, **3 to 5 words at a time**, highlighting the **keyword in yellow (`#FFE600`)**.
   - High-contrast dark pill or thick dark outline (`#1B1528`), rounded bold sans font (`50–64px` at `1080w`).
   - Align chunks to real word-boundary timestamps (`@remotion/captions` JSON format or `edge-tts` `WordBoundary` events).
4. **Motion Energy (Never Static):**
   - Constant subtle life (breathing, blinking, floating shapes, background gradient/sunburst motion).
   - Squash & stretch, anticipation before big beats, snappy spring/back easing, punch-in zooms, screen shake on jokes, hard cuts or quick wipes.
   - Sync mouth open/close amplitude to the real voiceover RMS envelope when characters speak.
5. **Audio & SFX Checklist:**
   - Target finished soundtrack: **AAC 48 kHz stereo**, exact video duration (e.g., `30.000s`).
   - Motion Studio provides **13 deterministic SFX presets** (`video.generate_sfx`): `whoosh`, `shimmer`, `pop`, `riser`, `impact`, `thud`, `ding`, `boing`, `record_scratch`, `clock_tick`, `keyboard`, `party_horn`, `camera_click`.
   - Fit voiceover cleanly inside each scene window (`fitToScene: true`) so lines never bleed over cuts.
   - Always verify the final MP4 with `ffprobe` (`hasAudio: true`, exact duration, `1080×1920`, `30/1`).

## Remotion Opt-In Setup & License Notice
> **License:** Remotion uses the **Remotion License** (free for individuals and qualifying small teams ≤ 3 people; paid company license required otherwise). Review https://www.remotion.dev/license before commercial use.

Remotion is **never bundled by default**. To render a generated scaffold:
```bash
npm install remotion @remotion/cli @remotion/captions @remotion/media-utils react react-dom
npx remotion render src/index.ts Reel out/reel.mp4 --codec=h264 --crf=18
```

## Using `buildRemotionReelScaffold`
Import `buildRemotionReelScaffold` from `packages/creative-adapters/src/remotion.mjs` to emit:
- `package.json` (with exact render script & license note)
- `src/index.ts` & `src/Root.tsx` (`1080×1920`, `30fps`, exact `durationInFrames`)
- `src/ReelComposition.tsx` (scene switcher + spring-popping 3–5 word yellow-keyword caption bar strictly inside `y ∈ [250, 1520]` + optional `<Audio>` track)
- `src/captions.json` (validated 3–5 word chunks with `startFrame`, `endFrame`, `words`, `keywordIndex`)

## Pre-Delivery QA Gate
- Verify **0** external image URLs unless approved & licensed.
- Visually inspect a contact sheet across every scene cut plus one `?guides=1` safe-zone frame.
- Read `motion-craft` (`bans.md` rules) before finalizing: verify no linear entrances, no dead air, legible dwell (`>= 0.3s/word`), and cohesive palette contrast (`>= 4.5:1` via `listWadaPalettes()` when no brand kit is supplied).
- Use `motion-render@1.1.0` `captureDebugViews({ mode: 'onion' })` to check bounce arcs/spacing and `motionBlur: true` only on fast final renders.
- Confirm `ffprobe` shows exact width/height/fps/duration and an active `aac` stereo audio track.
