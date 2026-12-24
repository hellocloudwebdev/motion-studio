import path from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { craftCommandCandidates } from '../packages/craft-mcp-client/src/index.mjs';

// Craft-tool detection: FilmCraft and EffectCraft are the free open-source
// specialist/editorial engines.

function readCliVersion(command) {
  if (!command) return null;
  try {
    const out = execFileSync(command, ['--version'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, shell: false });
    return out.trim().split(/\r?\n/)[0] || null;
  } catch {}
  return null;
}

export function detectCraftApplications({
  platform = process.platform,
  env = process.env,
  home = null,
  exists = existsSync,
  versionOf = readCliVersion
} = {}) {
  const detect = app => {
    const candidates = craftCommandCandidates({ app, env, platform, home });
    const found = candidates.find(candidate => exists(candidate)) || null;
    return {
      installed: Boolean(found),
      version: found ? versionOf(found, platform) : null,
      path: found,
      mcpArgs: ['mcp']
    };
  };
  const effectcraft = detect('effectcraft');
  const filmcraft = detect('filmcraft');
  const supported = true;
  return {
    supported,
    effectcraft,
    filmcraft,
    userActionsRequired: [
      !effectcraft.installed && 'install EffectCraft (https://github.com/storytold/effectcraft — releases or getartcraft.com) for specialist compositing and VFX',
      !filmcraft.installed && 'install FilmCraft (https://github.com/storytold/filmcraft — releases or getartcraft.com) for editorial assembly and export'
    ].filter(Boolean),
    note: (!effectcraft.installed || !filmcraft.installed)
      ? 'The craft tools are free open-source engines (MIT / Apache-2.0); Motion Studio drives them headless through their MCP-capable CLIs.'
      : null
  };
}

export function blenderCommandCandidates({
  platform = process.platform,
  env = process.env,
  listDir = readdirSync
} = {}) {
  const candidates = [];
  if (platform === 'win32') {
    const roots = [env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'];
    for (const root of roots) {
      const foundation = path.win32.join(root, 'Blender Foundation');
      try {
        const dirs = listDir(foundation, { withFileTypes: true })
          .filter(entry => entry.isDirectory() && /^Blender\b/i.test(entry.name))
          .map(entry => entry.name)
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        for (const dir of dirs) candidates.push(path.win32.join(foundation, dir, 'blender.exe'));
      } catch { /* Blender Foundation folder absent or unreadable */ }
    }
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Blender.app/Contents/MacOS/Blender');
  }
  return candidates;
}

export function resolveBlenderCommand(options = {}) {
  const exists = options.exists ?? existsSync;
  return blenderCommandCandidates(options).find(candidate => exists(candidate)) || null;
}
