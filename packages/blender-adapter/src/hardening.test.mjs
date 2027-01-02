import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  RECIPE_IMPLEMENTATION_KIND,
  RECIPE_IMPLEMENTATION_MAP,
  renderBlenderFrame,
  validatePngIntegrity
} from './index.mjs';
import { blenderToolchainAvailable, removeDirectoryWithRetries } from './test-support.mjs';

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); // structural integrity check validates lengths, IHDR, IEND, EOF
  return Buffer.concat([len, typeBuf, data, crc]);
}

test('Phase 8 PNG integrity validator catches truncated and corrupt frames', () => {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = makePngChunk('IHDR', Buffer.alloc(13));
  const idat = makePngChunk('IDAT', Buffer.from([1, 2, 3, 4]));
  const iend = makePngChunk('IEND', Buffer.alloc(0));
  const validPng = Buffer.concat([sig, ihdr, idat, iend]);

  assert.deepEqual(validatePngIntegrity(validPng), { valid: true, reason: null });
  assert.equal(validatePngIntegrity(validPng.subarray(0, 20)).valid, false);
  assert.equal(validatePngIntegrity(Buffer.concat([sig, ihdr, idat])).reason, 'missing-iend');
  assert.equal(validatePngIntegrity(Buffer.concat([sig, ihdr, idat, iend, Buffer.from([0])])).reason, 'trailing-bytes');
  assert.equal(validatePngIntegrity(Buffer.concat([sig, ihdr, idat.subarray(0, 10)])).reason, 'truncated-chunk');
  assert.equal(validatePngIntegrity(Buffer.from('not-a-png-file-at-all-1234567890123')).reason, 'bad-signature');
});

test('Phase 8 Blender recipes compile to native GeometryNodeTree graphs', () => {
  assert.equal(RECIPE_IMPLEMENTATION_KIND, 'geometry-nodes');
  assert.match(RECIPE_IMPLEMENTATION_MAP['scatter-grid'], /GeometryNodeMeshGrid/);
  assert.match(RECIPE_IMPLEMENTATION_MAP['radial-array'], /GeometryNodeCurvePrimitiveCircle/);
  assert.match(RECIPE_IMPLEMENTATION_MAP['bevel-extrude'], /GeometryNodeMeshBevel/);
  assert.match(RECIPE_IMPLEMENTATION_MAP['smooth-subdiv'], /GeometryNodeSubdivisionSurface/);
});

test('live Blender 5.x renders all 4 native Geometry Nodes recipes cleanly', async t => {
  if (!(await blenderToolchainAvailable())) return t.skip('Blender toolchain is required.');
  const recipes = [
    { recipe: 'smooth-subdiv', levels: 1 },
    { recipe: 'bevel-extrude', width: 0.1, segments: 2 },
    { recipe: 'scatter-grid', countX: 2, countY: 2, spacing: 2.5 },
    { recipe: 'radial-array', count: 4, radius: 2.5 }
  ];
  const root = await mkdtemp(path.join(os.tmpdir(), 'blender-gn-'));
  try {
    for (const gn of recipes) {
      const project = {
        project: { id: 'gn-test', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 160, height: 90 } },
        scenes: []
      };
      const scene = {
        id: 'gn-' + gn.recipe,
        durationFrames: 1,
        layers: [{ id: 'obj', kind: '3d', engineHint: 'blender', content: { primitive: 'cube', color: '#38bdf8', geometryNodes: gn } }]
      };
      const out = await renderBlenderFrame(project, scene, { projectRoot: root, frame: 0, threads: 2, quality: 'draft' });
      assert.equal(out.verified, true);
      assert.ok(out.bytes > 0);
    }
  } finally {
    await removeDirectoryWithRetries(root);
  }
});
