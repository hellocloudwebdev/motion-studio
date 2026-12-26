# Installation policy — craft-only stack

## User outcome

When a user downloads Motion Studio and runs the installer, Motion Studio installs its free toolchain, detects the free open-source craft tools (FilmCraft, EffectCraft) and registers their headless MCP servers (plus first-party studio servers) for the supported hosts. There is no account, subscription or activation step: both ship prebuilt installers on their GitHub releases pages and getartcraft.com.

## Automated actions

- Check OS/architecture and Node 24+.
- Install HyperFrames, GSAP, Three.js and FFmpeg/FFprobe through npm and OS package managers.
- Detect the `effectcraft-cli` and `filmcraft-cli` binaries (env override `EFFECTCRAFT_CLI` / `FILMCRAFT_CLI`, then PATH, then known per-user install roots).
- Register local stdio MCP servers for every supported host (Cursor/Claude/Codex/ZCode/DeepSeek adapter configs): `motion-studio`, `effectcraft`, `motion-studio-effectcraft`, `filmcraft`, `motion-studio-filmcraft` (keeping Storytold's official `effectcraft`/`filmcraft` separate from Motion Studio's governed servers).
- Run package doctor and connection preflight.
- Generate a machine-readable install report with installed/detected/needs-user-action/failed states; a failing run writes a failure record with an idempotent-recovery hint.

## User-mediated actions

If either craft CLI is missing:
1. The installer lists the exact release pages (github.com/storytold/effectcraft, github.com/storytold/filmcraft).
2. The user installs the alpha build for their platform (Windows MSI/portable, macOS DMG, Linux AppImage/deb/rpm/tarball) — or builds from source with Rust.
3. Motion Studio re-probes the CLI candidates on the next run (or the user sets the env overrides for portable installs).

Motion Studio does not remove, upgrade or downgrade user-installed craft tools on its own.

## Tool pins

Compatibility entries are recorded in `configs/software-lock.json`:

- EffectCraft: alpha, all platforms, motion graphics/VFX — headless MCP via `effectcraft-cli mcp`.
- FilmCraft: alpha, all platforms, editorial assembly/color/sound/export — headless MCP via `filmcraft-cli mcp`.

The craft tools are clean-room Rust implementations (MIT OR Apache-2.0). Install only from their official releases; alpha status means Motion Studio independently verifies every render with FFprobe and never trusts receipt metadata alone.

## Security defaults

- All MCP servers run locally over stdio; no public network listener.
- Every mutating operation requires a time-bounded, project/run/tool/argument-scoped producer approval.
- No credentials or tokens are needed for the craft tools.
- Mutating operations require a project checkpoint and post-operation readback.
- A green package doctor is not proof of a completed edit/export.

## Uninstall

Uninstall removes only Motion Studio-owned configuration entries and packages. It must not remove FilmCraft, EffectCraft or user projects; removing applications is a normal per-platform uninstall performed by the user.
