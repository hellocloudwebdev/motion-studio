# Motion Studio 1.0.0-alpha.1 — Build report

> **Updated 2026-12-25 (craft-only stack):** supersedes the original `0.3.0-alpha.1` snapshot. For milestone-by-milestone evidence, see [docs/MASTER-REMAINING-IMPLEMENTATION-ROADMAP.md](docs/MASTER-REMAINING-IMPLEMENTATION-ROADMAP.md), [docs/COMPATIBILITY-MATRIX.md](docs/COMPATIBILITY-MATRIX.md), and [CHANGELOG.md](CHANGELOG.md).

## Current implementation

- **23 workspace packages** plus `apps/cli`, `apps/local-runtime`, and `servers/mcp-server` (**41 MCP tools**, including `video.generate_narration`, `video.render_mixed`, `video.render_effectcraft_scene`, `video.list_effectcraft_effects`, `video.run_repair_loop`, asset-provider generators, `video.analyze_reference_video`, `video.build_design_component`, `video.capture_learning`, template-registry tools, and `video.compare_delivery_packages`).
- **Craft-only specialist/editorial stack** (Adobe After Effects, Premiere Pro, Media Encoder, and `uxp/` panels removed on 2026-12-21): **EffectCraft** (`24` studio MCP tools; live `listEffectCatalog()` via `effectcraft-cli exec effect.list --json` returning `308` effects + `effectcraft.list_effects` + extended `expressionStepsFor` allowlist for `transform/`, `effects/#`, `color/`, `geometry/`, `opacity`) + **FilmCraft** (`28` studio MCP tools, incl. `filmcraft.list_export_presets`, `aac`/`mp3`/`mjpeg`/`mxf-op1a`/`mxf-opatom`/`apv` exports, and native FCPXML 1.10 import/readback). `craft-mcp-client` auto-detects `--headless` and `--automation-read-root`/`--automation-write-root` confinement flags.
- **Creative pipeline & asset providers (M1.1, 9/9; P3.1):** intake + `analyzeReferenceVideo` (`reference-analyzer.mjs` shot cuts, pacing, luma stats, untrusted metadata ignored), production brief, research evidence, creative direction, scriptwriting, storyboarding (`camera` + `audioCueHints`), design system with font/script availability checks, validated Canonical Video IR, immutable revision journal, local SFX/music/gradient/motion-gradient MP4 (`generateVideoClip`) generators, opt-in `stock-provider.mjs` (Pexels behind `MOTION_STUDIO_ENABLE_STOCK_SEARCH=true`), and Fish Audio `secretStore` fallback.
- **Renderers (M1.2, M1.5, M1.6):**
  - **HyperFrames + GSAP:** `composite` groups, parameterized design-component library (`components.mjs`: `title-card`, `lower-third`, `cta-banner`, `stat-callout`, `quote-card`), `area`/`donut`/`bar`/`line` charts, audio-reactive envelopes, `keyframes`/`exit`/`staggerFrames`/2D `scene.camera`, `fitToBox`, SHA-256 asset checks, `useCache: true` scene caching, and capability matrix ([docs/HYPERFRAMES-CAPABILITIES.md](docs/HYPERFRAMES-CAPABILITIES.md)).
  - **Blender 5.3.0:** EEVEE/Cycles, quality profiles, RGBA alpha, camera keyframes, lighting rig, `.glb/.gltf/.obj` imports, bounded emit-only Newton particles (`<=5000`), bounded rigid-body + collision-plane physics (`content.physics`, runtime-verified on Blender 5.3.0), and resumable frame rendering.
  - **Three.js:** procedural 3D, GLB imports, custom GLSL shaders, seeded particle clouds, standalone alpha PNG sequences, and mixed-assembly alpha compositing.
- **Post-production, QA, orchestration & delivery (M1.3, M1.7, M1.8):** one-shot `motion-studio produce` pipeline (`packages/orchestrator/src/produce.mjs`), FFmpeg scene assembly, single-scene multi-engine alpha compositing, color grading/LUT finishing (`buildColorGradeFilter`), audio mix/ducking/stems (`deliver --stems`), styled `libass` subtitle burn-in + script/font checks, governed overlays (also composited onto reflowed variants unless opted out), platform export presets (`PLATFORM_EXPORT_PRESETS`), technical/visual/audio/creative QA, bounded repair executor (`maxCycles=2`, ceiling `3`), conditional engine-project + FCPXML interchange + derivatives packaging, `provenance/source-hashes.json`, `evidence/export-verification.json`, `compareDeliveryPackages`, and SHA-256 integrity verification.
- **Hardening (M1.9):** learning store, template registry, compatibility matrix, installer (HyperFrames `bin` resolution fixed), safe uninstaller, loopback auth runtime + `secret-store.mjs` (`aes-256-gcm` vault / macOS Keychain / Linux `secret-tool`), `scheduler.mjs` resource clamping + atomic checkpoints + abort recovery, and `scripts/security-invariants.test.mjs`.

## Verification status

- **GitHub Actions CI:** 3-OS matrix (`ubuntu-latest`, `windows-latest`, `macos-latest`, Node 24) green (`51623598298` at `c9393c2`; macOS installs `ffmpeg-full` for `libass`). PR opened from `feat/close-roadmap-gaps` to verify the latest changes across all 3 OSes.
- **Local verification on `feat/close-roadmap-gaps`:** `150/150` tests passed across 10 modified/added suites (incl. security invariants, real FFmpeg color-grade + audio/video generation, real EffectCraft 0.24.1 renders, and `produce` pipeline), `16/16` `delivery-manager` tests passed (`DETERMINISTIC_DELIVERY_ARTIFACTS` includes `provenance/source-hashes.json` and `project/handoff.fcpxml`), and Blender 5.3.0 rigid-body physics smoke test passed (`verified: true`, 12/12 frames, `--threads 2`, `frame_0000` != `frame_0011`).
- **Dependency audit:** `npm audit --omit=dev` reports `0 vulnerabilities`.
- **Mandatory acceptance projects:** 5/5 hold `status: "accepted"` delivery receipts (2026-11-12/13).
- **Local workstation doctor:** `scripts/doctor.mjs` exits `0` with `missing: []`.

## Remaining external / optional items

- Fresh non-dry-run install test across Windows/macOS/Linux and live OS keychain tests.
- Paid provider live smokes (OpenRouter image generation, Pexels stock search with `MOTION_STUDIO_ENABLE_STOCK_SEARCH=true` + `PEXELS_API_KEY`) and optional 335 MB FilmCraft Kokoro TTS voice download.
- API key rotation (`OPENROUTER_API_KEY`, `FISH_AUDIO_API_KEY`) and full Mimosa re-audit.
- Producer/human review (speech intelligibility, caption wording/sync, mix, multimodal creative acceptance, and narrated defect repair-loop production acceptance).
- Out-of-scope heavy Blender sims (fluid/cloth) beyond the bounded rigid-body + collision-plane + emit-only particle contract.
