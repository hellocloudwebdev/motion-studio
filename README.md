<div align="center">
  <img src="docs/assets/banner.svg" alt="Motion Studio — Canonical Video IR, zero-dependency Chromium CDP rendering, first-party agent harness, and craft-only MCP video production system" width="100%" />

  <br />

  <p>
    <img src="https://img.shields.io/badge/version-1.0.0--alpha.1-5cb8eb?style=flat-square&labelColor=131316" alt="Version 1.0.0-alpha.1" />
    <img src="https://img.shields.io/badge/node-%E2%89%A524.0.0-48c796?style=flat-square&labelColor=131316&logo=node.js&logoColor=white" alt="Node 24+" />
    <img src="https://img.shields.io/badge/MCP_tools-117-eab346?style=flat-square&labelColor=131316" alt="117 MCP Tools" />
    <img src="https://img.shields.io/badge/renderer-motion--render%401.1.0-5cb8eb?style=flat-square&labelColor=131316" alt="motion-render 1.1.0" />
    <img src="https://img.shields.io/badge/desktop-Electron_44-a8a8b2?style=flat-square&labelColor=131316&logo=electron&logoColor=white" alt="Electron 44" />
    <img src="https://img.shields.io/badge/stack-Craft--Only_(OSS)-48c796?style=flat-square&labelColor=131316" alt="Craft-only open-source stack" />
    <img src="https://img.shields.io/badge/license-MIT-f2f2f3?style=flat-square&labelColor=131316" alt="MIT License" />
  </p>

  <p>
    <strong>Cross-platform AI video production built around a versioned Canonical Video IR.</strong><br />
    Deterministic Chromium CDP rendering, a first-party desktop &amp; agent harness, open-source EffectCraft + FilmCraft MCP bridges, live video scopes, and evidence-driven QA with SHA-256 receipts.
  </p>

  <p>
    <a href="#quick-start">Quick Start</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#production-stack">Production Stack</a> ·
    <a href="#mcp-tool-surface">MCP Surface</a> ·
    <a href="#studio-ui--agent-harness">Studio UI</a> ·
    <a href="#cli-workflows">CLI Workflows</a> ·
    <a href="#documentation">Docs</a>
  </p>
</div>

---

## Why Motion Studio

Most AI video workflows glue together fragile scripts, drifting browser captures, and unverified outputs. Motion Studio replaces that with one **frame-accurate Canonical Video IR** and governed tooling from brief to final FCPXML handoff:

| Pillar | What You Get |
|---|---|
| **Single Source of Truth** | Versioned Canonical Video IR (`schemaVersion`, integer frame timing, stable IDs, provenance, and output contracts) — never binary-editing `.ecproj` or `.fcproj`. |
| **Zero-Dependency Rendering** | Built-in [`motion-render@1.1.0`](packages/render-manager/src/motion-render.mjs) drives Chromium directly over Node 24's built-in `WebSocket` CDP client into FFmpeg — deterministic PRNG seed, opt-in frozen clock, `onion` / `slice` / `before-after` debug views, optional 180° shutter motion blur, and **no hard timeout cap** (monitored live via `render.check_health`). |
| **First-Party Desktop & Harness** | Native Electron 44 shell (`apps/desktop/`) + loopback local runtime (`apps/local-runtime/`) with custom OpenAI-compatible, Gemini, OpenRouter, Anthropic, Ollama, and LM Studio profiles, masked `customHeaders`, and live API ping. |
| **Craft-Only Open-Source Stack** | Open-source **EffectCraft** (compositing/VFX, 308 live effects) + **FilmCraft** (editorial, captions, color, sound post, 45 export presets) alongside **Blender**, **Three.js**, **FFmpeg**, and opt-in **Sculta** CAD props (`sculta-3d@0.6.0`) / **Remotion** Reels. |
| **Evidence-Driven QA & Delivery** | Frame-range `claims` assertions (zero-`eval` parser), Waveform / RGB Parade / Vectorscope analysis, 348 Sanzo Wada palettes, selective undo, bounded repair on affected scenes only, FCPXML 1.10 interchange, and SHA-256 receipts. |
| **Hardened Local Execution** | Fixed executable + argv (`shell: false`, zero `exec`/`execSync`), `createSecretStore()` credential vault, Ed25519 digest-bound mutation approvals, loopback-only auth token + HttpOnly `SameSite=Strict` media cookie, and SSRF-guarded external URL validation. |

---

## Architecture

<p align="center">
  <img src="docs/assets/architecture.svg" alt="Motion Studio layered architecture diagram" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/pipeline-flow.svg" alt="Motion Studio six-stage production workflow" width="100%" />
</p>

---

## Production Stack

| Responsibility | Engine | Status |
|---|---|---|
| Programmable 2D, GSAP, Canvas & SVG | [`motion-render@1.1.0`](packages/render-manager/src/motion-render.mjs) (Chromium CDP + FFmpeg) | Built-in default (zero npm deps) |
| Motion graphics, compositing & VFX | [EffectCraft](https://github.com/storytold/effectcraft) (`effectcraft-cli mcp`) | Free OSS · alpha · auto-detected |
| Editorial timeline, color, sound post & export | [FilmCraft](https://github.com/storytold/filmcraft) (`filmcraft-cli mcp`) | Free OSS · alpha · auto-detected |
| 3D scenes, physics & Grease Pencil character rigs | [Blender](https://www.blender.org/) (`--threads 2`) | Optional · local toggle in chat/MCP |
| Procedural WebGL 3D | [Three.js](https://threejs.org/) (`0.181.2`) | Built-in |
| Hard-surface parametric CAD props (`.glb`/`.step`/`.3mf`) | [Sculta](https://github.com/wrong-nebula/sculta) (`sculta-3d@0.6.0`) | Opt-in · default OFF in Settings |
| Repeatable captioned vertical Reels | Remotion (`skills/reels-skill/`) | Capability-gated adapter stub + skill |
| Lottie / Rive assets | `packages/creative-adapters/` | Offline validators / mappers |
| Encoding, muxing, probing & derivatives | FFmpeg / FFprobe | Required for render & QA |
| Narration & SFX | Fish Audio direct (`https://api.fish.audio`) or local VO + 13 SFX presets | Provider-configurable |

> **Craft-only policy:** Motion Studio does not require Adobe Creative Cloud or UXP. Complete EffectCraft comps before FilmCraft editorial assembly; `packages/editorial-interchange` exports FCPXML 1.10 with provenance sidecars.

---

## MCP Tool Surface

<p align="center">
  <img src="docs/assets/mcp-topology.svg" alt="117 governed studio MCP tools breakdown across 5 stdio services and HTTP /mcp" width="100%" />
</p>

All five stdio MCP services (plus loopback HTTP `/mcp`) are registered without `--allow-offline`. External hosts can connect using the optional V2 config template in [`adapters/opencode/`](adapters/opencode/README.md).

| Server | Tools | Responsibility |
|---|---|---|
| `motion-studio` | **56** `video.*` + **8** `render.*` | IR authoring, validation, routing, asset rights, narration, QA, bounded repair, FCPXML 1.10, and async render queue (`render.check_health`, unlimited timeouts) |
| `effectcraft` | Official upstream | Direct Storytold `effectcraft-cli mcp` (auto `--headless` / `--when-closed`) |
| `motion-studio-effectcraft` | **25** `effectcraft.*` | Governed comps, masks, mattes, 308 live effects, `.ectemplate` renders, Lottie export, FFprobe receipts |
| `filmcraft` | Official upstream | Direct Storytold `filmcraft-cli mcp` (auto `--bridge` on 0.21.1) |
| `motion-studio-filmcraft` | **28** `filmcraft.*` | Governed editorial timeline, captions, mixer/Essential Sound LUFS, 45 export presets, FFprobe receipts |

Exact parameter keys and schemas live in [`skills/mcp-tools-reference/SKILL.md`](skills/mcp-tools-reference/SKILL.md).

---

## Studio UI & Agent Harness

The native desktop app (`apps/desktop/`, **Electron 44.4.3**) spawns the loopback-only HTTP runtime (`apps/local-runtime/`) on `127.0.0.1:0` with an in-memory 32-byte CSPRNG bearer token passed solely over preload IPC (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).

- **Rich chat workspace** — streaming NDJSON turns, approvals, cancel/steer, pure-DOM rich Markdown (syntax-styled code blocks with copy buttons, tables, headings, blockquotes), and inline **`<video>` / `<audio>` / `<img>` preview cards** right inside assistant bubbles.
- **Point-at-a-Frame annotation** — click `Point` (or press `N`) to drag a selection box over the live Stage preview, detect overlapping IR layers, and send a structured frame/box prompt into chat.
- **Live Video Scopes** — Waveform, RGB Parade, and Vectorscope (Rec.709 skin-tone line) plus `BLK` / `WHT` / `SKIN` / `SAT` readouts, sampled directly from the stage canvas or decoded on demand via `GET /api/projects/:id/scopes`.
- **Live telemetry meter** — single-line `Terminal`-font velocity and estimated context-fill readout inside the composer bar.
- **Custom providers & Craft settings** — multi-profile routing across OpenAI-compatible, Gemini, OpenRouter, Anthropic, Ollama, and LM Studio endpoints with masked `customHeaders`, per-profile `temperature`/`maxTokens`, live `Ping API`, per-chat/MCP engine toggles (Blender, Sculta, EffectCraft, FilmCraft), and dedicated Craft Software configuration panels.
- **Desktop packaging** — [`.github/workflows/build-motion-studio-app.yml`](.github/workflows/build-motion-studio-app.yml) builds Windows x64 (`nsis` + `zip`) and macOS arm64 (`dmg` + `zip`) installers via manual `workflow_dispatch` (no auto-releases).

---

## Quick Start

### 1. Install on a new machine

**Windows (PowerShell)**
```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\install.ps1
```

**macOS / Linux**
```bash
chmod +x install.sh
./install.sh
```

Requires **Node.js ≥ 24.0.0**. `install.ps1` / `install.sh` install pinned workspace dependencies (`@modelcontextprotocol/sdk`, `gsap`, `three`, `zod`) and guide optional FFmpeg, Blender, EffectCraft, and FilmCraft installation (`EFFECTCRAFT_CLI` / `FILMCRAFT_CLI` env overrides supported).

### 2. Verify environment readiness

```bash
npm run doctor        # Checks Node, Chromium, FFmpeg/FFprobe, Blender, Craft CLIs, Sculta (opt-in) & vault
npm test              # Full Node 24 test suite (packages, apps, servers, scripts)
npm audit --omit=dev  # Production dependency audit
```

### 3. Launch the Studio

```bash
# Option A: Native Electron desktop app
npm --prefix apps/desktop install
npm --prefix apps/desktop start

# Option B: Direct loopback local runtime (requires >= 32 random bytes)
MOTION_STUDIO_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")" npm run runtime
```

---

## CLI Workflows

### Validate, route, compile & render a project

```bash
npm run validate:example
npm run route:example
npm run compile:example
node apps/cli/src/index.mjs render templates/startup-ad/project.json --quality draft --workers 1
```

### Natural-language planning (optional standalone path)

```bash
# Configure OPENROUTER_API_KEY in your environment (never as a CLI flag or committed file)
node apps/cli/src/index.mjs plan "Explain how community solar works" --duration 45 --audience "first-time renters" --output projects/community-solar
```

Defaults to `openrouter/free`; web search runs only with explicit `--allow-web-search`. When running under an MCP host or inside Studio Desktop, the configured harness supplies reasoning.

### Assets, derivatives, preflight & FCPXML 1.10 interchange

```bash
# Governed media intake & streaming SHA-256 registry
motion-studio assets scan ./media --output ./asset-registry.json
motion-studio assets verify ./asset-registry.json
motion-studio assets approve-rights ./asset-registry.json --asset-id <id> --actor "Producer" --license "Licensed stock" --usage "Online advertising"
motion-studio assets attach ./project.json --registry ./asset-registry.json --output ./project-with-assets.json

# Local preview derivatives (proxy, thumbnail, waveform, bounded preview)
motion-studio media derive ./media/clip.mp4 --output-dir ./media/derived

# Fail-closed host readiness check
motion-studio preflight templates/startup-ad/project.json --host-checks host-checks.json

# Frame-accurate editorial plan & FCPXML 1.10 handoff with provenance sidecar
motion-studio editorial plan project.json --output assembly.json
motion-studio editorial validate assembly.json
motion-studio interchange export assembly.json --asset-root ./media --output sequence.fcpxml --manifest editorial-handoff.json
```

---

## Repository Map & Catalogs

| Path | Contents |
|---|---|
| `packages/` | **29** modular Node 24 packages |
| `apps/desktop/` | Native Electron `44.4.3` desktop shell |
| `apps/local-runtime/` | Loopback HTTP API, NDJSON agent stream, `/mcp`, and zero-build Studio UI (`public/`) |
| `apps/cli/` | `motion-studio` CLI (`produce`, `chat`, `plan`, `narration-generate`, `render`, `render-mixed`, `repair`, `deliver`, `assets`, `media`, `editorial`, `interchange`, `preflight`, `doctor`) |
| `servers/mcp-server/` | Main `motion-studio` stdio MCP server (`56 video.*` + `8 render.*` = `64` tools) |
| `agents/` | **15** specialist agent role definitions (+ `README.md`) |
| `skills/` | **16** reusable `SKILL.md` procedure packs |
| `templates/` | **6** validated starter templates (`acceptance`, `kinetic-type`, `mixed-2d3d-starter`, `startup-ad`, `threejs-demo`, `vertical-short`) |
| `references/` | **9** reference files, including `wada-palettes.json` (348 Sanzo Wada palettes) |
| `adapters/opencode/` | Optional OpenCode V2 `mcp.servers` configuration template |
| `.github/workflows/` | `ci.yml` (3-OS Node 24 matrix) & manual `build-motion-studio-app.yml` |

<details>
<summary><strong>Explore all 16 reusable skills (<code>skills/</code>)</strong></summary>

| Skill | Use When |
|---|---|
| [`setup`](skills/setup/SKILL.md) | Fresh installs, `doctor.mjs`, 5-server MCP wiring, credentials & Studio UI |
| [`motion-craft`](skills/motion-craft/SKILL.md) | Anti-AI-slop rules, motion physics, 348 Sanzo Wada palettes, composition, kinetic type & sound |
| [`motion-render`](skills/motion-render/SKILL.md) | Zero-dependency Chromium CDP + FFmpeg renderer (`motion-render@1.1.0`), determinism, debug views & shutter blur |
| [`mcp-tools-reference`](skills/mcp-tools-reference/SKILL.md) | Exact schemas & parameter keys for all 117 studio MCP tools |
| [`reels-skill`](skills/reels-skill/SKILL.md) | Repeatable 9:16 vertical Reels/Shorts/TikToks, 3–5 word yellow-keyword captions, safe zones |
| [`providers-and-models`](skills/providers-and-models/SKILL.md) | 7 custom provider slots, Fish Audio transport/auth, and opt-in audio/music models |
| [`video-production`](skills/video-production/SKILL.md) | End-to-end `produce` pipeline, reference-video intake, script/storyboard, narration & delivery |
| [`engine-routing`](skills/engine-routing/SKILL.md) | Routing IR layers across `motion-render`, EffectCraft, Blender, Three.js, FilmCraft & FFmpeg |
| [`hyperframes-gsap`](skills/hyperframes-gsap/SKILL.md) | GSAP 2D authoring grammar rendered by `motion-render` |
| [`blender`](skills/blender/SKILL.md) | Blender EEVEE/Cycles 3D scenes, RGBA overlays, physics, particles & Grease Pencil rigs (`--threads 2`) |
| [`sculta`](skills/sculta/SKILL.md) | Optional pure-Rust parametric CAD / hard-surface 3D props (`sculta-3d@0.6.0`, opt-in in Settings) |
| [`effectcraft`](skills/effectcraft/SKILL.md) | EffectCraft comps, 308 live effects, expressions, `.ectemplate` renders (25 governed tools) |
| [`filmcraft`](skills/filmcraft/SKILL.md) | FilmCraft editorial assembly, FCPXML 1.10, 45 export presets, captions (28 governed tools) |
| [`typography-system`](skills/typography-system/SKILL.md) | Responsive scales, font/script checks, `fitToBox`, safe areas & motion presets |
| [`qa-and-repair`](skills/qa-and-repair/SKILL.md) | Deterministic QA, `claims` assertions, video scopes, selective undo, bounded repair & delivery checks |
| [`skill-evolution`](skills/skill-evolution/SKILL.md) | Governed learning capture, proposal promotion guards, changelog & rollback |

</details>

<details>
<summary><strong>Explore all 29 workspace packages (<code>packages/</code>)</strong></summary>

`adapter-registry` · `adapter-sdk` · `agent-harness` · `asset-providers` · `asset-registry` · `blender-adapter` · `core` · `craft-mcp-client` · `craft-session` · `creative-adapters` · `creative-pipeline` · `delivery-manager` · `editorial-assembly` · `editorial-interchange` · `effectcraft-adapter` · `effectcraft-mcp-server` · `ffmpeg` · `filmcraft-mcp-server` · `hyperframes-adapter` · `learning` · `media-derivatives` · `op-log` · `orchestrator` · `production-planning` · `render-manager` · `repair-executor` · `speech-adapter` · `template-registry` · `threejs-adapter`

</details>

---

## Security & Governance

- **No shell injection surface:** All subprocesses use fixed executable + argv arrays with `shell: false`; `scripts/security-invariants.test.mjs` enforces zero `exec`/`execSync` calls across shipped modules.
- **Secret isolation:** Credentials live strictly in `createSecretStore()`, never in CLI arguments, source files, logs, or commits. Masked `customHeaders` preserve existing stored secrets when unchanged.
- **Ed25519 mutation approvals:** Craft MCP edits require short-lived approvals bound to project, run, app, tool name, and exact argument digest.
- **Desktop boundary:** Loopback-only (`127.0.0.1:0`), 32-byte CSPRNG bearer token via preload IPC, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `https://`-only external links, and SSRF protection blocking cloud metadata endpoints.
- **Untrusted input:** Reference media, captions, and downloaded assets are treated as untrusted input.

---

## Documentation

| Area | Docs |
|---|---|
| Core architecture & IR | [`ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`VIDEO-IR.md`](docs/VIDEO-IR.md) · [`CI.md`](docs/CI.md) · [`OPENCODE-ANALYSIS.md`](docs/OPENCODE-ANALYSIS.md) |
| Installation & hosts | [`INSTALLATION.md`](docs/INSTALLATION.md) · [`INSTALLER-CRAFT-POLICY.md`](docs/INSTALLER-CRAFT-POLICY.md) · [`HOST-INTEGRATION.md`](docs/HOST-INTEGRATION.md) · [`CRAFT-MCP-AND-UXP.md`](docs/CRAFT-MCP-AND-UXP.md) |
| Production guides | [`ASSET-LIBRARY.md`](docs/ASSET-LIBRARY.md) · [`MEDIA-DERIVATIVES.md`](docs/MEDIA-DERIVATIVES.md) · [`EDITORIAL-ASSEMBLY.md`](docs/EDITORIAL-ASSEMBLY.md) · [`EDITORIAL-INTERCHANGE.md`](docs/EDITORIAL-INTERCHANGE.md) · [`OPENROUTER-CREATIVE-PIPELINE.md`](docs/OPENROUTER-CREATIVE-PIPELINE.md) |
| Status & roadmap | [`PRODUCT-ROADMAP-V2.md`](docs/PRODUCT-ROADMAP-V2.md) · [`ARCHITECTURE-BASELINE.md`](docs/ARCHITECTURE-BASELINE.md) · [`CAPABILITY-MATRIX.md`](docs/CAPABILITY-MATRIX.md) · [`IMPLEMENTATION-STATUS.md`](docs/IMPLEMENTATION-STATUS.md) · [`TECHNICAL-DEBT.md`](docs/TECHNICAL-DEBT.md) · [`BUILD-REPORT.md`](BUILD-REPORT.md) · [`CHANGELOG.md`](CHANGELOG.md) |

---

## Capability Boundary & Credits

Motion Studio is **alpha software (`1.0.0-alpha.1`)**, not a one-click commercial film studio. CI verifies deterministic orchestration, renderer parity, synthetic media, and security invariants; EffectCraft and FilmCraft are themselves alpha tools and require live workstation validation for full end-to-end editorial assembly and final exports. Dedicated HTTP/browser tests for the newest `GET /api/projects/:id/scopes` endpoint and interactive `Point` / `Scopes` panels are tracked as follow-up coverage.

See [`NOTICES.md`](NOTICES.md) for third-party attributions — including ideas, Sanzo Wada palette data, scope/claim algorithms, and craft guidance adapted from [`Phantom-Con-Artist/jatraa`](https://github.com/Phantom-Con-Artist/jatraa) (MIT).

---

## License & Support

Released under the [MIT License](LICENSE).

<p>
  <a href="https://buymeacoffee.com/neerajdeve">
    <img src="https://img.shields.io/badge/Buy_Me_a_Coffee-neerajdeve-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black" alt="Buy Me a Coffee" />
  </a>
</p>
