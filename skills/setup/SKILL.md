---
name: setup
description: "Install, diagnose, configure, and validate the Motion Studio local development and production environment, including Node, FFmpeg, Blender, Chromium, EffectCraft, FilmCraft, MCP servers, OpenCode, and provider settings. Use for setup, doctor, install, environment, or MCP connection issues."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["setup", "install motion studio", "doctor", "environment issue", "mcp setup", "configure mcp", "chromium install", "ffmpeg setup", "blender not detected", "craft software settings"]
requiredCapabilities: ["planning"]
dependencies: ["mcp-tools-reference"]
defaultEnabled: true
deprecated: false
---
# Motion Studio setup and diagnostics

## Before changing anything
Read the current `VERSION`, `AGENTS.md`, installation docs, host integration docs and change log. Inspect OS, architecture, Node version, package manager, project root, user data/config paths and current running services. Back up user configuration before changes.

## Preflight
Run the repository's doctor and inspect its structured output. Verify separately: Node (currently documented Node 24+), package install state, FFmpeg and FFprobe (including required filters/codecs), Chromium executable, Blender version and thread policy, EffectCraft CLI, FilmCraft CLI, Sculta opt-in state, MCP configuration, OpenCode host config, provider readiness and credential presence. Never read/print secret values.

## Install and configure
- Use repository-maintained install scripts and pinned dependencies. Review install actions before executing; do not bypass OS/package-manager prompts.
- Do not auto-install optional voices, music models, paid providers or optional CAD tools. Ask for explicit approval first.
- Configure local MCP servers from the current repo's generated/maintained config. Use exact current server IDs, commands and transport. Keep disabled tools disabled.
- Keep provider secrets in the application secret store or environment variables only. Do not place secrets in `providers.json`, CLI flags, project IR or source control.
- Keep remote services disabled unless the user requests and configures them; loopback HTTP needs authenticated local access.

## Health verification
A successful package installation does not prove an engine works. Run capability-specific probes: FFmpeg encode/probe smoke; Chromium CDP handshake and deterministic tiny render; Blender version/engine check and tiny render; Craft CLI live tool/catalog inspection; MCP list-tools and safe read-only test; provider ping with masked result.

## Tests
Run the relevant package test suite, full `npm test`, scripts tests, security invariants and production dependency audit as documented by the current repository. Report exact commands, exit codes and skipped tests. Do not claim tests passed if not run or if toolchain prerequisites caused skips.

## Troubleshooting
For failed service/tool: capture redacted diagnostics, exact executable/version, command/args without secrets, error line, platform and reproduction steps. Avoid deleting caches/config or reinstalling before diagnosis. Preserve user project data.

## Completion report
Separate installed, detected, actively verified, unavailable, skipped optional and warning items. State backup location and changed paths. Give rollback steps and list outstanding blockers.
