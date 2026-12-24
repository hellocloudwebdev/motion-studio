import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSecretStore } from './secret-store.mjs';

test('encrypted vault stores, retrieves, deletes, enforces env precedence and detects tampering', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-secrets-'));
  try {
    const store = createSecretStore({ platform: 'win32', vaultDir: dir, env: { EXISTING_KEY: 'from-env' } });
    assert.equal(store.backend, 'encrypted-vault');
    assert.deepEqual(await store.resolveSecret('EXISTING_KEY'), { source: 'env', value: 'from-env' });
    await store.setSecret('API_TOKEN_TEST', 'super-secret-value-123');
    const rawVault = await readFile(path.join(dir, 'vault.enc'), 'utf8');
    assert.doesNotMatch(rawVault, /super-secret-value-123/, 'vault file must not store plaintext secret');
    assert.equal(await store.getSecret('API_TOKEN_TEST'), 'super-secret-value-123');
    assert.deepEqual(await store.resolveSecret('API_TOKEN_TEST'), { source: 'encrypted-vault', value: 'super-secret-value-123' });
    await assert.rejects(() => store.getSecret('bad-lowercase'), /Secret name must match/);

    await store.deleteSecret('API_TOKEN_TEST');
    assert.equal(await store.getSecret('API_TOKEN_TEST'), null);

    await store.setSecret('TAMPER_CHECK', 'value-xyz');
    const parsed = JSON.parse(await readFile(path.join(dir, 'vault.enc'), 'utf8'));
    parsed.ciphertext = Buffer.from('corrupted').toString('base64');
    await writeFile(path.join(dir, 'vault.enc'), JSON.stringify(parsed));
    await assert.rejects(() => store.getSecret('TAMPER_CHECK'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('dispatches fixed-argv OS keychain commands on macOS and pipes stdin secret on Linux', async () => {
  const calls = [];
  const macStore = createSecretStore({
    platform: 'darwin',
    env: {},
    runner: (cmd, args, input) => { calls.push({ cmd, args, input }); return { status: 0, stdout: 'mac-tok\n' }; }
  });
  assert.equal(macStore.backend, 'macos-keychain');
  assert.equal(await macStore.getSecret('MAC_TOKEN'), 'mac-tok');
  await macStore.setSecret('MAC_TOKEN', 'abc');
  assert.equal(calls.some(c => c.cmd === 'security' && c.args[0] === 'add-generic-password'), true);

  const linuxCalls = [];
  const linuxStore = createSecretStore({
    platform: 'linux',
    env: {},
    runner: (cmd, args, input) => { linuxCalls.push({ cmd, args, input }); return { status: 0, stdout: 'lin-tok\n' }; }
  });
  assert.equal(linuxStore.backend, 'linux-libsecret');
  await linuxStore.setSecret('LIN_TOKEN', 'stdin-secret');
  const storeCall = linuxCalls.find(c => c.cmd === 'secret-tool' && c.args[0] === 'store');
  assert.ok(storeCall);
  assert.equal(storeCall.input, 'stdin-secret');
  assert.ok(!storeCall.args.includes('stdin-secret'), 'secret must be sent via stdin, never argv');
});
