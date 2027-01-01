---
name: engine-routing
description: "Choose and coordinate Motion Studio render engines using live capabilities, scene requirements, Canonical Video IR, resource budgets, and output contracts. Use for engine selection, multi-engine scenes, fallback decisions, or routing failures."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["engine route", "routing", "which renderer", "engine selection", "mixed render", "multi-engine", "enginehint", "alpha overlay", "capability matrix", "fallback engine"]
requiredCapabilities: ["planning", "2d-motion", "3d", "compositing", "timeline-editing", "media-probe"]
dependencies: ["mcp-tools-reference"]
defaultEnabled: true
deprecated: false
---
# Engine routing and orchestration

## Routing principle
Route by the **required capability and deliverable contract**, not familiarity, engine name or marketing claims. Canonical Video IR is the source of truth. Adapters execute bounded operations; agents plan and inspect; skills define specialist procedure.

## Capability-first routing table
- **motion-render + GSAP/HTML/Canvas/SVG:** deterministic 2D compositions, kinetic type, charts, HTML scenes, native Chromium render, Three.js scene capture when its seek bridge is verified.
- **Three.js:** procedural WebGL, shader-driven environments, interactive 3D and seeded particle visuals. Validate shader compile and seek determinism before final render.
- **Blender:** complex 3D geometry, cameras, lighting, materials, rigid-body/temporal simulation, Grease Pencil and scene assets. Current adapter limits are explicitly described in the Blender skill; native Geometry Nodes requires a separately verified node-tree workflow.
- **EffectCraft:** specialist compositing, masks, track mattes, expression/effect stacks and template comps. Query live effect catalog.
- **FilmCraft:** editorial timeline, captions, audio tracks, color/sound post, master export and FCPXML interchange. Not a default per-layer renderer.
- **FFmpeg/FFprobe:** deterministic encode/mux/scale/subtitle processing, probes, audio analysis, derivative creation and delivery verification.
- **Sculta:** optional parametric CAD/hard-surface props only when its explicit setting/toggle is enabled. Never assume it is installed.
- **Remotion, PixiJS, Rive, Lottie:** capability-gated or validator/scaffold workflows; do not claim a full production renderer exists unless live discovery proves it.

## Routing algorithm
1. Parse each IR layer’s semantic kind, engine hint, alpha, camera, shader, temporal behavior, codecs, frame range, quality and export contract.
2. Query enabled adapters and **live** tool schemas/capability probes. Record binary/version/dependencies, permitted roots, resource profile and feature evidence. A package being present is not proof of capability.
3. Create a per-scene routing plan: selected engine, capability matches, unavailable requirements, expected intermediates, alpha/color-space handoff, concurrency, and fallback candidates.
4. Reject conflicting output contracts (FPS, dimensions, alpha, color transforms, frame range, frame origin). Normalize time to integer IR frames and rational frame rates.
5. Execute only with the required permissions and approvals. Keep local render concurrency at one by default; Blender threads remain capped at two under current policy.
6. Validate every engine output independently, then composite in a declared order. Record actual engine metadata and hashes.
7. If a required engine fails, stop and escalate. A fallback is permitted only when it preserves requirements and the producer approves the change; update the plan and provenance.

## Inter-engine contract
Every handoff must include scene/layer IDs, exact frame range, rational FPS, width/height, color space/transfer, alpha and premultiplication, pixel aspect, codec/container, audio policy, asset paths/hashes, engine/version, deterministic seed/clock, and output hash. No undocumented implicit conversion is allowed.

## Common failure prevention
- Alpha: verify RGBA sequence, transparent pixels and premultiplication; do not infer alpha from a filename.
- Time: no floating seconds as source-of-truth; preserve integer frames and rational FPS.
- Color: state linear/display transform and convert once at a named boundary.
- Determinism: pin random seeds, freeze clock where needed, localize assets/fonts and record compile fingerprints.
- Costs/resources: no parallel high-memory renders on a local workstation without an explicit resource budget.
- Fallback: never silently replace Cycles with EEVEE, EffectCraft with generic CSS, or real simulation with fake animation.

## Routing result
Return a structured route matrix with each scene/layer, required capability, selected engine, live evidence, fallback/blocked status, intermediate contract, concurrency slot, output verification and unresolved risks.
