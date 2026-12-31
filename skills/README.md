# Motion Studio Skills

Provider-neutral procedures loaded by specialist agents and external MCP clients as needed. Each skill lives in its own directory with a `SKILL.md` frontmatter header (**16** active skills).

| Skill | Use When |
|-------|----------|
| [`setup`](setup/SKILL.md) | Fresh installs, `doctor.mjs`, 5-server MCP wiring, OpenCode V2, credentials & Studio UI |
| [`motion-craft`](motion-craft/SKILL.md) | Anti-AI-slop rules (Tier 0/1 bans), motion physics, 348 Sanzo Wada palettes, composition, kinetic type & sound craft |
| [`motion-render`](motion-render/SKILL.md) | Zero-dependency Chromium CDP + FFmpeg renderer (`motion-render@1.1.0`), deterministic seed/clock, debug views, claims, scopes & 180° shutter blur |
| [`mcp-tools-reference`](mcp-tools-reference/SKILL.md) | Exact schemas & parameter keys for all 117 studio MCP tools (`56 video.*`, `8 render.*`, `25 effectcraft.*`, `28 filmcraft.*`) |
| [`reels-skill`](reels-skill/SKILL.md) | Repeatable 9:16 vertical Reels/Shorts/TikToks, 3–5 word yellow-keyword captions, safe zones, Remotion or HTML5 Canvas |
| [`providers-and-models`](providers-and-models/SKILL.md) | Configuring 7 custom provider slots, Fish Audio transport/auth, and opt-in audio/music models |
| [`video-production`](video-production/SKILL.md) | End-to-end `produce` pipeline, reference-video intake, script/storyboard, narration & delivery |
| [`engine-routing`](engine-routing/SKILL.md) | Routing IR layers across `motion-render`, EffectCraft, Blender, Three.js, FilmCraft & FFmpeg |
| [`hyperframes-gsap`](hyperframes-gsap/SKILL.md) | GSAP 2D authoring grammar (`composite` groups, charts, reusable components, `useCache`) rendered by `motion-render` |
| [`blender`](blender/SKILL.md) | Blender EEVEE/Cycles 3D scenes, RGBA overlays, rigid-body physics, particles & Grease Pencil rigs (`--threads 2`) |
| [`sculta`](sculta/SKILL.md) | Optional pure-Rust parametric CAD / hard-surface 3D prop generator (`sculta-3d@0.6.0` → `.glb`/`.step`/`.3mf`, opt-in in Settings) |
| [`effectcraft`](effectcraft/SKILL.md) | EffectCraft comps, 308 live effects, expressions, `.ectemplate` renders, 25 governed MCP tools |
| [`filmcraft`](filmcraft/SKILL.md) | FilmCraft editorial assembly, FCPXML 1.10, 45 export presets, captions, 28 governed MCP tools |
| [`typography-system`](typography-system/SKILL.md) | Responsive scales, font/script checks, `fitToBox`, safe areas, motion presets |
| [`qa-and-repair`](qa-and-repair/SKILL.md) | Deterministic QA, `claims` assertions, video scopes, selective undo, advisory critics, bounded repair & delivery comparison |
| [`skill-evolution`](skill-evolution/SKILL.md) | Governed learning capture, proposal promotion guards (`HIGH_RISK_KINDS`), changelog & rollback |

Keep edits concise, evidence-grounded, versioned, and evaluated before promotion. Never silently change permissions, secrets, dependencies, or executable scripts.
