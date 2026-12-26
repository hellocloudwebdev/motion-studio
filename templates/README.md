# Motion Studio Templates

Validated Canonical Video IR starter projects (`schemaVersion: 1.0.0`, integer frame timing). Replace sample copy, brand tokens, and placeholder assets before production delivery.

| Template | Path | Format | Duration | Engines |
|----------|------|--------|----------|---------|
| Startup Ad | [`startup-ad/project.json`](startup-ad/project.json) | `1920×1080` (16:9, `30 fps`) | `24 s` (`720 f`) | HyperFrames |
| Kinetic Type | [`kinetic-type/project.json`](kinetic-type/project.json) | `1280×720` (16:9, `30 fps`) | `4 s` (`120 f`) | HyperFrames |
| Vertical Short | [`vertical-short/project.json`](vertical-short/project.json) | `1080×1920` (9:16, `30 fps`) | `6 s` (`180 f`) | HyperFrames |
| Mixed 2D/3D Starter | [`mixed-2d3d-starter/project.json`](mixed-2d3d-starter/project.json) | `1920×1080` (16:9, `30 fps`) | `8 s` (`240 f`) | HyperFrames, Blender, EffectCraft |
| Three.js Demo | [`threejs-demo/project.json`](threejs-demo/project.json) | WebGL 3D sample | See fixture | Three.js |
| Narrated Explainer | [`acceptance/narrated-explainer/project.json`](acceptance/narrated-explainer/project.json) | Narrated explainer fixture | See fixture | HyperFrames + audio |

## Validate & Run
```bash
node apps/cli/src/index.mjs validate templates/vertical-short/project.json
node apps/cli/src/index.mjs route templates/mixed-2d3d-starter/project.json
node apps/cli/src/index.mjs render templates/kinetic-type/project.json --quality draft --workers 1
```
