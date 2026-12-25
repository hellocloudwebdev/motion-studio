# Motion Studio 1.0.0-alpha.1 — Build report

> **Updated 2026-12-25 (craft-only stack):** supersedes the original `0.3.0-alpha.1` snapshot. For milestone-by-milestone evidence, see [docs/MASTER-REMAINING-IMPLEMENTATION-ROADMAP.md](docs/MASTER-REMAINING-IMPLEMENTATION-ROADMAP.md), [docs/COMPATIBILITY-MATRIX.md](docs/COMPATIBILITY-MATRIX.md), and [CHANGELOG.md](CHANGELOG.md).

## Current implementation

- **23 workspace packages** plus `apps/cli`, `apps/local-runtime`, and `servers/mcp-server` (27 MCP tools after `video.compare_delivery_packages`).
- **Craft-only specialist/editorial stack** (Adobe After Effects, Premiere Pro, Media Encoder, and `uxp/` panels removed on 2026-12-21): **EffectCraft** (`23` studio MCP tools) + **FilmCraft** (`27` studio MCP tools, native FCPXML 1.10 import/readback).
- **Creative pipeline (M1.1, 9/9):** intake, production brief, research evidence, creative direction, scriptwriting, storyboarding (`camera` + `audioCueHints`), design system with font/script availability checks, validated Canonical Video IR, and immutable revision journal.
- **Renderers (M1.2, M1.5, M1.6):**
  - **HyperFrames + GSAP:** `composite` groups, `area`/`donut`/`bar`/`line` charts, audio-reactive envelopes, `keyframes`/`exit`/`staggerFrames`/2D `scene.camera`, `fitToBox`, SHA-256 asset checks, `useCache: true` scene caching, and capability matrix ([docs/HYPERFRAMES-CAPABILITIES.md](docs/HYPERFRAMES-CAPABILITIES.md)).
  - **Blender 5.3.0:** EEVEE/Cycles, quality profiles, RGBA alpha, camera keyframes, lighting rig, `.glb/.gltf/.obj` imports, bounded emit-only Newton particles (`<=5000`), and resumable frame rendering.
  - **Three.js:** procedural 3D, GLB imports, custom GLSL shaders, seeded particle clouds, standalone alpha PNG sequences, and mixed-assembly alpha compositing.
- **Post-production, QA & delivery (M1.3, M1.7, M1.8):** FFmpeg scene assembly, single-scene multi-engine alpha compositing, audio mix/ducking/stems (`deliver --stems`), styled `libass` subtitle burn-in + script/font checks, governed overlays, platform export presets (`PLATFORM_EXPORT_PRESETS`), technical/visual/audio/creative QA, bounded repair executor (`maxCycles=2`, ceiling `3`), conditional engine-project packaging, `compareDeliveryPackages`, and SHA-256 integrity verification.
- **Hardening (M1.9):** learning store, template registry, compatibility matrix, installer (HyperFrames `bin` resolution fixed), safe uninstaller, loopback auth runtime + `secret-store.mjs` (`aes-256-gcm` vault / macOS Keychain / Linux `secret-tool`), `scheduler.mjs` resource clamping + atomic checkpoints + abort recovery, and `scripts/security-invariants.test.mjs`.

## Verification status

- **GitHub Actions CI:** 3-OS matrix (`ubuntu-latest`, `windows-latest`, `macos-latest`, Node 24) green (`51623598298` at `c9393c2`; macOS installs `ffmpeg-full` for `libass`).
- **Dependency audit:** `npm audit --omit=dev` reports `0 vulnerabilities`.
- **Mandatory acceptance projects:** 5/5 hold `status: "accepted"` delivery receipts (2026-11-12/13).
- **Local workstation doctor:** `scripts/doctor.mjs` exits `0` with `missing: []`.

## Remaining external / optional items

- Fresh non-dry-run install test across Windows/macOS/Linux and live OS keychain tests.
- Paid provider opt-ins (OpenRouter live image smoke test, video/stock provider generator) and optional 335 MB FilmCraft Kokoro TTS voice download.
- API key rotation (`OPENROUTER_API_KEY`, `FISH_AUDIO_API_KEY`) and full Mimosa re-audit.
- Producer/human review (speech intelligibility, caption wording/sync, mix, multimodal creative acceptance, and narrated defect repair-loop production acceptance).
- Optional breadth: EffectCraft 308-effect catalog / non-`transform/*` expressions, FFmpeg color grading/LUT finishing, and delivery-step overlays on reflowed variants.
