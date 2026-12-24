# HyperFrames + GSAP Renderer Capability Matrix (M1.2)

Motion Studio uses **HyperFrames + GSAP** as its primary programmable 2D renderer. Unsupported constructs never fail silently: they either throw (fail closed) or emit a structured compile warning that blocks production readiness.

## Supported layer kinds

| Layer kind | Status | Notes |
|---|---|---|
| `text` | Supported | Font fallback stack (`"<family>", "Segoe UI", Arial, sans-serif`), `role: "subtitle"` / `"lower-third"`, safe-area warnings, optional `fitToBox` (`minSizePx` floor, default `18`), optional `checkFonts` warnings via `checkFontAvailability`. |
| `shape` | Supported | Solid colors, borders, box shadows, linear & radial gradients (sanitized allowlist). |
| `image` | Supported | Workspace-contained local assets copied into `assets/`; external HTTP(S) URLs emit `EXTERNAL_ASSET` blocker warning. |
| `video` | Supported | Workspace-contained muted inline clips (`data-has-audio="false"`); audio is mixed authoritatively by FFmpeg post-production. |
| `audio` | Supported | Workspace-contained `<audio>` cues for browser preview; final master audio uses FFmpeg `finalizeMedia` / `assembleScenes`. |
| `chart` | Supported | Deterministic inline SVG generated from structured data: `bar`, `line`, `area`, `donut` (1–100 points, escaped XML, sanitized hex colors, dense x-axis label stride >12 points). Supports `content.audioEnvelope` frame-bound audio-reactive binding. |
| `composite` | Supported | Nested group wrapper containing `children` layers with group opacity/transform/clip masking and optional `motion.staggerFrames`. |
| `3d`, `camera`, `light`, `effect`, `particle`, `other` | Unsupported in HyperFrames | Emit `UNSUPPORTED_LAYER_KIND` (or `NON_HYPERFRAMES_LAYER` when routed via `engineHint` to Blender, Three.js, or EffectCraft). |

## Motion & 2D camera

- **Entrance presets:** `none`, `fade`, `fade-up` / `slide-up`, `slide-left`, `slide-right`, `zoom`, `rotate`, bounded scene-duration `float`.
- **Exit presets (`motion.exit`):** `fade`, `fade-down`, `slide-left`, `slide-right`, `zoom` (timed deterministically to end on the clip boundary).
- **Explicit keyframes (`motion.keyframes`):** integer-frame `{ frame, x, y, scale, rotation, opacity, easing }` entries converted to rational seconds and played on the paused GSAP timeline.
- **Easing allowlist:** `none`, `power1.out`, `power2.out`, `power3.out`, `power4.out`, `back.out(1.7)`, `sine.out`, `sine.inOut`, `circ.out`.
- **Scene 2D camera (`scene.camera.movement`):** `push-in`, `pull-out`, `pan-left`, `pan-right`, `zoom` applied to the `.ms-camera` wrapper inside scene compositions (and root HTML for single-scene renders). `orbit` is reserved for 3D engines (Blender/Three.js).

## Masks, effects & sanitization

- `style.clipPath`: allowlisted `inset(...)`, `circle(...)`, and `ellipse(...)` expressions only.
- `style.filter`: allowlisted `blur(Npx)`, `brightness(...)`, `contrast(...)`, `saturate(...)`, and `grayscale(...)` functions only.
- `style.gradient`: `linear-gradient` (default) or `type: "radial"`, capped at 4 sanitized colors.
- Arbitrary raw SVG markup, CSS `url(...)`, script injection, and path-escaping URIs are rejected or stripped.

## Explicit limits & failure behavior

- **No raw HTML/SVG injection:** All text, labels, titles, and attributes are XML/HTML-escaped; chart SVG is generated exclusively from structured data.
- **No silent missing assets:** `allowMissingAssetsAsPlaceholders: false` throws immediately; placeholder mode emits `ASSET_FILE_MISSING` / `ASSET_REFERENCE_MISSING` blocking warnings.
- **Lineage & cache key:** `render-manifest.json` records `projectId`, `projectRevision`, `projectIrSha256`, and `compileFingerprint` for deterministic cache invalidation across rebuilds.
- **Local concurrency:** Render workers default to `1` (`workerPolicy.defaultWorkers: 1`). Complex VFX/compositing, masks beyond basic CSS `clip-path`, track mattes, and expression rigs belong in **EffectCraft**; 3D belongs in **Blender** or **Three.js**.
