import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// M1.9 secure token storage: env-first lookup, OS keychain on macOS/Linux
// (fixed-argv `security` / `secret-tool`, secret piped via stdin on Linux),
// and authenticated AES-256-GCM encrypted local vault on Windows or headless
// hosts without libsecret. Zero shell execution; secret values are never logged
// or interpolated into error messages.

const SERVICE_NAME = 'motion-studio';
const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const DEFAULT_VAULT_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');

function assertSecretName(name) {
  if (typeof name !== 'string' || !SECRET_NAME_PATTERN.test(name)) {
    throw new Error('Secret name must match /^[A-Z][A-Z0-9_]{1,63}$/.');
  }
  return name;
}

function defaultRunner(command, args, input) {
  return spawnSync(command, args, {
    shell: false,
    windowsHide: true,
    encoding: 'utf8',
    input: input === undefined ? undefined : String(input),
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
  });
}

async function ensureVaultKey(dir, env) {
  if (typeof env?.MOTION_STUDIO_VAULT_KEY === 'string' && env.MOTION_STUDIO_VAULT_KEY.length >= 16) {
    return env.MOTION_STUDIO_VAULT_KEY;
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(dir, '.vault-key');
  try {
    const existing = (await readFile(keyPath, 'utf8')).trim();
    if (existing.length >= 32) return existing;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const generated = randomBytes(32).toString('hex');
  const tmp = keyPath + '.tmp-' + process.pid;
  await writeFile(tmp, generated + '\n', { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, keyPath);
  await chmod(keyPath, 0o600).catch(() => {});
  return generated;
}

function encryptVault(entries, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(entries), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    schemaVersion: 1,
    algorithm: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64')
  }, null, 2) + '\n';
}

function decryptVault(raw, passphrase) {
  const envelope = JSON.parse(raw);
  if (envelope?.algorithm !== 'aes-256-gcm' || !envelope.salt || !envelope.iv || !envelope.tag || !envelope.ciphertext) {
    throw new Error('Encrypted secret vault format is invalid.');
  }
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const key = scryptSync(passphrase, salt, 32);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8'));
}

export function createSecretStore({ platform = process.platform, vaultDir = DEFAULT_VAULT_DIR(), env = process.env, runner = defaultRunner, preferVault = false } = {}) {
  const vaultFile = path.join(vaultDir, 'vault.enc');

  function detectBackend() {
    if (preferVault) return 'encrypted-vault';
    if (platform === 'darwin') return runner('security', ['-h'])?.status === 0 ? 'macos-keychain' : 'encrypted-vault';
    if (platform === 'linux') {
      const check = runner('which', ['secret-tool']);
      return check?.status === 0 ? 'linux-libsecret' : 'encrypted-vault';
    }
    return 'encrypted-vault';
  }

  async function readVaultEntries() {
    try {
      const raw = await readFile(vaultFile, 'utf8');
      const passphrase = await ensureVaultKey(vaultDir, env);
      return decryptVault(raw, passphrase);
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  async function writeVaultEntries(entries) {
    const passphrase = await ensureVaultKey(vaultDir, env);
    await mkdir(vaultDir, { recursive: true, mode: 0o700 });
    const tmp = vaultFile + '.tmp-' + process.pid + '-' + randomBytes(4).toString('hex');
    await writeFile(tmp, encryptVault(entries, passphrase), { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, vaultFile);
    await chmod(vaultFile, 0o600).catch(() => {});
  }

  const backend = detectBackend();

  return {
    backend,
    async getSecret(name) {
      const key = assertSecretName(name);
      if (backend === 'macos-keychain') {
        const res = runner('security', ['find-generic-password', '-s', SERVICE_NAME, '-a', key, '-w']);
        return res?.status === 0 ? String(res.stdout || '').replace(/\r?\n$/, '') : null;
      }
      if (backend === 'linux-libsecret') {
        const res = runner('secret-tool', ['lookup', 'service', SERVICE_NAME, 'name', key]);
        return res?.status === 0 ? String(res.stdout || '').replace(/\r?\n$/, '') : null;
      }
      const entries = await readVaultEntries();
      return typeof entries[key] === 'string' ? entries[key] : null;
    },
    async setSecret(name, value) {
      const key = assertSecretName(name);
      if (typeof value !== 'string' || !value.length) throw new Error('Secret value must be a non-empty string.');
      if (backend === 'macos-keychain') {
        const res = runner('security', ['add-generic-password', '-U', '-s', SERVICE_NAME, '-a', key, '-w', value]);
        if (res?.status !== 0) throw new Error('Failed to store secret ' + key + ' in macOS Keychain.');
        return { stored: true, backend, name: key };
      }
      if (backend === 'linux-libsecret') {
        const res = runner('secret-tool', ['store', '--label=Motion Studio ' + key, 'service', SERVICE_NAME, 'name', key], value);
        if (res?.status !== 0) throw new Error('Failed to store secret ' + key + ' in Linux Secret Service.');
        return { stored: true, backend, name: key };
      }
      const entries = await readVaultEntries();
      entries[key] = value;
      await writeVaultEntries(entries);
      return { stored: true, backend, name: key };
    },
    async deleteSecret(name) {
      const key = assertSecretName(name);
      if (backend === 'macos-keychain') {
        runner('security', ['delete-generic-password', '-s', SERVICE_NAME, '-a', key]);
        return { deleted: true, backend, name: key };
      }
      if (backend === 'linux-libsecret') {
        runner('secret-tool', ['clear', 'service', SERVICE_NAME, 'name', key]);
        return { deleted: true, backend, name: key };
      }
      const entries = await readVaultEntries();
      delete entries[key];
      await writeVaultEntries(entries);
      return { deleted: true, backend, name: key };
    },
    async resolveSecret(name) {
      const key = assertSecretName(name);
      if (typeof env?.[key] === 'string' && env[key].length > 0) return { source: 'env', value: env[key] };
      const value = await this.getSecret(key);
      return value ? { source: backend, value } : { source: null, value: null };
    }
  };
}
