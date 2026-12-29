---
name: blender
description: Headless Blender 5.x EEVEE and Cycles 3D production, Geometry Nodes recipes, PBR material presets, particles, rigid-body physics, and safe frame recovery.
license: MIT
compatibility: Motion Studio Node 24+, Blender 5.x headless CLI
adapters:
  - motion.blender
tags:
  - 3d
  - blender
  - cycles
  - geometry-nodes
---

# Blender 3D Production Skill

Use this skill when routing `3d` layers to Blender (`engineHint: "blender"`).

## Non-Negotiable Safety & Resource Rules
- Always invoke Blender with fixed executable + argv (`shell: false`) and `--threads 2` (enforced by `blender-adapter`).
- Never emit or execute arbitrary user/model Python scripts. Use declarative Canonical Video IR contracts only.
- Bound Geometry Nodes operations to the 4 allowlisted recipes (`scatter-grid`, `radial-array`, `bevel-extrude`, `smooth-subdiv`).
- Keep imported assets (`.glb`, `.gltf`, `.obj`) workspace-relative with traversal guards.

## Supported Capabilities
1. **Render Engines & Cycles Profiles (`scene.outputContract.renderer` + `scene.production.cycles`):**
   - `eevee` (default fast local preview) and `cycles` (`draft`: 16, `standard`: 64, `high`: 128, `final`: 256 samples).
   - Explicit validated controls: `device` (`CPU` or `GPU`), `samples` (`1..4096`), `maxBounces` (`0..32`), `denoising`, `adaptiveSampling`, `threads` (`1..2`).
2. **Named PBR Material Presets (`content.materialPreset`):**
   - `matte-clay`, `brushed-metal`, `polished-chrome`, `frosted-glass`, `emissive-neon`, `obsidian-gloss`.
   - Combine with explicit Principled BSDF overrides (`metallic`, `roughness`, `emission`).
3. **Declarative Geometry Nodes Recipes (`content.geometryNodes`):**
   - `scatter-grid` (`countX`, `countY`, `spacing`)
   - `radial-array` (`count`, `radius`)
   - `bevel-extrude` (`width`, `segments`)
   - `smooth-subdiv` (`levels` `0..3`)
4. **Lighting, Camera, Particles & Physics:**
   - Up to `8` `area`/`point`/`sun` lights; keyframed `lens` camera (never `fov`).
   - Emit-only seeded Newton particles (`count <= 5000`); bounded rigid-body + collision-plane physics.
5. **Recovery & Live Logs:**
   - Use `parseBlenderRenderLogLine` to surface live frame/sample progress and `planBlenderFrameRecovery` to resume missing frames after interruption.
