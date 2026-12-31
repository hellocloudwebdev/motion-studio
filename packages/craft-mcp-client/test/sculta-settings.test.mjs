import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  SCULTA_DEFAULT_PACKAGE,
  buildScultaMcpInvocation,
  defaultCraftSettings,
  loadCraftSettings,
  resolveScultaCommand,
  runScultaEval,
  saveCraftSettings,
  validateAndNormalizeCraftSettings
} from '../src/index.mjs';

test('sculta defaults to opt-in disabled, persists settings atomically, and pins official npm package', async () => {
  const cfgDir = await mkdtemp(path.join(os.tmpdir(), 'ms-sculta-cfg-'));
  try {
    const def = defaultCraftSettings();
    assert.equal(def.sculta.enabled, false);
    assert.equal(def.sculta.mode, 'npx');
    assert.equal(def.sculta.npmPackage, SCULTA_DEFAULT_PACKAGE);
    assert.equal(def.sculta.defaultFormat, 'glb');
    assert.equal(def.sculta.timeoutMs, 0);

    // Disabled by default -> resolveScultaCommand returns unavailable cleanly.
    const disabledRes = resolveScultaCommand({ settings: def });
    assert.equal(disabledRes.available, false);
    assert.equal(disabledRes.source, 'disabled');

    // Save enabled config
    const saved = await saveCraftSettings({
      sculta: { enabled: true, mode: 'npx', npmPackage: 'sculta-3d@0.6.0', defaultFormat: 'step', defaultRenderSize: 768, autoLint: true }
    }, { configDir: cfgDir });
    const reloaded = await loadCraftSettings({ configDir: cfgDir });
    assert.equal(reloaded.sculta.enabled, true);
    assert.equal(reloaded.sculta.defaultFormat, 'step');
    assert.equal(reloaded.sculta.defaultRenderSize, 768);
    assert.equal(saved.sculta.npmPackage, 'sculta-3d@0.6.0');

    const cmd = resolveScultaCommand({ settings: reloaded, platform: 'win32' });
    assert.equal(cmd.available, true);
    assert.equal(cmd.command, 'npx.cmd');
    assert.deepEqual(cmd.baseArgs, ['-y', 'sculta-3d@0.6.0']);

    const mcp = buildScultaMcpInvocation({ settings: reloaded, rootDir: cfgDir, platform: 'linux' });
    assert.equal(mcp.command, 'npx');
    assert.deepEqual(mcp.args, ['-y', '-p', 'sculta-3d@0.6.0', 'sculta-mcp', '--root', path.resolve(cfgDir)]);
  } finally {
    await rm(cfgDir, { recursive: true, force: true });
  }
});

test('sculta rejects untrusted npm packages, disabled execution, and root escapes', async () => {
  assert.throws(() => validateAndNormalizeCraftSettings({ sculta: { npmPackage: 'evil-pkg@1.0.0' } }), /official npm package/);
  assert.throws(() => validateAndNormalizeCraftSettings({ sculta: { npmPackage: 'sculta-3d;echo hi' } }), /official npm package/);

  const root = await mkdtemp(path.join(os.tmpdir(), 'ms-sculta-root-'));
  try {
    await assert.rejects(() => runScultaEval({ code: 'x = box(1,1,1)', outputPath: path.join(root, 'x.glb'), rootDir: root }), /disabled/i);
    await assert.rejects(() => runScultaEval({
      code: 'x = box(1,1,1)',
      outputPath: path.join(root, '..', 'escape.glb'),
      rootDir: root,
      settings: { sculta: { enabled: true, mode: 'npx', npmPackage: 'sculta-3d@0.6.0', timeoutMs: 0 } }
    }), /escapes Sculta root directory/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
