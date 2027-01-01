---
name: effectcraft
description: "Author EffectCraft compositions, masks, mattes, effects, expressions, templates, and verified VFX renders. Use for EffectCraft, .ectemplate, .ecproj, rotoscoping, tracking, compositing, or VFX."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["effectcraft", "ectemplate", ".ecproj", "compositing", "track matte", "rotoscope", "roto", "mask", "vfx effect", "effect catalog", "expressions"]
adapterId: "motion.effectcraft"
requiredCapabilities: ["compositing", "vfx", "tracking", "roto"]
dependencies: ["engine-routing", "qa-and-repair"]
defaultEnabled: true
deprecated: false
---
# EffectCraft production

## Role boundary
EffectCraft owns specialist comps and VFX layers: masks, track mattes, compositing, effect stacks, expressions and template renders. Canonical Video IR remains the source of truth; `.ecproj`/template project artifacts are derived, versioned work products. Do not use EffectCraft as the default renderer for ordinary GSAP 2D scenes or as the final editorial timeline.

## Required workflow
1. Inspect live server availability, CLI version, allowed read/write roots, current project revision and tool schemas. The skill's tool counts/catalog examples are historical hints, not guarantees.
2. Query the **live** effect/font/command catalog and `describe_command` for every unfamiliar command. Never invent effect IDs, property paths, parameter names or expression syntax.
3. Plan comp topology: inputs, layer order, color/alpha expectations, masks, mattes, blend modes, keyframes, handles, frame range and intended downstream owner. Prefer non-destructive and reusable comps.
4. Preview a minimal frame range, validate alpha and bounds, then render the full approved range. Keep outputs distinct from last-good artifacts.
5. Verify with FFprobe/image decoding, compare the expected and actual dimensions/FPS/duration/alpha, and save provenance. Complete EffectCraft comps before FilmCraft editorial assembly.

## Approval and expression safety
- Inspection is read-only. Every mutation, render, export, template operation or command that changes project state must be gated by the current digest-bound human approval mechanism. Approval is bound to exact arguments; changed arguments require new approval.
- No arbitrary JavaScript, UI scripting, shell strings or unbounded script surfaces. Use only governed tools and allowlisted expression namespaces/properties. Reject unknown expression functions, property namespaces and external references.
- `allowMissing` and `allowMissingEffects` are not a substitute for dependency resolution. A required effect or font missing from the live catalog is a blocker unless the producer explicitly approves a documented substitute.

## Tool discovery
Prefer the governed `motion-studio-effectcraft` server. Discover actual enabled server IDs and tools at runtime, then inspect each tool input schema. Raw upstream `effectcraft` tools may be available but are a separate trust and policy surface; do not switch to them to bypass approvals.

## Quality gates
Check visual hierarchy, edge quality, matte chatter, mask spill, alpha premultiplication, blend math, color space, temporal consistency, motion blur, frame handles and black/white backgrounds. Inspect first/middle/last frames and transition boundaries. Verify every media dependency and license.

## Handoff
Return comp ID/revision, IR scene IDs, effects and catalog evidence, approval IDs, dependency/font status, range, alpha/color space, output hashes, probes, observed defects and FilmCraft handoff paths. Never equate “render tool returned success” with final delivery acceptance.
