import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  authorizeMcpToolCall,
  classifyMcpToolCall,
  connectCraftMcp,
  craftCommandCandidates,
  craftMcpArgs,
  createCraftMcpEnvironment,
  createCraftOperationApproval,
  detectCraftCliCapabilities,
  generateApprovalKeyPair,
  normalizeBridgeEndpoint,
  parseCraftCliCapabilities,
  resolveCraftCommand,
  resolveCraftMode,
  validateCraftOperationApproval
} from './index.mjs';

const TEST_KEYS = generateApprovalKeyPair();
const OTHER_KEYS = generateApprovalKeyPair();

test('craft environments pass through without faking read-only switches', () => {
  const env = createCraftMcpEnvironment({ baseEnv: { PATH: '/bin', RANDOM_FLAG: '1' } });
  assert.equal(env.PATH, '/bin');
  assert.equal(env.RANDOM_FLAG, '1');
  assert.equal(Object.keys(createCraftMcpEnvironment({ baseEnv: {} })).length, 0);
});

test('command candidates honor env overrides before PATH and install roots', () => {
  const candidates = craftCommandCandidates({
    app: 'effectcraft',
    env: { EFFECTCRAFT_CLI: 'D:/craft/effectcraft-cli.exe', USERPROFILE: 'C:/Users/Hp' },
    platform: 'win32',
    home: 'C:/Users/Hp'
  });
  assert.equal(candidates[0], 'D:/craft/effectcraft-cli.exe');
  assert.equal(candidates[1], 'effectcraft-cli.exe');
  assert.ok(candidates.some(item => item.includes('Programs') && item.includes('effectcraft-cli.exe')));
  const posix = craftCommandCandidates({ app: 'filmcraft', env: {}, platform: 'linux', home: '/home/dev' });
  assert.deepEqual(posix.slice(0, 3), ['filmcraft-cli', '/usr/local/bin/filmcraft-cli', '/usr/bin/filmcraft-cli']);
});

test('resolveCraftCommand picks the first existing candidate and falls back to PATH', async () => {
  const resolved = await resolveCraftCommand({
    app: 'filmcraft',
    env: { FILMCRAFT_CLI: '/opt/filmcraft/filmcraft-cli' },
    probe: async candidate => candidate === '/opt/filmcraft/filmcraft-cli'
  });
  assert.equal(resolved, '/opt/filmcraft/filmcraft-cli');
  const fallback = await resolveCraftCommand({ app: 'effectcraft', env: {}, probe: async () => false });
  assert.match(fallback, /^effectcraft-cli(\.exe)?$/);
});

test('MCP argv supports headless CI mode and live mode (modern --when-closed and legacy loopback --bridge)', () => {
  // Default headless mode (for CI)
  assert.deepEqual(craftMcpArgs('filmcraft'), ['mcp']);
  assert.deepEqual(craftMcpArgs('effectcraft'), ['mcp']);
  assert.deepEqual(
    craftMcpArgs('effectcraft', { mode: 'headless', headless: true, autosave: true, readRoots: ['/tmp/read'], writeRoots: ['/tmp/write'] }),
    ['mcp', '--headless', '--autosave', '--automation-read-root', path.resolve('/tmp/read'), '--automation-write-root', path.resolve('/tmp/write')]
  );
  assert.deepEqual(craftMcpArgs('filmcraft', { mode: 'headless', headless: true, autosave: true }), ['mcp', '--headless']);

  // Live mode on newer binaries with --when-closed: omits --headless and adds --when-closed error
  const modernCaps = parseCraftCliCapabilities('mcp [--headless] [--when-closed launch|headless|error]');
  assert.deepEqual(craftMcpArgs('effectcraft', { mode: 'live', capabilities: modernCaps }), ['mcp', '--when-closed', 'error']);
  assert.deepEqual(craftMcpArgs('filmcraft', { mode: 'live', capabilities: modernCaps }), ['mcp', '--when-closed', 'error']);

  // Live mode on installed 0.24.1 / 0.20.1 binaries: requires loopback --bridge, refuses silent headless fallback
  const legacyCaps = parseCraftCliCapabilities('mcp [--autosave | --bridge PORT]');
  assert.throws(() => craftMcpArgs('effectcraft', { mode: 'live', capabilities: legacyCaps }), /--when-closed/);
  assert.deepEqual(craftMcpArgs('effectcraft', { mode: 'live', bridge: '9877', capabilities: legacyCaps }), ['mcp', '--bridge', '9877']);
  assert.deepEqual(craftMcpArgs('effectcraft', { mode: 'live', bridge: '127.0.0.1:9877', capabilities: legacyCaps }), ['mcp', '--bridge', '9877']);
  assert.deepEqual(craftMcpArgs('filmcraft', { mode: 'live', bridge: '9878', capabilities: legacyCaps }), ['mcp', '--bridge', '127.0.0.1:9878']);

  // Non-loopback bridge rejected
  assert.throws(() => normalizeBridgeEndpoint('filmcraft', '10.0.0.5:9878'), /loopback/);
  assert.throws(() => normalizeBridgeEndpoint('effectcraft', '0'), /loopback/);
  assert.throws(() => craftMcpArgs('effectcraft', { readRoots: ['bad\0path'] }), /control characters/);
  assert.throws(() => craftMcpArgs('aftereffects'), /effectcraft or filmcraft/);
  assert.equal(resolveCraftMode({ env: {} }), 'headless');
  assert.equal(resolveCraftMode({ env: { MOTION_CRAFT_MODE: 'live' } }), 'live');
  assert.throws(() => resolveCraftMode({ env: { MOTION_CRAFT_MODE: 'bogus' } }), /live.*headless/);
});

test('capability detection parses upstream CLI flags without shell execution', () => {
  const ecCaps = parseCraftCliCapabilities('mcp [--headless] [--autosave] [--when-closed launch|headless|error] [--bridge PORT] [--automation-read-root DIR] [--automation-write-root DIR] [--allow-missing] [--allow-missing-effects] --template T.ectemplate');
  assert.equal(ecCaps.headless, true);
  assert.equal(ecCaps.automationReadRoot, true);
  assert.equal(ecCaps.automationWriteRoot, true);
  assert.equal(ecCaps.autosave, true);
  assert.equal(ecCaps.allowMissing, true);
  assert.equal(ecCaps.allowMissingEffects, true);
  assert.equal(ecCaps.templateRender, true);
  assert.equal(ecCaps.whenClosed, true);
  assert.equal(ecCaps.bridge, true);
  assert.equal(ecCaps.listPresets, false);

  const fcCaps = detectCraftCliCapabilities('filmcraft-cli', { runner: () => ({ stdout: 'export --list-presets [query]', stderr: '' }) });
  assert.equal(fcCaps.listPresets, true);
  assert.equal(fcCaps.headless, false);
});

test('craft operation approval requires Ed25519 server signature, rejects unsigned/forged/replayed/wrong-key', () => {
  const now = Date.parse('2026-11-14T12:00:00.000Z');
  const args = { sequenceId: 'seq-1', export: { format: 'h264', width: 1920 } };
  const approval = createCraftOperationApproval({
    projectId: 'p1', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args, approvedBy: 'producer', privateKey: TEST_KEYS.privateKeyPem, now
  });

  // Valid signature passes
  const consumed = new Set();
  assert.equal(validateCraftOperationApproval({
    approval, projectId: 'p1', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args, publicKey: TEST_KEYS.publicKeyPem, now, consumedApprovals: consumed, consume: true
  }).valid, true);

  // Single-use replay rejected
  assert.equal(validateCraftOperationApproval({
    approval, projectId: 'p1', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args, publicKey: TEST_KEYS.publicKeyPem, now, consumedApprovals: consumed, consume: true
  }).valid, false);

  // Missing public key fails closed (deny by default)
  assert.equal(validateCraftOperationApproval({
    approval, projectId: 'p1', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args, publicKey: null, env: {}, now
  }).valid, false);

  // Wrong public key rejected
  assert.equal(validateCraftOperationApproval({
    approval, projectId: 'p1', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args, publicKey: OTHER_KEYS.publicKeyPem, now
  }).valid, false);

  // Unsigned / self-issued JSON with matching SHA-256 rejected
  const { signature: _stripped, ...unsigned } = approval;
  assert.equal(validateCraftOperationApproval({
    approval: unsigned, projectId: 'p1', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args, publicKey: TEST_KEYS.publicKeyPem, now
  }).valid, false);

  // Tampered scope / args / expiry rejected
  assert.equal(validateCraftOperationApproval({
    approval, projectId: 'p2', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args, publicKey: TEST_KEYS.publicKeyPem, now
  }).valid, false);
  assert.equal(validateCraftOperationApproval({
    approval, projectId: 'p1', runId: 'r1', app: 'effectcraft', toolName: 'export_sequence',
    args, publicKey: TEST_KEYS.publicKeyPem, now
  }).valid, false);
  assert.equal(validateCraftOperationApproval({
    approval, projectId: 'p1', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args: { sequenceId: 'other' }, publicKey: TEST_KEYS.publicKeyPem, now
  }).valid, false);
  assert.equal(validateCraftOperationApproval({
    approval, projectId: 'p1', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args, publicKey: TEST_KEYS.publicKeyPem, now: now + 600001
  }).valid, false);
  assert.equal(validateCraftOperationApproval({
    approval: null, projectId: 'p1', runId: 'r1', app: 'filmcraft', toolName: 'export_sequence',
    args, publicKey: TEST_KEYS.publicKeyPem, now
  }).valid, false);
});

test('craft operation approval enforces private key, actor, issuer, and bounded expiry', () => {
  assert.throws(() => createCraftOperationApproval({ projectId: 'p1', runId: 'r1', app: 'effectcraft', toolName: 'save_project', approvedBy: 'producer' }), /privateKey/);
  assert.throws(() => createCraftOperationApproval({ projectId: 'p1', runId: 'r1', app: 'effectcraft', toolName: 'save_project', approvedBy: 'producer', issuedBy: 'agent', privateKey: TEST_KEYS.privateKeyPem }), /human UI/);
  assert.throws(() => createCraftOperationApproval({ projectId: 'p1', runId: 'r1', app: 'effectcraft', toolName: 'save_project', approvedBy: '', privateKey: TEST_KEYS.privateKeyPem }), /approving actor/);
  assert.throws(() => createCraftOperationApproval({ projectId: 'p1', runId: 'r1', app: 'effectcraft', toolName: 'save_project', approvedBy: 'producer', privateKey: TEST_KEYS.privateKeyPem, expiresInMs: 7200000 }), /between 1 ms and 1 hour/);
  assert.throws(() => createCraftOperationApproval({ projectId: 'p1', runId: 'r1', app: 'aftereffects', toolName: 'save_project', approvedBy: 'producer', privateKey: TEST_KEYS.privateKeyPem }), /craft app/);
});

test('policy engine is deny-by-default and classifies side-effect parameters accurately', () => {
  assert.equal(classifyMcpToolCall({ serverId: 'effectcraft', toolName: 'get_project' }).requiresApproval, false);
  assert.equal(classifyMcpToolCall({ serverId: 'effectcraft', toolName: 'render_frame', args: { inline: true } }).requiresApproval, false);
  assert.equal(classifyMcpToolCall({ serverId: 'effectcraft', toolName: 'render_frame', args: { path: '/tmp/out.png' } }).requiresApproval, true);
  assert.equal(classifyMcpToolCall({ serverId: 'effectcraft', toolName: 'history', args: {} }).requiresApproval, false);
  assert.equal(classifyMcpToolCall({ serverId: 'effectcraft', toolName: 'history', args: { goto: 2 } }).requiresApproval, true);
  assert.equal(classifyMcpToolCall({ serverId: 'effectcraft', toolName: 'batch', args: { steps: [] } }).requiresApproval, true);
  assert.equal(classifyMcpToolCall({ serverId: 'effectcraft', toolName: 'run_script', args: { code: '1' } }).risk, 'script');
  assert.equal(classifyMcpToolCall({ serverId: 'filmcraft', toolName: 'command_run', args: { id: 'file.import' } }).requiresApproval, true);
  assert.equal(classifyMcpToolCall({ serverId: 'unknown-custom', toolName: 'anything' }).requiresApproval, true);

  // Unknown tool denied without approval
  const denied = authorizeMcpToolCall({ serverId: 'custom-server', toolName: 'read_maybe', args: {}, publicKey: TEST_KEYS.publicKeyPem });
  assert.equal(denied.allowed, false);
  assert.doesNotMatch(denied.guidance || '', /createCraftOperationApproval|createEffectCraftApproval/);
});

test('connectCraftMcp callTool is deny-by-default even when allowEdits is false', async () => {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { z } = await import('zod');

  let mutationCount = 0;
  const mockServer = new McpServer({ name: 'mock-ec', version: '0.24.1' });
  mockServer.tool('get_state', 'Read state', {}, async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }));
  mockServer.tool('execute_command', 'Mutate', { id: z.string() }, async () => {
    mutationCount += 1;
    return { content: [{ type: 'text', text: '{"mutated":true}' }] };
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mockServer.connect(serverTransport);

  const conn = await connectCraftMcp({
    app: 'effectcraft',
    mode: 'headless',
    command: 'mock-ec',
    args: ['mcp'],
    allowEdits: false, // default! Previously bypassed approval completely.
    approvalPublicKey: TEST_KEYS.publicKeyPem,
    transportFactory: () => clientTransport
  });
  try {
    // Allowlisted read-only call succeeds
    const readRes = await conn.callTool('get_state', {});
    assert.equal(readRes.content[0].text, '{"ok":true}');

    // Mutation call is DENIED when allowEdits is false (even with a valid signed approval)
    const approval = createCraftOperationApproval({
      projectId: 'p1', runId: 'r1', app: 'effectcraft', toolName: 'execute_command',
      args: { id: 'layer.newSolid' }, approvedBy: 'producer', privateKey: TEST_KEYS.privateKeyPem
    });
    await assert.rejects(() => conn.callTool('execute_command', { id: 'layer.newSolid' }, { approval, projectId: 'p1', runId: 'r1' }), /read-only/i);
    assert.equal(mutationCount, 0);
  } finally {
    await conn.close();
    await mockServer.close();
  }
});
