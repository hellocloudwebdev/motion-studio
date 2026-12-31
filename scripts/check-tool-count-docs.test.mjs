import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readRepoFile(relPath) {
  return readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function registeredToolNames(relPath) {
  const source = readRepoFile(relPath);
  return [...source.matchAll(/server\.tool\(\s*'([^']+)'/g)].map(match => match[1]);
}

test('documented MCP tool counts, package counts, and creative-adapter statuses match source', () => {
  const videoTools = registeredToolNames('servers/mcp-server/src/register-tools.mjs');
  const renderTools = registeredToolNames('servers/mcp-server/src/register-render-tools.mjs');
  const effectcraftTools = registeredToolNames('packages/effectcraft-mcp-server/src/index.mjs');
  const filmcraftTools = registeredToolNames('packages/filmcraft-mcp-server/src/index.mjs');

  assert.equal(videoTools.length, 56, `Expected 56 video.* tools, found ${videoTools.length}`);
  assert.ok(videoTools.every(name => name.startsWith('video.')), 'All register-tools.mjs tools must use video.* prefix');
  assert.equal(renderTools.length, 8, `Expected 8 render.* tools, found ${renderTools.length}`);
  assert.ok(renderTools.every(name => name.startsWith('render.')), 'All register-render-tools.mjs tools must use render.* prefix');
  assert.equal(effectcraftTools.length, 25, `Expected 25 effectcraft.* tools, found ${effectcraftTools.length}`);
  assert.ok(effectcraftTools.every(name => name.startsWith('effectcraft.')), 'All effectcraft tools must use effectcraft.* prefix');
  assert.equal(filmcraftTools.length, 28, `Expected 28 filmcraft.* tools, found ${filmcraftTools.length}`);
  assert.ok(filmcraftTools.every(name => name.startsWith('filmcraft.')), 'All filmcraft tools must use filmcraft.* prefix');

  const totalTools = videoTools.length + renderTools.length + effectcraftTools.length + filmcraftTools.length;
  assert.equal(totalTools, 117);

  const packageCount = readdirSync(path.join(REPO_ROOT, 'packages'), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).length;
  assert.equal(packageCount, 29, `Expected 29 package directories, found ${packageCount}`);

  const docPaths = [
    'AGENTS.md',
    'BUILD-REPORT.md',
    'skills/video-production/SKILL.md',
    'docs/TECHNICAL-DEBT.md'
  ];

  const packageDocPaths = new Set(['AGENTS.md', 'BUILD-REPORT.md', 'docs/TECHNICAL-DEBT.md']);

  for (const relPath of docPaths) {
    const text = readRepoFile(relPath);
    assert.ok(text.includes(String(videoTools.length)), `${relPath} must document ${videoTools.length} video.* tools`);
    assert.ok(text.includes('render.*'), `${relPath} must document render.* tools`);
    assert.ok(text.includes(String(renderTools.length)), `${relPath} must document ${renderTools.length} render.* tools`);
    assert.ok(text.includes(String(effectcraftTools.length)), `${relPath} must document ${effectcraftTools.length} effectcraft.* tools`);
    assert.ok(text.includes(String(filmcraftTools.length)), `${relPath} must document ${filmcraftTools.length} filmcraft.* tools`);
    assert.ok(text.includes(String(totalTools)), `${relPath} must document ${totalTools} total studio MCP tools`);
    if (packageDocPaths.has(relPath)) {
      assert.ok(text.includes(String(packageCount)), `${relPath} must document ${packageCount} packages`);
    }
    assert.match(text, /pixijs.*remotion.*capability-gated stubs/i, `${relPath} must mark pixijs/remotion as capability-gated stubs`);
    assert.match(text, /lottie.*rive.*offline validators\/mappers/i, `${relPath} must mark lottie/rive as offline validators/mappers`);
  }

  for (const relPath of ['AGENTS.md', 'BUILD-REPORT.md', 'skills/video-production/SKILL.md']) {
    const text = readRepoFile(relPath);
    assert.doesNotMatch(text, /\b41\s+(?:MCP\s+)?tools\b/i, `${relPath} contains stale 41-tool count`);
    assert.doesNotMatch(text, /\b24\s+committed\b/i, `${relPath} contains stale 24-package count`);
    assert.doesNotMatch(text, /\b26\s+(?:total|dirs)\b/i, `${relPath} contains stale 26-package count`);
    assert.doesNotMatch(text, /\b23\s*\+\s*27\s+tools\b/i, `${relPath} contains stale 23+27 tool count`);
  }
});
