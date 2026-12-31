---
name: motion-craft
description: Anti-AI-slop motion design craft rules, Tier 0/1 bans, motion physics & weight, Sanzo Wada 348 color palettes, kinetic typography dwell floors, composition hierarchy, and sound character guidelines.
---

# Motion Craft (Quality Rules & Taste)

Distilled from MIT-licensed craft guides (`Phantom-Con-Artist/jatraa`, see `NOTICES.md`). Read this skill before designing scenes, picking colors, choosing easings, or reviewing motion quality.

## Tier 0 — Hard Correctness Bans (Never Violate)
1. **No CSS `@keyframes` / `transition-` / timer-driven animation** in rendered compositions — seekable timelines only (`__reel.renderFrame`, `window.__timelines`, `renderAtFrame`).
2. **No unseeded `Math.random()` or `Date.now()`** in render paths (`motion-render@1.1.0` injects a deterministic PRNG seed automatically before document scripts).
3. **No remote network assets** at render time — keep media, fonts, and libraries local/embedded.
4. **Font-load gate:** wait for `document.fonts.ready` before drawing text on Canvas or measuring bounding boxes.
5. **No clipped or overlapping text on any frame** — assert key layout rules with `evaluateClaimsInBrowser()` (e.g., `"title.bottom < caption.top - 20"`).
6. **Never overwrite the last good output in place** — write to a new path, probe with `ffprobe`, verify, then deliver.
7. **WCAG 2.3.1 flashing guard** and **loudness measured** (never deliver clipped audio or unprobed MP4s).
8. **Brand fidelity:** never redraw/imitate a real logo or guess brand colors when a brand kit exists.

## Tier 1 — Anti-"AI-Slop" Defaults to Avoid
- **Linear easing** on position, scale, or entrances (reads robotic). Default to **smooth long-tail settle** (critically damped / decelerating ease-out).
- **Unreviewed bouncy springs** on corporate/UI moves (reads cheap; reserve bounce for playful cartoon beats).
- **Same curve on every element** or **uniform per-letter stagger** as the default type move (give motion a linguistic/physical reason).
- **Everything arriving at once** or **strict sequential waiting** (overlap moves cleanly).
- **Dead air** (nothing moving, blinking, breathing, or drifting without an intentional hold).
- **Cliché openers:** dark slate + neon glow blobs + glowing headline, black-and-gold "luxury", purple-to-blue gradients, or animated-PowerPoint pill/ring/card grids.
- **Slow push-in on every shot** and **cutting on every beat**.
- **Whoosh on every transition** or identical repeated SFX — vary pitch/timing slightly and use silence before the biggest hit.
- **Text held too short to read:** floor of ~`0.3s/word`, `2.5–4s` for a 6–8 word statement, ≤ `20 chars/sec` for plain subtitles.

## Motion Physics & Weight
Pick one line per hero element: **material, weight, how it comes to rest**.
- Heavy metal hinge: slow start, tiny overshoot, quiet click.
- Light plastic/UI card: crisp snap, smooth settle (zero bounce).
- Paper/fabric/scarf: lags behind and drifts to rest.
- Anticipation: `3–6` frames of counter-move before big leaps.
- Fast motion strobing: enable **`motionBlur: true`** (180° shutter, 4 sub-frames) in `motion-render` on `high` renders.

## Color — Sanzo Wada 348 Offline Palettes
Never invent generic palettes when there is no brand kit. Pick a structure first (colored ground, white + full-color blocks, dark ground lit by product, two-ink print) and query our offline catalog (`references/wada-palettes.json`, 159 colors / 348 combinations):
```js
import { listWadaPalettes, getWadaPalette } from './packages/core/src/palettes.mjs';
const palettes = listWadaPalettes({ size: 3, query: 'blue', minContrast: 4.5, limit: 10 });
```
Always check `bestContrastPair.ratio >= 4.5` for body/captions (`>= 3.0` for large display text).

## Composition & Sound Rules
- **One hero per frame.** Use negative space intentionally; judge hierarchy on a phone-sized thumbnail.
- **Safe areas first:** for 9:16 Reels/Shorts/TikToks keep text inside `y ∈ [250, 1520]` (`1080×1920`).
- **Sound has 3 jobs:** *riser* (predicts payoff), *whoosh* (moves attention), *impact* (lands the hit). Use **3–5 accent SFX** in short pieces; low reads expensive, overly bright reads toy-like.

## Debug Before Calling Done
1. Run `captureDebugViews(..., { mode: 'onion' })` for arcs/spacing and `{ mode: 'slice' }` for easing curves.
2. Run `evaluateClaimsInBrowser()` for text/safe-area/alignment invariants.
3. Run `analyzeImageScopes()` when checking color cast, skin tones (`Rec.709` line ~`123°`), or black/white clipping.
4. Inspect `before-after` diff PNGs after edits so you see exactly what changed.
