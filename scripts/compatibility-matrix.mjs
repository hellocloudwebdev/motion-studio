import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectCraftApplications, resolveBlenderCommand } from './software-detect.mjs';

// P4.2 host portability: emit the machine-readable compatibility matrix for
// the CURRENT host — which engines, craft tools and Adobe integrations are
// present and verified, per the supported platform matrix. Engine probes
// inherit the calling shell's PATH (documented behavior: a matrix rendered
// from an environment without the tool paths shows them unavailable). CI
// renders a runner-shaped matrix; developer hosts render their own.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();

function probe(command, args = ['--version']) {
  const result = spawnSync(command, args, { encoding: 'utf8', shell: false, windowsHide: true, timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.status !== 0) return { available: false, version: null };
  const line = (result.stdout || result.stderr || '').trim().split(/\r?\n/)[0] || null;
  return { available: true, version: line };
}

function probeBlender() {
  const onPath = probe('blender', ['--version']);
  if (onPath.available) return onPath;
  const installed = resolveBlenderCommand();
  return installed ? probe(installed, ['--version']) : onPath;
}

const craft = detectCraftApplications();
const matrix = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  host: { platform: process.platform, arch: process.arch, release: os.release(), node: process.version },
  motionStudio: { version: VERSION ?? null },
  engines: {
    hyperframes: probe(process.execPath, [path.join(ROOT, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs'), '--version']),
    ffmpeg: probe('ffmpeg', ['-version']),
    ffprobe: probe('ffprobe', ['-version']),
    blender: probeBlender(),
    effectcraft: { id: 'effectcraft', available: craft.effectcraft.installed, path: craft.effectcraft.path, version: craft.effectcraft.version, mcp: craft.effectcraft.mcpArgs?.join(' ') ?? null },
    filmcraft: { id: 'filmcraft', available: craft.filmcraft.installed, path: craft.filmcraft.path, version: craft.filmcraft.version, mcp: craft.filmcraft.mcpArgs?.join(' ') ?? null }
  },
  npmWorkspaces: {
    craftMcpClient: existsSync(path.join(ROOT, 'packages', 'craft-mcp-client')),
    effectcraftAdapter: existsSync(path.join(ROOT, 'packages', 'effectcraft-adapter')),
    editorialInterchange: existsSync(path.join(ROOT, 'packages', 'editorial-interchange'))
  }
};
console.log(JSON.stringify(matrix, null, 2) + '\n');
