---
name: blender
description: "Plan, build, render, validate, and recover Blender 5.x 3D scenes for product films, story animation, Geometry Nodes, PBR look development, particles, rigid-body simulations, Grease Pencil, EEVEE, and Cycles. Use for Blender, bpy, .blend, Cycles, EEVEE, Geometry Nodes, lighting, materials, physics, or frame recovery."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["blender", "bpy", "cycles", "eevee", "geometry nodes", "geometrynode", "rigid body", "physics bake", "particle system", "grease pencil", "pbr material", "blender render", "blend file", "3d product render"]
adapterId: "motion.blender"
requiredCapabilities: ["3d", "simulation", "product-visualization", "camera-animation", "lighting"]
dependencies: ["engine-routing", "motion-craft", "qa-and-repair"]
defaultEnabled: true
deprecated: false
---
# Blender 5.x production skill

## Mission and capability truth
Use Blender when a scene needs 3D geometry, camera/light control, physically based shading, temporal simulation, Grease Pencil, or alpha render elements. Treat the installed Blender binary and adapter as the source of truth—not remembered UI names or API snippets. Start every job by discovering the installed version and the adapter's live capability surface.

**Important current Motion Studio adapter boundary (verified against the repository implementation):** the built-in `geometryNodes` presets are currently implemented as ordinary modifiers or object duplication, not actual `GeometryNodeTree` graphs. Specifically, `smooth-subdiv` maps to SUBSURF, `bevel-extrude` to BEVEL, `scatter-grid` to two ARRAY modifiers, and `radial-array` to linked object copies. Do not describe these as native Geometry Nodes. The built-in particle path is a seeded, bounded emitter with instanced spheres (maximum 5,000), not a general particle dynamics/baking system. Rigid-body bake errors are not reliably surfaced by the current adapter; never infer successful baking from a returned render alone.

## Operating protocol
1. **Discover:** record Blender version, OS, executable, engine availability, adapter version, GPU/device availability, fonts, external assets, project root, canvas, rational FPS, frame range, alpha and color-space requirements. Run the project doctor/preflight and inspect the relevant live adapter/MCP schemas.
2. **Classify:** decide whether the job is (a) current supported declarative adapter work, (b) native Blender authoring outside the adapter, or (c) a missing capability requiring an explicit implementation proposal. Never disguise (b) or (c) as supported IR functionality.
3. **Plan:** produce a shot/scene spec before authoring: subject, silhouette, scale, camera, render engine, lighting motivation, material model, animation beats, simulation strategy, output contract, and QA evidence. Build blockout before detail.
4. **Stage:** use one isolated project copy and one Blender process per active local job. Use `--background`, `--factory-startup`, fixed executable plus argument array and `shell:false`. Preserve the user's original `.blend`; write stage copies and outputs under the project root. Use `--threads 2` for the current Motion Studio policy.
5. **Build:** use small, idempotent stages: geometry → proportions → camera → materials → lighting → motion/simulation → render. Create or modify only owned objects; use stable names and avoid destructive global scene operations on user files. Expose reusable controls as parameters.
6. **Review:** render contact sheets or representative frames from front, side, three-quarter, camera, and critical motion boundaries. Inspect silhouette, intersections, shading, clipping, flicker, temporal continuity, shadow behavior, transparent edges and composition at final output size. A viewport-only check is not final visual QA.
7. **Deliver:** preserve scene spec, source hashes, Blender version, renderer actually used, frame list, output dimensions/FPS/alpha, logs, and a verified media probe. State exactly what was not verified.

## Engine selection: EEVEE vs Cycles
- **EEVEE:** fast iteration, stylized work, realtime-oriented previews, many product/graphic scenes. Check engine-specific node, transparency, shadow, ray-tracing and volume behavior; visual parity with Cycles is not guaranteed.
- **Cycles:** physically based path tracing for product close-ups, glass, complex indirect light and final photorealism. Start with denoised preview samples, then raise samples only when noise analysis justifies it. Set device explicitly and verify it actually initialized.
- Use Workbench only for geometry/animation diagnostics, not as a final beauty render unless specifically requested.
- If a user/project explicitly requires Cycles and the engine cannot be activated, **fail closed**. The current adapter can fall back to EEVEE after a Cycles assignment failure and may swallow some settings errors. Inspect output metadata and logs: `requestedRenderer` is not proof; `renderer` must equal `CYCLES`. Mark mismatch as a hard failure; do not silently deliver an EEVEE substitute.
- Current adapter's named Cycles profiles: draft 16 samples/4 bounces; standard 64/6; high 128/8; final 256/12; CPU by default, thread ceiling 2. These are starting presets, not universal image-quality guarantees. Confirm values in the current code/version before relying on them.

## Geometry: native Geometry Nodes vs supported adapter recipes
- For the current IR adapter, label the four `geometryNodes` entries **modifier recipes** in prompts and reports. Verify their resulting modifier stack and resulting geometry.
- For true Geometry Nodes, require a real `GeometryNodeTree` with explicit node types, socket links, group interface, modifier attachment and modifier input values. Design by data flow and field domain. Document whether each field is evaluated on point, edge, face, spline, instance, or other domain. Use named attributes when data crosses into materials, modifiers, or export.
- Prefer fields and instancing to per-element Python loops; realize instances only when downstream operations or export require actual geometry. Use Repeat Zone for bounded repeated passes, Simulation Zone only when state from prior frames is necessary, and for-each only for black-box per-element generators.
- Reusable GN assets must expose tweakable values as group inputs, avoid hard references to scene objects, include ranges/defaults, and work on a second unrelated test object.
- GN acceptance: validate node links, node warnings, group interface, evaluated mesh/instance counts, bounds, attribute values, and transforms; rotate the host object and vary input resolution to catch world/object-space and index-domain bugs; then render a review sheet.

## PBR materials and look development
- Treat the six current Motion Studio material presets (matte-clay, brushed-metal, polished-chrome, frosted-glass, emissive-neon, obsidian-gloss) as **starter looks**, not production shader libraries. Document every override and keep physical meaning for metallic, roughness, IOR/transmission, coat, subsurface and emission.
- For texture sets, assign correct color spaces: base color/emission generally sRGB; roughness, metallic, normal, height and masks are Non-Color data. Confirm normal-map convention (OpenGL vs DirectX) and tangent space. Avoid simultaneous normal and displacement unless a tested material specifically requires both.
- Apply object scale before procedural texture sizing, bevels and displacement. Use UVs for deforming/exported assets; use box/triplanar projection for rigid props only when acceptable. Test seams, texel density, mip behavior, texture packing and target-engine portability.
- Light for form: establish camera and neutral base; create a motivated key; separate subject from background by value; add fill/rim only with purpose. Check a desaturated render and a phone-sized thumbnail.
- Set view transform, exposure, working/display space and output bit depth explicitly. Keep a linear EXR master when the downstream color pipeline needs it; PNG display output bakes the view transform. Record the exact color transform in the handoff.

## Camera, animation, particles and physics
- Specify camera focal length, sensor fit, distance, framing, focus target, depth-of-field policy and animation keyframes. Avoid FOV fields if the adapter accepts lens only. Preserve base pose before the first keyed pose.
- For motion, use frame-indexed keys and explicit interpolation/easing. Validate overshoot, arcs, contact, silhouettes and cuts at integer frame boundaries. For character animation, prioritize readable poses, spacing, anticipation, follow-through and consistent screen direction.
- Current particle adapter contract is bounded emission only, seeded, volume emitter, max 5,000, instanced sphere rendering. Do not promise particle collisions or a baked particle cache from this path. For advanced particle motion, use verified native Blender particle/Geometry Nodes simulation or another capable engine, then bring the verified render/asset back through an explicit handoff.
- Rigid-body simulations require correct collision geometry, scale, mass, friction, restitution, solver steps, cache range and deterministic bake strategy. Bake sequentially, verify cache coverage, then test random frame access. A bake exception or missing cache is a hard failure for a deliverable that depends on simulation. Do not swallow it.
- Use Simulation Zones only for effects with history (e.g. accumulated growth, collisions, stateful particles); use time-driven fields for stateless animation. Cache/bake simulations for random-access rendering.

## Frame recovery and evidence
- Recovery is valid only when the stored scene spec hash matches, frame numbering exactly matches the expected frame range, and all required frames pass full image decoding.
- Current adapter recovery can detect non-empty files and its PNG check currently checks a signature/minimum header length, not full decode/CRC or expected dimensions. Therefore **independently decode** every recovered PNG, check width/height, expected RGB/RGBA channels, alpha behavior and frame identity, and compute SHA-256 before trusting it. Reject zero-byte, truncated, malformed, stale-spec, wrong-dimension or unexpected files.
- Re-render only the missing/invalid frames; do not overwrite valid siblings. Write to staging paths, verify the sequence, then atomically publish the verified sequence and receipt.
- Compare frame boundary images, key frames, frame count, frame rate, exact duration, image dimensions, audio sync (if muxed) and final FFprobe output. A successful process exit alone is not delivery acceptance.

## Safety and stop conditions
- No arbitrary model-generated Python execution through the governed adapter. Prefer declarative IR and allowlisted operations. Native Blender scripting is a separately governed workflow and must not be smuggled into a restricted path.
- No path traversal, symlink escape, untrusted external executable, network-fetching in render-time code, or unverified downloaded asset. Record asset hashes and license/usage rights.
- Stop and report a blocker when required engine/features are unavailable, a cache cannot be verified, the output contract is not met, or a renderer/scene mismatch exists. Do not quietly downgrade.

## Standard Blender handoff
Return: `sceneId`; Blender version; engine requested/actual; dimensions; rational FPS; frame range/count; alpha/color-space; assets and SHA-256; camera/lights/material strategy; simulation/cache status; generated files; render logs; contact sheet/frame evidence; FFprobe or image-decode result; defects; explicit limitations; next owner.

## Companion references
Load `references/geometry-nodes.md`, `references/lookdev-lighting.md`, `references/simulation.md`, `references/frame-recovery.md`, and `references/versioning.md` when those domains are involved.
