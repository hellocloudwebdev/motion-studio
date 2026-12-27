# Installs Motion Studio Desktop (Windows x64) into %LOCALAPPDATA%\MotionStudioDesktop
# without requiring administrator privileges.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\Install-MotionStudioDesktop.ps1
#   powershell -ExecutionPolicy Bypass -File .\Install-MotionStudioDesktop.ps1 -SetupCore

param(
    [string] $InstallDir = (Join-Path $env:LOCALAPPDATA 'MotionStudioDesktop'),
    [switch] $SetupCore
)
$ErrorActionPreference = 'Stop'

$sourceDir = $PSScriptRoot
$exeName = if (Test-Path -LiteralPath (Join-Path $sourceDir 'opencode-desktop.exe')) { 'opencode-desktop.exe' } else { 'Motion Studio Desktop.exe' }
$sourceExe = Join-Path $sourceDir $exeName
if (-not (Test-Path -LiteralPath $sourceExe)) {
    throw "Expected '$exeName' next to this script ($sourceDir)."
}

Write-Host "Installing Motion Studio Desktop to: $InstallDir"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

# Copy package contents (preserve bundled motion-studio/ repo, motion-studio-kit/, licenses, icon).
Copy-Item -Path (Join-Path $sourceDir '*') -Destination $InstallDir -Recurse -Force

$installedExe = Join-Path $InstallDir $exeName
$installedIcon = Join-Path $InstallDir 'icon.ico'

# Create Start Menu and Desktop shortcuts.
$shell = New-Object -ComObject WScript.Shell
$startMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$desktopDir = [Environment]::GetFolderPath('Desktop')
foreach ($targetDir in @($startMenuDir, $desktopDir)) {
    if (-not $targetDir -or -not (Test-Path -LiteralPath $targetDir)) { continue }
    $lnkPath = Join-Path $targetDir 'Motion Studio Desktop.lnk'
    $shortcut = $shell.CreateShortcut($lnkPath)
    $shortcut.TargetPath = $installedExe
    $shortcut.WorkingDirectory = $InstallDir
    if (Test-Path -LiteralPath $installedIcon) {
        $shortcut.IconLocation = "$installedIcon,0"
    }
    $shortcut.Description = 'Motion Studio Desktop (OpenCode Rune fork)'
    $shortcut.Save()
    Write-Host "Created shortcut: $lnkPath"
}

if ($SetupCore) {
    $coreInstaller = Join-Path $InstallDir 'motion-studio\install.ps1'
    if (Test-Path -LiteralPath $coreInstaller) {
        Write-Host 'Running bundled Motion Studio core installer...'
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $coreInstaller
    }
}

Write-Host ''
Write-Host 'Done! Next steps:'
Write-Host "  1. Launch 'Motion Studio Desktop' from your Desktop or Start Menu."
Write-Host "  2. Open $InstallDir\motion-studio-kit\MOTION-STUDIO-SETUP.md to register the 5 MCP servers."
Write-Host "  3. Bundled Motion Studio repo: $InstallDir\motion-studio"
