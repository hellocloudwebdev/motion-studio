# MOTION LAB 001 — BEYOND DIMENSIONS

30-second, 1920 × 1080, 60 FPS (1800 frames) mixed 2D + 3D motion graphics production created and validated via Motion Studio's MCP server (`http://127.0.0.1:47831/mcp`) and rendered offline through HyperFrames `0.8.86`, Three.js, GSAP, SVG, Motion Studio `packages/asset-providers`, and FFmpeg `9.1`.

## Project Layout

| Path | Description |
|---|---|
| `project.json` | Canonical Video IR (`schemaVersion: "1.0.0"`, `60/1` fps, `1800` frames, `Rec.709`) saved via `video.save_project` |
| `engines/hyperframes/assets/` | Offline `three.module.js`, `three.core.js`, `gsap.min.js`, `studio-lib.js` (cyclorama + softbox PMREM), `dof-post.js` (HalfFloat ACES HDR + `DepthTexture` 12-tap bokeh DoF + Fresnel caustic glass shader), `morph-lib.js`, `fonts/bahnschrift.ttf`, `sfx/` (9 generated stems), and synced stereo `audio-bed.wav` |
| `engines/hyperframes/scenes/scene-01.html` … `scene-06.html` | Independently renderable 1080p 60 FPS compositions (`0` lint errors, `0` warnings) |
| `renders/scenes/scene-01.mp4` … `scene-06.mp4` | Independent per-scene delivery renders (`240, 240, 300, 300, 300, 420` frames) |
| `deliverables/motion-lab-001.mp4` | Master 1920×1080 60 FPS H.264/AAC MP4 (`BT.709`, `+faststart`, exact `30.000s`, `-16 LUFS` target) |
| `deliverables/motion-lab-001-preview.mp4` | Lightweight 960×540 30 FPS review preview MP4 |
| `deliverables/frames/frame_0000.png` … `frame_1799.png` | Lossless 1800-frame PNG sequence exported from the master |
| `deliverables/technical-qa-report.json` | FFprobe, SHA-256, `analyzeRenderedMedia`, 15-point checklist, and limitations |
| `deliverables/visual-qa-report.html` | Standalone HTML visual QA report with embedded video player, 18 hero/transition frames, and all 5 seam pairs (`28` frames total) |

## Scene Timeline

| # | Window | Frames | Title |
|---|---|---|---|
| 01 | `00:00–00:04` | `240` | Cinematic Emergence — Platinum PBR chrome sphere, cyclorama reflections, Fresnel rim, ACES HDR bokeh DoF |
| 02 | `00:04–00:08` | `240` | Kinetic Typography — `DESIGN.` / `MOTION.` / `DIMENSION.` char stagger, 5-tap velocity blur, shard shatter |
| 03 | `00:08–00:13` | `300` | 3D Object Laboratory — Fresnel caustic glass cube, mathematically collision-free 8-pt chrome sphere orbit (`cube ≥ +0.447m`, `torus ≥ +0.273m`, `floor ≥ +0.920m`), spring orange torus, ACES HDR bokeh DoF |
| 04 | `00:13–00:18` | `300` | 2D Meets 3D — Cyclorama-lit extruded bevel hex/chevron, 3 rings, floating spheres, modular `morph-lib.js` SVG path morphing, radial dials |
| 05 | `00:18–00:23` | `300` | Procedural Data Visualization — `PERFORMANCE INDEX 98.7%`, 12 rising bars, 90 spline nodes, elevated synced SVG line graph |
| 06 | `00:23–00:30` | `420` | Final Cinematic Reveal — Chrome torus knot, bokeh glass shards, light sweeps, `BEYOND DIMENSIONS.`, clean fade to pure black (`Y=16`) |

## Sound Design & Verification

- `audio-bed.wav`: D-minor `96 bpm` tense bed (`generateMusicBed`) + 20 frame-synced SFX cues (`impact`, `riser`, `whoosh`, `shimmer`, `thud`, `pop` via `generateSfx`), stereo-panned and normalized to `-16 LUFS` target.
- Companion live MCP E2E verification lives at `projects/motion-lab-mcp-verify/mcp-e2e-receipt.json` (`save_project` → `generate_sfx` → `generate_music_bed` → `video.render_project`, verified `true`).
- Cross-platform redistributions should swap `assets/fonts/bahnschrift.ttf` for an open-licensed variable geometric sans (e.g., Space Grotesk or Inter).
