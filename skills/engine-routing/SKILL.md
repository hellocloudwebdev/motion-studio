---
name: engine-routing
description: Route Canonical Video IR scene layers across HyperFrames, EffectCraft, Blender, Three.js, FilmCraft, and FFmpeg using verified capabilities.
---

# Engine routing

1. Inspect scene layers, alpha needs, and required capabilities from Canonical Video IR (`route` CLI or `video.route_scenes`).
2. **HyperFrames + GSAP:** kinetic typography, 2D motion graphics, `composite` groups, `area`/`donut`/bar charts, responsive layouts.
3. **EffectCraft:** complex compositing, masks/track mattes, 308 built-in effects, expressions, `.ectemplate` specialist comps.
4. **Blender (5.3.0, `--threads 2`):** product visualization, 3D scenes, EEVEE/Cycles RGBA overlays, bounded particles (`<=5000`) & `content.physics` collisions/baking, resumable frames (`resume: true`).
5. **Three.js:** procedural WebGL, custom GLSL shaders (`<=64 KiB`), seeded particle clouds (`<=100k`), alpha PNG sequences (`<=600` frames).
6. **FilmCraft:** editorial timeline assembly, transitions, captions, loudness/ducking, master export (**craft-only**; zero Adobe/UXP).
7. **FFmpeg / FFprobe (9.0.2, `libass`):** media probes, `renderSolidBase` + `compositeEngineLayers` alpha compositing, color grading/LUTs, styled subtitle burn-in, stems, `PLATFORM_EXPORT_PRESETS`, SHA-256 verification.
8. Verify engine availability via `doctor.mjs` / `preflight`. Never silently substitute an unavailable required engine; record selected engine, reason, dependencies, and output contract.
