import { spawnSync } from 'node:child_process';
import { access } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  argumentDigest,
  canonicalApprovalPayload,
  createCraftOperationApproval,
  createSignedToolApproval,
  generateApprovalKeyPair,
  resolveApprovalPublicKey,
  stableStringify,
  validateCraftOperationApproval,
  validateSignedToolApproval
} from './approval.mjs';
import {
  authorizeMcpToolCall,
  classifyMcpToolCall,
  isReadOnlyMcpTool
} from './policy.mjs';
export {
  CRAFT_MODES,
  DEFAULT_CRAFT_CONFIG_DIR,
  EFFECTCRAFT_AUDIO_MODES,
  EFFECTCRAFT_CHANNELS,
  EFFECTCRAFT_EXR_COMPRESSIONS,
  EFFECTCRAFT_EXR_DEPTHS,
  EFFECTCRAFT_FORMATS,
  EFFECTCRAFT_OPUS_APPS,
  EFFECTCRAFT_PROFILES,
  EFFECTCRAFT_QUALITIES,
  EFFECTCRAFT_RATE_CONTROLS,
  EFFECTCRAFT_RESOLUTIONS,
  EFFECTCRAFT_WEBM_CODECS,
  EFFECTCRAFT_WHEN_CLOSED,
  FILMCRAFT_FORMATS,
  FILMCRAFT_GPU_MODES,
  FILMCRAFT_RANGES,
  SCULTA_FORMATS,
  SCULTA_MODES,
  craftSettingsPath,
  defaultCraftSettings,
  loadCraftSettings,
  loadCraftSettingsSync,
  saveCraftSettings,
  validateAndNormalizeCraftSettings
} from './settings.mjs';
export {
  SCULTA_DEFAULT_PACKAGE,
  buildScultaMcpInvocation,
  normalizeScultaNpmPackage,
  resolveScultaCommand,
  runScultaEval
} from './sculta.mjs';

export {
  argumentDigest,
  authorizeMcpToolCall,
  canonicalApprovalPayload,
  classifyMcpToolCall,
  createCraftOperationApproval,
  createSignedToolApproval,
  generateApprovalKeyPair,
  isReadOnlyMcpTool,
  resolveApprovalPublicKey,
  stableStringify,
  validateCraftOperationApproval,
  validateSignedToolApproval
};

// FilmCraft + EffectCraft MCP client (Storytold open-source Craft stack).
// Supports both:
//   - mode: 'live'     → drives the open desktop window (no --headless;
//                        uses `--when-closed error` on EffectCraft v0.27+ /
//                        FilmCraft v0.21+, or loopback `--bridge` on 0.24.1 /
//                        0.20.1 where plain `mcp` silently starts headless).
//   - mode: 'headless' → in-process headless MCP session for CI and batch runs.
//
// Security invariant: callTool is DENY BY DEFAULT. Only explicitly allowlisted
// read-only tools execute without approval. Every mutation, export, delete,
// script, UI interaction, and unknown tool requires BOTH allowEdits: true AND
// a valid Ed25519 human-signed approval verified against the server public key.

const CRAFT_APPS = new Set(['effectcraft', 'filmcraft']);
const CRAFT_MODES = new Set(['live', 'headless']);
const BRIDGE_PORT_PATTERN = /^\d{1,5}$/;
const BRIDGE_LOOPBACK_PATTERN = /^127\.0\.0\.1:(\d{1,5})$/;

export function normalizeBridgeEndpoint(app, bridge) {
  if (bridge === null || bridge === undefined || bridge === '') return null;
  if (!CRAFT_APPS.has(app)) throw new Error('app must be effectcraft or filmcraft.');
  const raw = String(bridge).trim();
  let port = null;
  if (BRIDGE_PORT_PATTERN.test(raw)) {
    port = Number(raw);
  } else {
    const m = BRIDGE_LOOPBACK_PATTERN.exec(raw);
    if (m) port = Number(m[1]);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('bridge must be a loopback port (1-65535) or 127.0.0.1:<port>.');
  }
  // Verified against installed CLI --help:
  //   effectcraft-cli 0.24.1: `--bridge PORT`
  //   filmcraft-cli   0.20.1: `--bridge <127.0.0.1:PORT>`
  return app === 'filmcraft' ? '127.0.0.1:' + port : String(port);
}

// Command resolution: the craft CLIs are external Rust binaries, not npm
// packages. ENV overrides win (FILMCRAFT_CLI / EFFECTCRAFT_CLI) so hosts can
// point at portable installs; the bare PATH-resolvable name comes second;
// known per-user install roots come last.
export function craftCommandCandidates({ app, env = process.env, platform = process.platform, home = null, systemUsersRoot = platform === 'win32' ? 'C:\\Users' : null } = {}) {
  if (!CRAFT_APPS.has(app)) throw new Error('app must be effectcraft or filmcraft.');
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const homeDir = home || env.USERPROFILE || env.HOME || '';
  const list = [];
  const override = app === 'filmcraft' ? env.FILMCRAFT_CLI : env.EFFECTCRAFT_CLI;
  if (override?.trim()) list.push(override.trim());
  list.push(app + '-cli' + (platform === 'win32' ? '.exe' : ''));
  if (platform === 'win32') {
    for (const root of [env.LOCALAPPDATA, homeDir ? join(homeDir, 'AppData', 'Local') : '', homeDir ? join(homeDir, 'AppData', 'Roaming') : ''].filter(Boolean)) {
      list.push(join(root, 'Programs', app, 'bin', app + '-cli.exe'));
    }
    if (systemUsersRoot) {
      try {
        for (const entry of readdirSync(systemUsersRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith('$') || entry.name === 'Public' || entry.name === 'Default') continue;
          const profile = join(systemUsersRoot, entry.name);
          list.push(join(profile, app, app + '-cli.exe'));
          list.push(join(profile, 'AppData', 'Local', 'Programs', app, 'bin', app + '-cli.exe'));
        }
      } catch { /* unreadable users root: the PATH fallback still applies */ }
    }
  } else if (platform === 'darwin') {
    list.push(join('/Applications', capitalized(app) + '.app', 'Contents', 'MacOS', app + '-cli'), '/usr/local/bin/' + app + '-cli', '/usr/bin/' + app + '-cli');
  } else {
    list.push('/usr/local/bin/' + app + '-cli', '/usr/bin/' + app + '-cli');
  }
  return list;
}

function capitalized(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export async function resolveCraftCommand({ app, env = process.env, platform = process.platform, home = null, probe = null } = {}) {
  const candidates = craftCommandCandidates({ app, env, platform, home });
  const exists = probe || (async candidate => { try { await access(candidate); return true; } catch { return false; } });
  for (const candidate of candidates) if (await exists(candidate)) return candidate;
  return app + '-cli' + (platform === 'win32' ? '.exe' : '');
}

const CAPABILITY_CACHE = new Map();

export function parseCraftCliCapabilities(helpText = '') {
  const text = String(helpText);
  return {
    headless: /--headless\b/.test(text),
    automationReadRoot: /--automation-read-root\b/.test(text),
    automationWriteRoot: /--automation-write-root\b/.test(text),
    autosave: /--autosave\b/.test(text),
    allowMissing: /--allow-missing\b/.test(text),
    allowMissingEffects: /--allow-missing-effects\b/.test(text),
    listPresets: /--list-presets\b/.test(text),
    templateRender: /--template\b/.test(text),
    whenClosed: /--when-closed\b/.test(text),
    bridge: /--bridge\b/.test(text)
  };
}

export function detectCraftCliCapabilities(executable, { refresh = false, runner = null } = {}) {
  if (!executable || typeof executable !== 'string') return parseCraftCliCapabilities('');
  if (!refresh && !runner && CAPABILITY_CACHE.has(executable)) return CAPABILITY_CACHE.get(executable);
  const res = runner
    ? runner(executable, ['--help'])
    : spawnSync(executable, ['--help'], { shell: false, windowsHide: true, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const text = res ? String(res.stdout || '') + '\n' + String(res.stderr || '') : '';
  const caps = parseCraftCliCapabilities(text);
  if (!runner) CAPABILITY_CACHE.set(executable, caps);
  return caps;
}

function validateConfinementRoots(roots, label) {
  if (!roots) return [];
  if (!Array.isArray(roots)) throw new Error(label + ' must be an array of directory paths.');
  return roots.map(entry => {
    if (typeof entry !== 'string' || !entry.trim() || /[\0\r\n]/.test(entry)) throw new Error(label + ' entries must be non-empty paths without control characters.');
    return path.resolve(entry);
  });
}

export function resolveCraftMode({ mode = null, headless = null, env = process.env } = {}) {
  if (mode !== null && mode !== undefined && mode !== '') {
    const normalized = String(mode).trim().toLowerCase();
    if (!CRAFT_MODES.has(normalized)) throw new Error('Craft mode must be "live" or "headless" (got ' + JSON.stringify(mode) + ').');
    return normalized;
  }
  if (typeof headless === 'boolean') return headless ? 'headless' : 'live';
  const envMode = typeof env?.MOTION_CRAFT_MODE === 'string' ? env.MOTION_CRAFT_MODE.trim().toLowerCase() : '';
  if (envMode) {
    if (!CRAFT_MODES.has(envMode)) throw new Error('MOTION_CRAFT_MODE must be "live" or "headless" (got ' + JSON.stringify(envMode) + ').');
    return envMode;
  }
  return 'headless';
}

export function craftMcpArgs(app, {
  mode = null,
  headless = false,
  autosave = false,
  whenClosed = 'error',
  bridge = null,
  readRoots,
  writeRoots,
  capabilities = null
} = {}) {
  if (!CRAFT_APPS.has(app)) throw new Error('app must be effectcraft or filmcraft.');
  const effectiveMode = mode !== null && mode !== undefined ? resolveCraftMode({ mode }) : (headless ? 'headless' : 'headless');
  const normalizedBridge = normalizeBridgeEndpoint(app, bridge);
  if (effectiveMode === 'live' && headless === true && mode === null) {
    throw new Error('Cannot combine mode: "live" with headless: true.');
  }
  if (whenClosed && !['launch', 'headless', 'error'].includes(whenClosed)) {
    throw new Error('whenClosed must be launch, headless, or error.');
  }
  const args = ['mcp'];
  if (effectiveMode === 'live') {
    // Live mode NEVER passes --headless.
    if (normalizedBridge) {
      if (capabilities && !capabilities.bridge) {
        throw new Error('Installed ' + app + '-cli does not advertise --bridge support.');
      }
      args.push('--bridge', normalizedBridge);
    } else if (capabilities && capabilities.whenClosed) {
      // Newer upstream binaries (EffectCraft v0.27+, FilmCraft v0.21+) auto-attach
      // to an open GUI window when --headless is omitted and honor --when-closed error.
      args.push('--when-closed', whenClosed || 'error');
    } else if (capabilities && !capabilities.whenClosed) {
      throw new Error(
        'Cannot start ' + app + ' in live mode: installed ' + app + '-cli does not support --when-closed (plain `mcp` would start headless). ' +
        'Start ' + app + ' with `--control <port>` and pass bridge/' + (app === 'filmcraft' ? 'FILMCRAFT_BRIDGE' : 'EFFECTCRAFT_BRIDGE') + ', ' +
        'or upgrade to a release with `--when-closed` (EffectCraft v0.27+ / FilmCraft v0.21+).'
      );
    } else {
      // No capabilities object supplied: emit canonical modern live argv.
      args.push('--when-closed', whenClosed || 'error');
    }
  } else {
    if (headless || mode === 'headless') {
      if (!capabilities || capabilities.headless) args.push('--headless');
    }
    if (autosave && app === 'effectcraft') {
      if (!capabilities || capabilities.autosave) args.push('--autosave');
    }
  }
  for (const dir of validateConfinementRoots(readRoots, 'readRoots')) args.push('--automation-read-root', dir);
  for (const dir of validateConfinementRoots(writeRoots, 'writeRoots')) args.push('--automation-write-root', dir);
  return args;
}

export function createCraftMcpEnvironment({ baseEnv = process.env } = {}) {
  return { ...baseEnv };
}

export async function connectCraftMcp({
  app,
  mode = null,
  allowEdits = false,
  command,
  args,
  headless = null,
  autosave = false,
  whenClosed = 'error',
  bridge = null,
  readRoots,
  writeRoots,
  capabilities = null,
  approvalPublicKey = null,
  consumedApprovals = null,
  env = process.env,
  clientName = 'motion-studio',
  version = '1.0.0-alpha.1',
  transportFactory = null
} = {}) {
  if (!CRAFT_APPS.has(app)) throw new Error('app must be effectcraft or filmcraft.');
  const effectiveMode = resolveCraftMode({ mode, headless: mode === null ? headless : null, env });
  const envBridge = app === 'filmcraft' ? env.FILMCRAFT_BRIDGE : env.EFFECTCRAFT_BRIDGE;
  const effectiveBridge = bridge ?? (effectiveMode === 'live' ? envBridge : null);
  const executable = command ?? await resolveCraftCommand({ app, env });
  const detectedCaps = capabilities ?? (args ? parseCraftCliCapabilities('') : detectCraftCliCapabilities(executable));
  const resolvedArgs = args ?? craftMcpArgs(app, {
    mode: effectiveMode,
    headless: effectiveMode === 'headless',
    autosave: Boolean(autosave && detectedCaps.autosave),
    whenClosed,
    bridge: effectiveBridge,
    readRoots: detectedCaps.automationReadRoot ? readRoots : undefined,
    writeRoots: detectedCaps.automationWriteRoot ? writeRoots : undefined,
    capabilities: detectedCaps
  });
  const usedApprovals = consumedApprovals ?? new Set();
  const transport = transportFactory
    ? transportFactory({ executable, args: resolvedArgs, env: createCraftMcpEnvironment({ baseEnv: env }) })
    : new StdioClientTransport({
      command: executable,
      args: resolvedArgs,
      env: createCraftMcpEnvironment({ baseEnv: env }),
      stderr: 'pipe'
    });
  const client = new Client({ name: clientName + '-' + app, version }, { capabilities: {} });
  await client.connect(transport);
  return {
    app,
    mode: effectiveMode,
    bridge: effectiveBridge ? normalizeBridgeEndpoint(app, effectiveBridge) : null,
    client,
    transport,
    launchArgs: resolvedArgs,
    capabilities: detectedCaps,
    async listTools() { return client.listTools(); },
    async callTool(name, toolArgs = {}, options = {}) {
      // Deny by default: allowlisted read-only tools execute freely; every
      // mutation/export/delete/script/UI/unknown tool requires BOTH
      // allowEdits === true AND a valid human-signed Ed25519 approval.
      const decision = authorizeMcpToolCall({
        serverId: app,
        toolName: name,
        args: toolArgs,
        approval: options.approval ?? null,
        projectId: options.projectId ?? null,
        runId: options.runId ?? null,
        publicKey: options.publicKey ?? approvalPublicKey,
        env,
        now: options.now,
        consumedApprovals: usedApprovals,
        consume: true,
        readOnly: allowEdits !== true
      });
      if (!decision.allowed) {
        const error = new Error(decision.reason);
        error.code = 'APPROVAL_DENIED';
        error.risk = decision.risk;
        error.guidance = decision.guidance || null;
        throw error;
      }
      return client.callTool({ name, arguments: toolArgs });
    },
    async close() { await client.close(); }
  };
}

export async function verifyCraftConnection({ app, ...options } = {}) {
  const connection = await connectCraftMcp({ ...options, app, allowEdits: false });
  try {
    const tools = await connection.listTools();
    const names = (tools.tools || []).map(tool => tool.name);
    if (!names.length) throw new Error('The ' + app + ' MCP server is connected but advertises no tools.');
    return {
      serverConnected: true,
      app,
      mode: connection.mode,
      bridge: connection.bridge,
      toolCount: names.length,
      tools: names,
      launchArgs: connection.launchArgs,
      capabilities: connection.capabilities
    };
  } finally { await connection.close(); }
}

export const verifyEffectCraftConnection = options => verifyCraftConnection({ ...options, app: 'effectcraft' });
export const verifyFilmcraftConnection = options => verifyCraftConnection({ ...options, app: 'filmcraft' });
