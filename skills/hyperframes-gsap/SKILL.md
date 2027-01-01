---
name: hyperframes-gsap
description: "Author deterministic 2D motion graphics, GSAP timelines, responsive layouts, kinetic typography, reusable compositions, charts, and UI-like scenes rendered through Motion Studio motion-render. Use for GSAP, 2D motion, titles, lower thirds, charts, or HTML Canvas/SVG animation."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["gsap", "kinetic typography", "motion graphics", "lower third", "title card", "stat callout", "chart animation", "stagger", "timeline animation", "canvas animation", "svg animation"]
adapterId: "motion.hyperframes"
requiredCapabilities: ["2d-motion", "kinetic-typography", "charts", "shapes", "web-layout"]
dependencies: ["motion-render", "motion-craft", "typography-system"]
defaultEnabled: true
deprecated: false
---
# Deterministic 2D authoring with GSAP

## Source-of-truth rules
Build scenes from Canonical Video IR and integer frame timing. `motion-render` is the renderer; “HyperFrames” is legacy naming retained in existing IR/adapter identifiers. Do not install or depend on a removed HyperFrames runtime package.

## Design workflow
1. Extract audience, message hierarchy, brand tokens, aspect ratios, output duration, FPS, caption requirements and CTA.
2. Create a scene-level composition plan: one hero message, support information, focal point, negative space, entry/exit, transitions, sound cue and reading dwell.
3. Use parameterized components (`title-card`, `lower-third`, `cta-banner`, `stat-callout`, `quote-card`) when their live schema matches. Avoid copying components with stale assumptions.
4. Animate through GSAP timelines driven by an explicit frame clock. Convert frame indices using the project's rational FPS. Provide a deterministic seek function and test arbitrary frame order.
5. Keep DOM/CSS layout responsive, but avoid CSS transitions/timers for render-critical animation unless the renderer's seek bridge has been explicitly verified for that animation API.
6. Wait for fonts to load before measuring or drawing. Use measured text bounds, font fallback stacks and `typography.fitToBox`; reflow copy before shrinking text below legibility floors.
7. Use local assets only in render paths. Record hashes and compile fingerprints. Use deterministic PRNG seeds and frozen time when any time-dependent behavior exists.

## Composition and motion craft
- Design at the actual delivery ratio; build additional ratios as intentional re-layouts, not naive scaling.
- Establish type hierarchy, contrast, rhythm and safe areas before animation.
- Choose easing based on physical/material character and narrative emphasis; do not apply one curve to every element.
- Overlap entrances when hierarchy permits, preserve deliberate holds, and time text to reading speed.
- Charts must preserve data meaning, units, baselines, labels and accessible color differentiation. Never animate misleading scales.

## Rendering
Render draft at low quality/single worker. Inspect first/last frames, all cuts, high-motion peaks and text-size minima. Use contact sheets and motion-render debug views (`onion`, `slice`, `before-after`) as available in the installed version. Use `useCache` only when the IR hash and compile fingerprint match. Do not treat cache presence as validity.

## Acceptance
Verify expected frames/dimensions/FPS/duration, no overlap/clipping, local asset/font availability, no missing glyphs, correct alpha where needed and successful FFprobe. Keep source project, intermediate frames and output in separate predictable paths.

## Handoff
Return IR scene IDs, component IDs, font files/license evidence, asset hashes, timeline clock/seek API, color and typography checks, renderer version, cache evidence, render hashes, FFprobe and unresolved visual defects.
