---
name: filmcraft
description: "Assemble verified scene renders, footage, captions, narration, music, effects, color, and final exports in FilmCraft. Use for editorial timeline assembly, FCPXML, loudness, ducking, captions, or master export."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["filmcraft", "editorial timeline", "fcpxml", "timeline assembly", "master export", "audio ducking", "loudness", "caption track", "sequence edit"]
adapterId: "motion.filmcraft"
requiredCapabilities: ["timeline-editing", "audio-assembly", "captions", "color", "export", "media-probe"]
dependencies: ["engine-routing", "qa-and-repair", "providers-and-models"]
defaultEnabled: true
deprecated: false
---
# FilmCraft editorial and finishing

## Ownership
FilmCraft owns the final editorial timeline: shot order, trims, transitions, captions, narration, music, effects, color, audio mix and master export. Use verified scene outputs as inputs. Do not render ordinary motion-graphics layers here; complete specialist EffectCraft comps first.

## Before editing
- Verify live FilmCraft server/CLI version, tool list and schema, project roots, sequence frame rate and supported export formats. Do not rely on stale counts or hardcoded preset lists.
- Probe each source asset: dimensions, rational FPS, duration, codecs, audio layout, color tags, rotation metadata and alpha. Confirm paths and hashes. Missing/offline media must fail closed. Never pass an offline bypass flag.
- Build a timeline map in integer frames. Convert source timebases deliberately, preserve sync points and record handles/retimes.

## Assembly
1. Create a new derived sequence or revision; do not destructively overwrite source projects.
2. Import only approved, verified scenes and media; align exact frame ranges and cut points.
3. Apply transitions only when the story and handles support them. Keep transitions intentional and ensure no black flashes, duplicated frames or gaps.
4. Place captions and graphics with platform-safe margins; verify the rendered frame, not just the text file. Record caption source and language.
5. Keep dialogue, music and effects on separate stems until mix approval. Check intelligibility, clipping, loudness, peaks, ducking, phase, fades and sync.
6. Apply color correction consistently; preserve source/log metadata and avoid double transforms. Record LUT/grade details.
7. Export a review master first, inspect it, then export target delivery formats using a live-listed preset.

## Approval and tool safety
All mutations, renders, exports, model/voice downloads and other state-changing operations require current digest-bound human approval. Never route around governance by switching to raw upstream tools. Query live command descriptions before unfamiliar `run_command` calls.

## FCPXML and interchange
Use the supported interchange layer and the current schema/version (repo presently documents FCPXML 1.10). Validate sequence duration, asset references, frame-rate rationality, captions, audio and metadata after import. A successful XML export is not proof a target NLE imported it correctly.

## Acceptance
FFprobe the master for codecs, dimensions, rational FPS, exact duration, audio streams, channel count and sync. Listen to dialogue/music/effects; inspect scene cuts, caption timing, color continuity and ending. Produce per-format hashes, export receipts and source provenance. Human approval is required for final speech intelligibility, caption wording, rights and creative acceptance.

## Handoff
Return sequence ID/revision, timeline frame map, imported sources/hashes, captions/languages, audio stem/mix settings, LUT/color metadata, export preset/format, FFprobe output, listening/visual QA evidence, approvals and delivery manifest.
