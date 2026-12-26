---
name: qa-and-repair
description: Run deterministic QA, advisory critics, 6-op CAS patching, bounded repair loops, and delivery integrity comparisons.
---

# QA and repair

- **Deterministic gates first:** validate IR, frame rate, duration, asset SHA-256 checksums (`requireAssetChecksums`), bounds/alignment/clipping/spacing-overlap, transitions, `CONTRAST_LOW`, `BALANCE_SKEWED`, `FLICKER_FLASH_DETECTED`, `AUDIO_CLIPPING`, `AUDIO_PEAK_AT_MAX`, `AUDIO_SILENCE_SEGMENT`, `AUDIO_SYNC_MISMATCH`, and `verifyEngineOutputMetadata` + `verifyArtifactLineage`.
- **Advisory critics (`canOverrideDeterministicGates: false`):** visual and creative critics (severity capped at medium) write `creative-critique.json` and never bypass deterministic failures.
- **Structured defects & bounded repair:** emit defects with code (76-code registry), severity, scene ID, frame range, repair owner, and retest target. Apply 6-op CAS patches (`packages/core/src/patch.mjs`, `±6 dB` audio budget, `maxCycles=2` default / ceiling `3` in `configs/quality-gates.json`).
- Use scoped HyperFrames `--composition` rerenders and `scheduler.mjs` checkpoints when repairing; escalate unresolved critical defects to a human reviewer.
- **Delivery verification:** confirm structured artifacts (`provenance/source-hashes.json`, `evidence/export-verification.json`, optional `project/handoff.fcpxml` & `assets/derivatives/`), SHA-256 manifest, and reproducible rebuilds via `compare-deliveries`. Never mark delivery accepted without independent export inspection and human sign-off for speech/captions/mix/multimodal QA.
