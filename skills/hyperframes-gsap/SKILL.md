---
name: hyperframes-gsap
description: Create deterministic 2D motion graphics, kinetic typography, composite components, and charts with GSAP compiled to HTML and rendered by motion-render.
---

# 2D GSAP Authoring (`hyperframes-gsap` → rendered by `motion-render`)

- Use for programmable 2D scenes, typography, `composite` nested group layers (`staggerFrames` + parent-offset safe areas), `radial` gradients, sanitized `clipPath` masks, CSS `filter` effects, and `area`/`donut`/bar charts with dense-label thinning.
- Reuse parameterized components via `build_design_component` (`title-card`, `lower-third`, `cta-banner`, `stat-callout`, `quote-card`).
- Convert IR integer frame timing to deterministic GSAP timeline values (`motion.keyframes`, `motion.exit`, 2D `scene.camera`).
- Use `typography.fitToBox` (`minSizePx` floor), explicit font fallback stacks, safe areas, and `checkFonts` before final renders.
- Enable `useCache: true` for atomic verified MP4 scene caching (`projectIrSha256` + `compileFingerprint`). Local assets must pass SHA-256 verification.
- Render draft previews first (`--workers 1`), inspect frame boundaries and transitions, and keep your Chrome/Edge/Chromium executable verified via `doctor.mjs` (**`motion-render@1.0.0`** replaced the removed `hyperframes` npm CLI; `engineHint: 'hyperframes'` stays valid in IR).
