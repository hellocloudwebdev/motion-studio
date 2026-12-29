# Motion Studio — User Guide

## Starting Locally
- **Desktop app:** `npm --prefix apps/desktop start`
- **Environment check:** `node scripts/doctor.mjs`
- **CLI quick workflows:** `produce`, `chat`, `narration-generate`, `render`, `render-mixed`, `repair`, `deliver`, `doctor`.

## Core Studio Workflows
1. **Projects & IR Editor:** Create/open a project using Canonical Video IR. Use the Visual Editor to position layers, keyframe properties, edit Bezier easing curves, apply effects (including GLSL finishing previews), configure `Split Text`, variable font `wght`, procedural cloners, 3D PBR `metalness`/`roughness`/`shaderPreset`, and scene `Depth of Field`.
2. **AI Workspace:** Select provider and agent profile, attach context, search history, edit/regenerate messages, and apply/reject/revert transactional IR patch proposals.
3. **Export & Render Queue:** Click **Render Queue** in the top header to queue `draft`/`standard`/`high`/`delivery` jobs (`concurrency=1` default), inspect live logs, cancel or retry failed/interrupted jobs, and prune the SHA-256 render cache.
4. **Settings (Integrations, Skills, Profiles, Providers):** Enable/disable adapters and skills across `global` / `project` / `thread` scopes. API keys stay strictly inside `createSecretStore()`.
5. **Backups:** Use `createProjectBackup` / `listProjectBackups` / `restoreProjectBackup` (`packages/core/src/project-backup.mjs`) for SHA-256 verified snapshot recovery.
