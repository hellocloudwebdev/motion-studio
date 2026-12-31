---
name: engine-routing
description: Route Canonical Video IR scene layers across motion-render, EffectCraft, Blender, Three.js, FilmCraft, and FFmpeg using verified capabilities.
---

# Engine routing

1. Inspect scene layers, alpha needs, and required capabilities from Canonical Video IR (`route` CLI or `video.route_scenes`).
2. **`motion-render` (`motion-render@1.0.0`) + GSAP:** kinetic typography, 2D motion graphics, HTML5 Canvas/SVG Reels, `composite` groups, `area`/`donut`/bar charts, responsive layouts (zero-dependency Chromium CDP + FFmpeg; replaced the removed `hyperframes` npm package).
3. **EffectCraft:** complex compositing, masks/track mattes, 308 built-in effects, expressions, `.ectemplate` specialist comps.
4. **Blender (5.3.1, `--threads 2`):** product visualization, 3D scenes, Grease Pencil rigs, EEVEE/Cycles RGBA overlays, bounded particles (`<=5000`) & `content.physics` collisions/baking, resumable frames (`resume: true`).
5. **Three.js:** procedural WebGL, custom GLSL shaders (`<=64 KiB`), seeded particle clouds (`<=100k`), single-session `motion-render` alpha PNG sequences (`<=600` frames).
6. **Sculta (optional, opt-in):** parametric hard-surface/CAD props (flanges, brackets, enclosures, gadgets, packaging → `.glb`/`.step`/`.3mf`/`.stl`) when `Settings → Craft Software → Sculta` **and** the chat/MCP toggle are ON. Drop generated `.glb` assets straight into Three.js or Blender; never replaces Blender Grease Pencil or sculpting.
7. **FilmCraft:** editorial timeline assembly, transitions, captions, loudness/ducking, master export (**craft-only**; zero Adobe/UXP).
8. **FFmpeg / FFprobe (9.1, `libass`):** media probes, `renderSolidBase` + `compositeEngineLayers` alpha compositing, color grading/LUTs, styled subtitle burn-in, stems, `PLATFORM_EXPORT_PRESETS`, SHA-256 verification.
9. Verify engine availability via `doctor.mjs` / `preflight`. Never silently substitute an unavailable required engine; record selected engine, reason, dependencies, and output contract.
