# Motion Studio Desktop — Package Notes (Windows & macOS)

This package combines the native Rust/Rune **Motion Studio Desktop** app (customized OpenCode v2.6.7 fork, MIT License) with the matching **updated `motion-studio/` repository** and `motion-studio-kit/`.

## Contents
- **Windows x64 (`MotionStudioDesktop-<version>-windows-x64-setup.exe` single-click installer + portable `.zip`):**
  - `setup.exe` installs `Motion Studio Desktop` per-user (no admin required), registers Start Menu/Desktop shortcuts, Apps & features entry, `motionstudio://` URL scheme, and notification icon, and unpacks the bundled `motion-studio/` repo (`505` tracked files) + `motion-studio-kit/` + licenses.
  - Portable `.zip` includes `opencode-desktop.exe`, `icon.ico`, `Install-MotionStudioDesktop.ps1`, `motion-studio/`, `motion-studio-kit/`, `OPENCODE-LICENSE`, and `THIRD_PARTY_NOTICES.md`.
- **macOS arm64 (`MotionStudioDesktop-<version>-macos-arm64.dmg` and `.zip`):**
  - `Motion Studio Desktop.app` (ad-hoc signed native app bundle with embedded `motion-studio` plugin)
  - `Contents/Resources/motion-studio/` (updated Motion Studio core repo)
  - `Contents/Resources/motion-studio-kit/` (OpenCode V2 `opencode.jsonc`, 15 agents, 9 skills, setup guide)

## First Launch
- **Windows:** Run `MotionStudioDesktop-<version>-windows-x64-setup.exe` for one-click per-user installation (no admin needed), or extract the portable `.zip` and run `opencode-desktop.exe` / `Install-MotionStudioDesktop.ps1` (pass `-SetupCore` to also run `motion-studio\install.ps1`). Note: this build is unsigned, so SmartScreen may show **More info → Run anyway**.
- **macOS:** Drag `Motion Studio Desktop.app` to `/Applications`. Because this build is ad-hoc signed (no Apple Developer ID notarization yet), clear quarantine once if Gatekeeper blocks it:
  ```sh
  xattr -dr com.apple.quarantine "/Applications/Motion Studio Desktop.app"
  ```

## Connect Motion Studio MCP Servers
Inside the Desktop app, type `/motion` to open the built-in **Motion Studio** panel (run doctor, check local runtime health, copy OpenCode V2 `mcp.servers` JSON), or follow `motion-studio-kit/MOTION-STUDIO-SETUP.md`.
