# Motion Studio Desktop — Package Notes (Windows & macOS)

This package combines the native Rust/Rune **Motion Studio Desktop** app (customized OpenCode v2.6.7 fork, MIT License) with the matching **updated `motion-studio/` repository** and `motion-studio-kit/`.

## Contents
- **Windows x64 (`MotionStudioDesktop-<version>-windows-x64.zip`):**
  - `Motion Studio Desktop.exe` (native GPU desktop client with embedded `motion-studio` plugin)
  - `icon.ico`
  - `Install-MotionStudioDesktop.ps1` (user-local install into `%LOCALAPPDATA%\MotionStudioDesktop` + shortcuts, no admin needed)
  - `motion-studio/` (updated Motion Studio core repo, clean tracked files only — no `.env.local` or secrets)
  - `motion-studio-kit/` (OpenCode V2 `opencode.jsonc`, 15 agent role files, 9 skills, setup guide)
  - `OPENCODE-LICENSE`, `THIRD_PARTY_NOTICES.md`
- **macOS arm64 (`MotionStudioDesktop-<version>-macos-arm64.dmg` and `.zip`):**
  - `Motion Studio Desktop.app` (ad-hoc signed native app bundle with embedded `motion-studio` plugin)
  - `Contents/Resources/motion-studio/` (updated Motion Studio core repo)
  - `Contents/Resources/motion-studio-kit/` (OpenCode V2 `opencode.jsonc`, 15 agents, 9 skills, setup guide)

## First Launch
- **Windows:** Extract the `.zip` and either run `Motion Studio Desktop.exe` directly or run `Install-MotionStudioDesktop.ps1` (pass `-SetupCore` to also run `motion-studio\install.ps1`). Note: this build is unsigned, so SmartScreen may show **More info → Run anyway**.
- **macOS:** Drag `Motion Studio Desktop.app` to `/Applications`. Because this build is ad-hoc signed (no Apple Developer ID notarization yet), clear quarantine once if Gatekeeper blocks it:
  ```sh
  xattr -dr com.apple.quarantine "/Applications/Motion Studio Desktop.app"
  ```

## Connect Motion Studio MCP Servers
Inside the Desktop app, type `/motion` to open the built-in **Motion Studio** panel (run doctor, check local runtime health, copy OpenCode V2 `mcp.servers` JSON), or follow `motion-studio-kit/MOTION-STUDIO-SETUP.md`.
