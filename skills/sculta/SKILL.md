---
name: sculta
description: Optional pure-Rust parametric 3D CAD & hard-surface prop generator (sculta-3d). Use when an agent needs fast, checked .glb/.step/.3mf/.stl mechanical parts, gadgets, enclosures, or product props without GPU or headless Blender.
---

# Sculta — Optional Parametric 3D CAD Prop Generator

`sculta` (`wrong-nebula/sculta`, MIT, pinned default `sculta-3d@0.6.0`) is an **optional, opt-in** pure-Rust/WASM 3D modeling engine. It complements **Blender** and **Three.js** — it does **not** replace them.

## When to Use Sculta vs Blender vs Three.js
| Task | Use |
|---|---|
| Hard-surface mechanical parts, flanges, brackets, gadgets, bottles, product enclosures, packaging (`.glb` / `.step` / `.3mf` / `.stl`) | **Sculta** (tiny, zero GPU, named edge selection like `top_rim`, 3.5× fewer tokens than `bpy`) |
| Grease Pencil 2D cartoon rigs, organic sculpting, cloth/fluid sims, Geometry Nodes, Cycles cinematic look-dev | **Blender `5.3.1`** (`--threads 2`) |
| Interactive WebGL shaders, seeded particle clouds, `.glb` camera flythroughs, alpha PNG sequences | **Three.js** (`motion-render`) |
| 2D kinetic typography, charts, HTML/Canvas Reels | **`motion-render@1.1.0`** |

## Prerequisites & User Settings Gate
Sculta is **disabled by default**. Before running Sculta:
1. Check **Settings → Craft Software → Sculta** (`GET /api/craft/settings` → `settings.sculta.enabled === true`) and confirm the **Sculta** chat/MCP toggle is ON.
2. Respect the user's configured mode (`npx` pinned to `sculta-3d@0.6.0` or local native `binary`), `--root` confinement folder, `defaultFormat`, `defaultRenderSize`, and `autoLint`.
3. If disabled, **do not bypass the setting** — inform the user to enable **Sculta** in **Settings → Craft Software** (or fall back to Blender/Three.js if allowed).

> **Supply-chain rule:** Only install/use official **GitHub Releases** (`wrong-nebula/sculta`) or npm **`sculta-3d`**. Never use unofficial lookalike sites such as `sculta.cc`. Always pass `--root <projectRoot>` to `sculta-mcp`.

## Quick Pipe Syntax Example
```text
flange = box(4, 2, 0.4)
  | mat("steel", color=(0.55, 0.68, 0.85), metallic=0.9)
  | cut(cyl(0.5, 1))
  | cut(cyl(0.25, 1), at=[(-1.4,-0.5,0), (-1.4,0.5,0), (1.4,-0.5,0), (1.4,0.5,0)])
```
CLI commands (use pinned `npx -y sculta-3d@0.6.0` or native `sculta`):
- `sculta spec` — one-page language reference
- `sculta eval --out part.glb --render part.png part.sculta` — build, check & preview (`--scene` exports multi-part scripts together)
- `sculta lint part.sculta` — detect thin walls, gaps, and overlaps
- `sculta draw --out part.svg part.sculta` — dimensioned technical drawing
- `sculta inspect part.glb` — measure existing mesh

## Integration Helper & Handoff
Use `resolveScultaCommand()`, `buildScultaMcpInvocation()`, and `runScultaEval()` from `packages/craft-mcp-client/src/sculta.mjs` (`shell: false`, `--root`-confined, path-traversal-guarded, timeout `0` = unlimited). Import the generated `.glb` directly as a Canonical Video IR `model` asset inside **Three.js** or **Blender** scenes.
