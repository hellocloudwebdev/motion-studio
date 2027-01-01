---
name: sculta
description: "Use the optional Sculta Rust parametric CAD engine to create bounded hard-surface props and mechanical product assets. Use for Sculta, parametric CAD, STEP/STL/3MF, enclosures, brackets, flanges, or product props."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["sculta", "parametric cad", "step export", "3mf", "stl", "hard surface prop", "enclosure", "bracket", "flange", "mechanical product asset"]
requiredCapabilities: ["3d", "procedural-3d", "product-visualization"]
dependencies: ["engine-routing", "blender", "qa-and-repair"]
defaultEnabled: true
deprecated: false
---
# Sculta optional CAD workflow

## Availability and scope
Sculta is optional and disabled by default in the documented Motion Studio setup. Check both the user's Settings toggle and the chat/MCP capability toggle before using it. Respect configured native-vs-pinned-npx mode and root confinement. Do not install or launch it just because a prompt mentions CAD.

Use Sculta for parametric hard-surface mechanical parts, brackets, enclosures, flanges, product housings and simple CAD props. Use Blender for organic modeling, character work, Grease Pencil, complex simulations, high-end look development and actual Geometry Nodes; use Three.js for runtime WebGL.

## Safe execution
- Verify official binary/package source, exact version and checksum when available. Never use lookalike download sites.
- Use a project-contained root and fixed executable + argument arrays (`shell:false`). Keep generated source and output under the project folder.
- Inspect current CLI/MCP schema; syntax examples are not substitutes for live help.
- Do not pass arbitrary filesystem paths, network URLs or untrusted scripts to the tool.

## CAD workflow
1. Convert the brief into dimensions, units, tolerances, part count, wall thickness, hole patterns, mating surfaces, manufacturing process and output format.
2. Build a small declarative spec. Prefer named parameters and reusable subassemblies.
3. Generate a preview and run lint/inspect. Check watertightness, manifoldness, wall thickness, gaps, intersections, normals, scale and dimensions.
4. Inspect the mesh in Blender or a supported viewer. Check silhouette, proportions and part separations.
5. Export the requested `.glb`, `.step`, `.3mf` or `.stl` only when the current engine supports that exact format. Verify export re-imports and preserves units/orientation/geometry.

## Boundary
A clean CAD mesh does not equal a finished product visualization. Materials, lighting, cameras and motion remain downstream. Do not claim engineering/manufacturing suitability from visual inspection alone; tolerance validation and domain-specific review are required.

## Handoff
Return tool/version, source spec, units, parameter table, lint findings, dimensions, mesh stats, export format, file hash, re-import evidence and engineering limitations.
