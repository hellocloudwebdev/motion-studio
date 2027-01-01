---
name: typography-system
description: "Select typefaces, verify language and glyph coverage, build responsive type scales, fit text, enforce contrast and safe areas, and animate captions or kinetic typography. Use for typography, fonts, subtitles, captions, Devanagari, glyphs, or text overflow."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["typography", "font pairing", "font availability", "glyph coverage", "devanagari", "hindi font", "subtitle", "captions", "type scale", "text overflow", "fit to box", "kinetic type"]
adapterId: "motion.hyperframes"
requiredCapabilities: ["kinetic-typography", "advanced-typography", "captions", "web-layout"]
dependencies: ["motion-craft"]
defaultEnabled: true
deprecated: false
---
# Typography and script-aware layout

## Establish type system
Record brand tone, audience, platform, writing system(s), font license, delivery ratios, reading distance and accessibility. Verify installed font files and exact family/style names. Never assume an OS font is present on the render host.

## Script and glyph validation
Detect every script in the copy, including Devanagari, Latin, Arabic/RTL, CJK and mixed-script product names. Verify glyph coverage, shaping, combining marks, ligatures, punctuation, numerals and line breaking in the actual browser/render environment. Log fallback choices. A visible tofu box or incorrect matra position is a hard failure.

## Type scale and fit
Start from a width/height-based scale and adjust for hierarchy and viewing distance. Set explicit font family, weight, line-height, tracking, line length, alignment and safe area. Measure actual rendered bounds after fonts load. Use fit-to-box only as a guard; prefer copy editing, wrapping, layout changes or splitting a scene instead of shrinking below legibility.

## Readability and contrast
Check WCAG contrast using actual foreground/background colors and opacity. 4.5:1 is the baseline for normal text; 3:1 may apply to large text under WCAG definitions. Also check effective contrast over video backgrounds frame-by-frame. Do not treat a static contrast calculation as sufficient for animated footage.

## Captions and subtitles
Use accurate source transcripts, speaker/language labels, punctuation and timestamps. Align words/phrases against actual audio boundaries; verify with playback. Avoid overlapping speaker labels, UI, faces or important product details. Support target scripts and mixed-language punctuation. Confirm closed-caption/subtitle file export and burned-in layout separately.

## Kinetic typography
Animate by phrase intent and reading rhythm, not arbitrary per-letter movement. Set entrances/exits, dwell, line reveals and emphasis. Keep text stable enough to read. Use integer frames and the shared seek clock. Respect reduced motion and flash safety.

## QA
Inspect all line wraps, minimum-size cases, dense screens, transition frames, glyph edge cases, line-height, truncation, safe areas and color contrast at final size and phone scale. Test with real copy, not lorem ipsum.

## Handoff
Return font files/family/license, script coverage report, fallback map, type scale, measured bounds, contrast evidence, caption source/timestamps, safe-area checks and unresolved layout risks.
