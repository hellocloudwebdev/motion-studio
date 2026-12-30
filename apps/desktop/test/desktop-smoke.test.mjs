import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_PATH = path.join(DESKTOP_ROOT, 'src', 'main.mjs');
const PRELOAD_PATH = path.join(DESKTOP_ROOT, 'src', 'preload.cjs');
const PKG_PATH = path.join(DESKTOP_ROOT, 'package.json');

test('desktop shell enforces all Electron security invariants and valid packaging config', () => {
  assert.equal(existsSync(MAIN_PATH), true);
  assert.equal(existsSync(PRELOAD_PATH), true);
  assert.equal(existsSync(PKG_PATH), true);

  const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf8'));
  assert.equal(pkg.main, 'src/main.mjs');
  assert.equal(pkg.type, 'module');
  assert.ok(pkg.devDependencies?.electron, 'electron devDependency must be pinned');

  const mainSrc = readFileSync(MAIN_PATH, 'utf8');
  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /sandbox:\s*true/);
  assert.match(mainSrc, /webSecurity:\s*true/);
  assert.match(mainSrc, /ELECTRON_RUN_AS_NODE:\s*'1'/);
  assert.match(mainSrc, /shell:\s*false/);
  assert.match(mainSrc, /randomBytes\(32\)/);
  assert.match(mainSrc, /parsed\.protocol !== 'https:'/);
  assert.match(mainSrc, /!senderUrl\.startsWith\(runtimeOrigin\)/);
  assert.doesNotMatch(mainSrc, /--no-sandbox/);
  assert.doesNotMatch(mainSrc, /(?<![.\w])exec(?:Sync)?\s*\(/);

  const preloadSrc = readFileSync(PRELOAD_PATH, 'utf8');
  assert.match(preloadSrc, /contextBridge\.exposeInMainWorld/);
  assert.doesNotMatch(preloadSrc, /node:fs/);
  assert.doesNotMatch(preloadSrc, /childProcess|spawn\(/i);
  assert.doesNotMatch(preloadSrc, /ipcRenderer\.on\([^)]*eval/i);
});
