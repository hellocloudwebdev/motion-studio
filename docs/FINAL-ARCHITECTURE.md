# Motion Studio — Final Architecture (Phases 0–15)

> **Product:** Motion Studio `v1.0.0-alpha.1` · **Branch:** `feat/live-craft-studio-phase1` · **Updated:** 2026-12-29

## System Overview
Motion Studio is a local-first, AI-native motion graphics and video production platform built on **Electron 44**, **Node.js 24+**, **HyperFrames 0.8.86**, **GSAP 3.14.2**, **Three.js**, **Blender 5.x**, **EffectCraft**, **FilmCraft**, **FFmpeg**, and **MCP**.

```mermaid
flowchart TB
  UI["Studio UI / Visual Editor / AI Workspace / Render Queue"] --> RT["apps/local-runtime (127.0.0.1 Bearer Auth)"]
  EXT["External Agents (Claude Code / Codex)"] --> MCP["servers/mcp-server + HTTP /mcp + Governance"]
  RT --> CORE["packages/core (Canonical Video IR, Contracts, QA, Backups)"]
  MCP --> CORE
  RT --> HARN["packages/agent-harness (Skills Registry, Profiles, Patch Proposals)"]
  RT --> RM["packages/render-manager (Persistent Job Queue, Asset Cache)"]
  CORE --> AD["Render & Creative Adapters"]
  AD --> HF["HyperFrames + GSAP (Split Text, Var Fonts, Motion Paths, SVG, Cloners)"]
  AD --> THREE["Three.js (GLSL Finishing, PBR, DepthTexture DoF, 3D Cloners)"]
  AD --> BL["Blender 5.x (EEVEE, Cycles, Geo Nodes Recipes, PBR Presets)"]
  AD --> EC["EffectCraft + FilmCraft (Craft MCP, FCPXML 1.10)"]
  AD --> EXTAD["creative-adapters (Lottie, PixiJS, Rive, optional Remotion)"]
```

## Core Invariants
- **Single source of truth:** Canonical Video IR (`schemaVersion: "1.0.0"`) with integer-frame timing, rational `frameRate`, monotonic revisions, CAS writes, and SHA-256 provenance.
- **Process & execution safety:** Fixed executable + argv (`shell: false`; zero `exec`/`execSync`), no arbitrary untrusted Python/JS execution.
- **Local-first security:** Loopback `127.0.0.1` binding, Bearer auth, `createSecretStore()`, SHA-256 hashed scoped MCP tokens (`timingSafeEqual`), Ed25519 approval keys for Craft mutations, local render concurrency `1`, Blender `--threads 2`.
- **Modular runtime extensions:** Phase 5 (`platform-routes.mjs`), Phase 7 (`phase7-routes.mjs`), Phase 9 (`render-jobs-routes.mjs`), and Phase 12 (`mcp-ecosystem-routes.mjs`).
