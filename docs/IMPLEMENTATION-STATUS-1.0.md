# Implementation status against the remaining roadmap

> **Historical snapshot (2026-11-11):** this table predates the 2026-12-21 **craft-only** pivot (all Adobe & `uxp/` panels removed; EffectCraft + FilmCraft are the sole specialist/editorial engines), Blender 5.3.x runtime verification, the 5/5 accepted deliveries, first-party studio MCP servers (`25` EffectCraft + `28` FilmCraft tools; `56` on `motion-studio`), M1.0–M1.9 completion (`2026-12-24`), and green 3-OS CI (`c9393c2`). For the current tracker and evidence log, see [IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md), [PRODUCT-ROADMAP-V2.md](PRODUCT-ROADMAP-V2.md), [COMPATIBILITY-MATRIX.md](COMPATIBILITY-MATRIX.md), and [CHANGELOG.md](../CHANGELOG.md).

This status describes code in this checkout and evidence available on the current Windows host. A checked-in adapter or passing unit test does not satisfy a live workstation exit gate.

| Milestone | Status | Remaining exit criteria |
|---|---|---|
| 1.0 Foundation | Partial | Canonical IR timing, source hashing, render checks, editorial assembly, multi-track FCPXML export and golden interchange fixtures are implemented and covered locally. Licensed Premiere import/readback acceptance remains. |
| 1.1 Creative pipeline | Partial | Provider-backed planning and validated IR generation exist, and the MCP bridge remains provider-neutral. Full autonomous creative review and production acceptance remain. |
| 1.2 HyperFrames renderer | Partial | Text/shape/media compilation and a verified 60-second draft run locally. The example contains unresolved media and Blender-routed content; broader motion, reusable components, caching, and production visual review remain. |
| 1.3 FFmpeg finishing | Partial | Offline TTS trims trailing silence while preserving speech pauses; script segments can request integer-frame lead-ins. Final media QA measures integrated loudness, loudness range and true peak and reports configured limit violations. An 18-second narrated sample passes HyperFrames layout/render QA, final audio mixing/analysis, SRT/VTT generation, FFprobe profile checks and package-integrity verification. Human intelligibility/mix review, voice rights, licensed music/SFX, caption review and creative approval remain. |
| 1.4 Adobe integration | Foundation only | Safe, read-only launch policies exist. AE composition operations, Premiere timeline edits/interchange, Media Encoder queue management, and live readback are not implemented or verified. |
| 1.5 Blender | Partial | An IR-to-Blender adapter emits EEVEE PNG frame sequences for explicitly declared primitives, materials and integer-frame keyframes; it verifies frame count and FFprobe dimensions. Blender is not installed here, so no rendered Blender receipt or mixed 2D/3D delivery is available. |
| 1.6 Three.js | Implemented | The scene adapter and deterministic browser frame renderer are implemented with local runtime fixtures. Broader mixed 2D/3D creative acceptance remains. |
| 1.7 QA and repair | Partial | Deterministic IR, layout, contrast, media-probe and render evidence exist. Visual/creative/audio critique and defect-to-patch-to-rerender automation remain. |
| 1.8 Delivery | Partial | FFmpeg delivery variants, thumbnail, caption sidecars, source copy, asset manifest and receipt are implemented. Acceptance remains blocked by source-project production defects; asset archival is local-only. |
| 1.9 Learning and release hardening | Partial | Governed improvement proposals and basic installer/doctor foundations exist. Cross-platform install/upgrade/uninstall evidence, broad portability testing, and release gates remain. |

## Current local evidence

- Current checkout: `npm test` reports 131 passing, zero failing and one skipped; offline speech generation was executed and its WAV was independently verified with FFprobe.
- `npm audit --omit=dev`: zero reported vulnerabilities.
- HyperFrames 0.8.86 rendered a 60-second, 1920×1080, 30 fps H.264 draft. HyperFrames lint, runtime and layout checks passed; FFprobe and sampled frame decoding passed.
- A self-contained 4-second kinetic-typography fixture rendered and packaged end-to-end; its H.264 master, 1280×720 at 30 fps, passed FFprobe, and the package receipt was accepted. It is intentionally silent and does not satisfy narrated-video completion.
- FFmpeg audio mixing was exercised with a generated tone fixture; the output was 4 seconds, 1280×720, 30 fps, H.264/AAC and passed the required-audio check. This verifies media mixing, not narration quality or speech synchronization.
- The render is **not production-ready**: a Blender layer is excluded, an image layer has no asset, and footage is unresolved. The package command therefore emits a receipt with `packaged-awaiting-production-evidence` and exits nonzero.
- The HyperFrames scene render is intentionally silent; the subsequent FFmpeg delivery variant contains AAC narration. FFprobe verifies the 18-second, 1280×720, 30 fps H.264/AAC output and package hashes. The generated sample is in the local untracked `projects/` workspace; its nine HyperFrames seek/layout samples, visual analysis and final mixed-audio analysis pass with no silence events. The package remains pending because system-voice rights are unknown; licensed music/SFX and human speech/creative review remain open.

## External gates requiring a configured host/provider

- Licensed After Effects and Premiere workstation for real edits, imports and readback.
- Blender installation for actual 3D renders; a browser-capable render path for Three.js.
- A configured and authorized language, research, speech and media provider for autonomous creative generation. No API key is stored in this repository.
- Windows/macOS/Linux CI results and installer upgrade/uninstall runs.
