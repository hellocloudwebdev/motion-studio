---
name: typography-system
description: Select fonts, compute responsive type scales, verify system font/script coverage, and enforce fitToBox and safe areas.
---

# Typography system

1. Resolve brand tone, target scripts, font license, and installed fonts (`discoverSystemFonts`, `detectTextScripts`, `checkFontAvailability`).
2. Compute a responsive baseline with `calculate-type-scale` / `type-scale --width <W> --height <H>`, then apply justified scene-level overrides.
3. Review `FONT_UNAVAILABLE` and `GLYPH_COVERAGE_REVIEW` warnings (non-ASCII/RTL/CJK/Devanagari scripts); record every fallback substitution.
4. Enforce `4.5:1` contrast, line length, line height, safe areas, and `typography.fitToBox` (`minSizePx` floor) against clipping/overflow.
5. Prefer copy editing or layout reflow (`layout-reflow.mjs` for `--reflow` multi-ratio variants) over shrinking type below legible sizes.
6. Declare explicit motion presets (`durationFrames`, easing, stagger, entrance/exit). Verify styled subtitle `force_style` burn-in via FFmpeg `libass`.
