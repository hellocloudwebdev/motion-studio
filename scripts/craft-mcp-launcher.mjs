#!/usr/bin/env node
// FilmCraft / EffectCraft MCP launcher. Bridges harness MCP configs to the
// craft CLIs' MCP servers over stdio:
//   effectcraft -> `effectcraft-cli mcp`
//   filmcraft   -> `filmcraft-cli mcp`
// Honors:
//   MOTION_CRAFT_MODE=live|headless (default: headless for CI safety)
//   EFFECTCRAFT_BRIDGE / FILMCRAFT_BRIDGE (loopback port for 0.24.1 / 0.20.1 live mode)
//   MOTION_CRAFT_AUTOSAVE=1 (headless EffectCraft autosave)
//   MOTION_CRAFT_READ_ROOTS / MOTION_CRAFT_WRITE_ROOTS (path-list separated by path.delimiter)
// Fixed argv, no shell, no arbitrary code execution surface.
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import {
  craftCommandCandidates,
  craftMcpArgs,
  detectCraftCliCapabilities,
  resolveCraftMode
} from '../packages/craft-mcp-client/src/index.mjs';

const app = process.argv[2];
if (!['effectcraft', 'filmcraft'].includes(app)) throw new Error('Usage: craft-mcp-launcher.mjs effectcraft|filmcraft');

const env = { ...process.env };
delete env.MOTION_STUDIO_CRAFT_EDIT;
const mode = resolveCraftMode({ env });
const bridge = app === 'filmcraft' ? env.FILMCRAFT_BRIDGE : env.EFFECTCRAFT_BRIDGE;
const autosave = env.MOTION_CRAFT_AUTOSAVE === '1' || env.MOTION_CRAFT_AUTOSAVE === 'true';
const splitRoots = raw => typeof raw === 'string' && raw.trim()
  ? raw.split(path.delimiter).map(s => s.trim()).filter(Boolean)
  : undefined;

let command = null;
for (const candidate of craftCommandCandidates({ app, env })) {
  try { await access(candidate); command = candidate; break; } catch {}
}
if (!command) command = craftCommandCandidates({ app, env })[1] ?? app + '-cli';

const caps = detectCraftCliCapabilities(command);
const launchArgs = craftMcpArgs(app, {
  mode,
  headless: mode === 'headless',
  autosave: Boolean(autosave && caps.autosave),
  whenClosed: 'error',
  bridge: mode === 'live' ? bridge : null,
  readRoots: caps.automationReadRoot ? splitRoots(env.MOTION_CRAFT_READ_ROOTS) : undefined,
  writeRoots: caps.automationWriteRoot ? splitRoots(env.MOTION_CRAFT_WRITE_ROOTS) : undefined,
  capabilities: caps
});

const child = spawn(command, launchArgs, { env, stdio: 'inherit', shell: false });
child.once('error', error => {
  process.stderr.write('The ' + app + ' CLI could not be launched: ' + error.message + '\nInstall it from https://github.com/storytold/' + app + ' (releases or getartcraft.com), or point ' + (app === 'filmcraft' ? 'FILMCRAFT_CLI' : 'EFFECTCRAFT_CLI') + ' at the binary.\n');
  process.exitCode = 1;
});
child.once('close', code => { process.exitCode = code ?? 1; });
