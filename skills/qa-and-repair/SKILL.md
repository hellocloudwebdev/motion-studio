---
name: qa-and-repair
description: "Run deterministic technical, media, accessibility, visual, rights, and delivery QA; convert defects into scoped repairs and retests. Use for QA, FFprobe, repair, defects, frame inspection, verification, or delivery acceptance."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["qa", "quality review", "repair defect", "ffprobe", "verify render", "black frame", "flicker", "audio clipping", "caption sync", "delivery check", "frame comparison"]
adapterId: "motion.ffmpeg"
requiredCapabilities: ["qa", "media-probe", "captions", "export"]
dependencies: ["motion-render", "typography-system"]
defaultEnabled: true
deprecated: false
---
# Quality assurance and bounded repair

## Gate hierarchy
1. **Hard deterministic gates:** valid IR; required assets present; path confinement; checksums; output contract; frame count/rate/duration; codec; decodable frames; alpha; audio stream/sync; missing fonts/glyphs; clipping/overlap; rights status; approval evidence. These cannot be overridden by an aesthetic critic.
2. **Evidence-backed visual/audio review:** contact sheets, boundary frames, playback, audio listening, waveform/scopes, captions, readability, color and continuity.
3. **Advisory creative critique:** hierarchy, pacing, style coherence, emotional clarity, transitions and brand fit. Advisory critics cannot waive hard gates.

## Defect contract
Each defect must include stable `code`, severity, project/scene/layer ID, inclusive frame range, observed evidence, expected condition, likely cause (clearly labeled hypothesis), owner, minimum repair scope, retest criteria and blocking status. Separate evidence from inference.

## Test coverage
- IR/schema: validate canonical IR and all required adapter capabilities before render.
- Media: FFprobe streams, width/height, rational FPS, exact duration, codec/pixel format, audio layout and timebase.
- Frames: decode sampled frames, check count and index, black/white/freeze frames, flicker, crop, clipping, aspect ratio and alpha.
- Layout/type: bounds, overlap, contrast, safe areas, glyph coverage, line length, text dwell and word-boundary caption sync.
- Audio: clipping/true peak, loudness target defined per delivery, silence gaps, dialogue intelligibility, ducking and sync.
- Rights: source provenance, license, permitted use, attribution, model/voice consent. SHA-256 proves identity/integrity, not legal permission.

## Repair policy
- Repair the smallest affected scope. Prefer targeted scene/layer/frame rerender; do not rerender the entire film unless dependencies require it.
- Use versioned IR patches with compare-and-swap preconditions and an explicit change summary. If the base revision/hash differs, stop and rebase rather than overwrite.
- Preserve a known-good revision and checkpoint. No in-place replacement until the candidate passes verification.
- Default to two repair cycles; never exceed the repository's configured ceiling. After repeated identical failure, stop and escalate.
- Retest every defect's exact frame range and adjacent transition frames. A repair is not complete until the retest passes.

## Delivery acceptance
Create independent evidence: manifest, hashes, FFprobe output, frame/contact-sheet evidence, audio QA, rights ledger, captions metadata, approvals, known limitations and reproducibility comparison. Human acceptance is required for rights/claims, dialogue intelligibility, caption wording and final creative sign-off.

## Output contract
Return pass/fail by gate, structured defects, repair patch IDs, cycles consumed, exact retest result, artifact hashes, delivery blockers and explicit sign-off owner.
