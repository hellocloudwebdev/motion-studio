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
  loadCraftSettingsSync,
  resolveCraftMode
} from '../packages/craft-mcp-client/src/index.mjs';

const app = process.argv[2];
if (!['effectcraft', 'filmcraft'].includes(app)) throw new Error('Usage: craft-mcp-launcher.mjs effectcraft|filmcraft');

const savedSettings = loadCraftSettingsSync({ configDir: process.env.MOTION_STUDIO_CONFIG_DIR || undefined });
const appCfg = savedSettings[app] || {};

const env = { ...process.env };
delete env.MOTION_STUDIO_CRAFT_EDIT;
if (app === 'effectcraft' && appCfg.helpersEnabled && !env.EFFECTCRAFT_HELPERS) {
  env.EFFECTCRAFT_HELPERS = '1';
}
if (app === 'effectcraft' && appCfg.binaryPath && !env.EFFECTCRAFT_CLI) {
  env.EFFECTCRAFT_CLI = appCfg.binaryPath;
}
if (app === 'filmcraft' && appCfg.binaryPath && !env.FILMCRAFT_CLI) {
  env.FILMCRAFT_CLI = appCfg.binaryPath;
}

const mode = env.MOTION_CRAFT_MODE ? resolveCraftMode({ env }) : resolveCraftMode({ mode: appCfg.mode || 'headless', env });
const bridge = (app === 'filmcraft' ? env.FILMCRAFT_BRIDGE : env.EFFECTCRAFT_BRIDGE) || appCfg.bridgePort || null;
const autosave = env.MOTION_CRAFT_AUTOSAVE !== undefined
  ? (env.MOTION_CRAFT_AUTOSAVE === '1' || env.MOTION_CRAFT_AUTOSAVE === 'true')
  : Boolean(appCfg.autosave);
const whenClosed = env.MOTION_CRAFT_WHEN_CLOSED || appCfg.whenClosed || 'error';
const splitRoots = raw => typeof raw === 'string' && raw.trim()
  ? raw.split(path.delimiter).map(s => s.trim()).filter(Boolean)
  : undefined;

let command = null;
for (const candidate of craftCommandCandidates({ app, env })) {
  try { await access(candidate); command = candidate; break; } catch {}
}
if (!command) command = craftCommandCandidates({ app, env })[1] ?? app + '-cli';

const caps = detectCraftCliCapabilities(command);
const readRoots = splitRoots(env.MOTION_CRAFT_READ_ROOTS) ?? (Array.isArray(appCfg.readRoots) && appCfg.readRoots.length ? appCfg.readRoots : undefined);
const writeRoots = splitRoots(env.MOTION_CRAFT_WRITE_ROOTS) ?? (Array.isArray(appCfg.writeRoots) && appCfg.writeRoots.length ? appCfg.writeRoots : undefined);
const launchArgs = craftMcpArgs(app, {
  mode,
  headless: mode === 'headless',
  autosave: Boolean(autosave && caps.autosave),
  whenClosed,
  bridge: mode === 'live' ? bridge : null,
  readRoots: caps.automationReadRoot ? readRoots : undefined,
  writeRoots: caps.automationWriteRoot ? writeRoots : undefined,
  capabilities: caps
});

const child = spawn(command, launchArgs, { env, stdio: 'inherit', shell: false });
child.once('error', error => {
  process.stderr.write('The ' + app + ' CLI could not be launched: ' + error.message + '\nInstall it from https://github.com/storytold/' + app + ' (releases or getartcraft.com), or point ' + (app === 'filmcraft' ? 'FILMCRAFT_CLI' : 'EFFECTCRAFT_CLI') + ' at the binary.\n');
  process.exitCode = 1;
});
child.once('close', code => { process.exitCode = code ?? 1; });
