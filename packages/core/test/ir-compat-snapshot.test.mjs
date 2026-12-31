import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CURRENT_IR_SCHEMA_VERSION,
  validateProject,
  migrateProject,
  serializeProject,
  deserializeProject,
  projectIrSha256,
  validateExtensionNamespace
} from '../src/index.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PROJECTS_DIR = path.join(REPO_ROOT, 'packages/core/test/fixtures/ir-compat');

// Frozen Phase 0 baseline snapshot for all 18 Canonical Video IR fixtures (extracted to test/fixtures/ir-compat/*/project.json).
// Two historical fixtures are intentionally invalid under strict validation and remain untouched:
// - blender-contract-fixtures: scene duration exceeds project totalDurationFrames
// - footage-ingest-fixture: missing creative brief metadata
const FROZEN_IR_FIXTURES = Object.freeze({
  'audio-reactive-demo': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '6e9fc939e75f9c2769f971ae8c5b0e87f202d2db4c4a183b04ee624ea27414e8'
  },
  'blender-contract-fixtures': {
    schemaVersion: '1.0.0',
    valid: false,
    errorCodes: ['SCENES_EXCEED_PROJECT_DURATION', 'SCENE_EXCEEDS_PROJECT_DURATION'],
    sha256: 'cfa1a4fecf5e59d834f86b5fb5391b8097bd0179220ca2da02b2d69f10261414'
  },
  'blender-smoke': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '81776870e32a56b2d6e5b5ed83c4f96c2103f552b39995c90eb5cd459e8936d8'
  },
  'data-viz-acceptance': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '34ec40db24adfb1ee06037cf9676a20a7956aced64dd1c64adb24cf0e14b6799'
  },
  'footage-ingest-fixture': {
    schemaVersion: '1.0.0',
    valid: false,
    errorCodes: ['CREATIVE_BRIEF_MISSING'],
    sha256: '4e29c4e337454e2e7983ade1bb45aac36f8b56ca596ad45357c7b687e15e5d10'
  },
  'kinetic-type-acceptance': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '499a4762b6798a648233ca3adc2f4c079dac5e2f2f340d33820298b371d255b4'
  },
  'mixed-2d3d-acceptance': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '16bafb025e8d4029acaacaf47e04b9f0e91d8e93cd1e1336639436ba5c5a864b'
  },
  'mixed-2d3d-acceptance-2d-control': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '99b82d74ebda6e070287d4dbb5e30a66d366532b9cb59348f35b05ffd5ae6d07'
  },
  'motion-lab-001': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: 'd9ff9704752b5d55392539363e21952dc49a3e68de0cccf0a5d039576ac135c1'
  },
  'motion-lab-mcp-verify': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '25818aad4a4009b34f2205dee00fdc3ca922fdb0bc904a17e367004a97d07a80'
  },
  'narrated-float-acceptance': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: 'ae4d837ab2db104194c177185ed151c830167d045c631e392a4eda65eec16597'
  },
  'narrated-jcut-acceptance': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: 'b46f5a92784724666885856b075cd48ab0d4fc76becfd9c1f405212c25a3820b'
  },
  'offline-narrated-explainer': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '3c2f9e1f98c0f2a856948900068b5041731d25d214f5df6e94d4d583d29a90e1'
  },
  'offline-narrated-explainer-18s': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '5566d4788e1a3cbd3fd20345059eec7bbd66e1339763c01dcba539dee9cbba39'
  },
  'offline-narrated-explainer-18s-fish': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '3ba52a72c97a1edb3a67063ffde98fb24aa4672bca8ff6cba0ac1906776edf28'
  },
  'provider-demo': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: '176ec91f10917a1be93277e1170f7e7d8556ab026a29fd73c229629f046d63f6'
  },
  'startup-ad-acceptance-24s': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: 'eae902538883f11bea85bbcedd84a36c6e7d1f1de27a7cb74f26dc31ee73d8c8'
  },
  'startup-ad-acceptance-24s-sapi-backup': {
    schemaVersion: '1.0.0',
    valid: true,
    errorCodes: [],
    sha256: 'b014a5ad8ce551fd1dd33be96c04cf281df701d30b7724e4d511202f076c239f'
  }
});

function discoverProjectFixtures() {
  return readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .filter(name => existsSync(path.join(PROJECTS_DIR, name, 'project.json')))
    .sort();
}

test('all 18 Canonical Video IR fixtures match the frozen Phase 0 snapshot', () => {
  const discovered = discoverProjectFixtures();
  const expectedNames = Object.keys(FROZEN_IR_FIXTURES).sort();
  assert.equal(expectedNames.length, 18);
  assert.deepEqual(discovered, expectedNames);

  for (const name of discovered) {
    const file = path.join(PROJECTS_DIR, name, 'project.json');
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    const expected = FROZEN_IR_FIXTURES[name];

    assert.equal(doc.schemaVersion, expected.schemaVersion, `${name}: schemaVersion mismatch`);
    const hash = projectIrSha256(doc);
    assert.equal(hash, expected.sha256, `${name}: projectIrSha256 drift`);

    const validation = validateProject(doc);
    assert.equal(validation.valid, expected.valid, `${name}: validateProject.valid mismatch`);
    const errorCodes = [...new Set(validation.issues.filter(i => i.severity === 'error').map(i => i.code))].sort();
    assert.deepEqual(errorCodes, expected.errorCodes, `${name}: validation error codes mismatch`);

    const migrated = migrateProject(doc);
    assert.equal(migrated.migrated, false, `${name}: 1.0.0 fixture must not trigger migration`);
    assert.deepEqual(migrated.applied, []);
    assert.equal(migrated.fromVersion, CURRENT_IR_SCHEMA_VERSION);
    assert.equal(migrated.toVersion, CURRENT_IR_SCHEMA_VERSION);
    assert.equal(projectIrSha256(migrated.project), expected.sha256, `${name}: migrateProject changed IR hash`);

    const serialized = serializeProject(doc);
    const roundTripped = deserializeProject(serialized);
    assert.deepEqual(roundTripped.project, doc, `${name}: serialize/deserialize round-trip altered document`);
    assert.equal(projectIrSha256(roundTripped.project), expected.sha256, `${name}: round-trip changed IR hash`);
  }
});

test('legacy 0.9.0 -> 1.0.0 migration is lossless, pure, and preserves namespaced extensions', () => {
  const legacy = {
    schemaVersion: '0.9.0',
    project: {
      id: 'legacy-compat-check',
      name: 'Legacy Compat Check',
      objective: 'Verify lossless 0.9.0 to 1.0.0 migration.',
      fps: 29.97,
      durationSeconds: 4,
      canvas: { width: 1920, height: 1080, pixelAspectRatio: 1, safeAreaPercent: 5 },
      colorSpace: 'Rec.709',
      revision: 1
    },
    creative: {
      concept: 'Compatibility check.',
      audience: 'QA.',
      message: 'Preserved.'
    },
    assets: [],
    scenes: [
      { id: 'scene-01', name: 'Intro', durationSeconds: 4, intent: 'Open', layers: [] }
    ],
    extensions: {
      'motion.custom': { tag: 'preserve-me', weight: 7 }
    },
    delivery: {
      primaryTargetId: 'master',
      targets: [
        { id: 'master', format: 'mp4', width: 1920, height: 1080, frameRate: { numerator: 30000, denominator: 1001 } }
      ]
    }
  };
  const beforeHash = projectIrSha256(legacy);

  const result = migrateProject(legacy);
  assert.equal(projectIrSha256(legacy), beforeHash, 'migrateProject must not mutate the input object');
  assert.equal(result.migrated, true);
  assert.deepEqual(result.applied, ['0.9.0->1.0.0']);
  assert.equal(result.project.schemaVersion, '1.0.0');
  assert.deepEqual(result.project.project.frameRate, { numerator: 30000, denominator: 1001 });
  assert.equal(result.project.project.totalDurationFrames, 120);
  assert.equal(result.project.scenes[0].durationFrames, 120);
  assert.deepEqual(result.project.extensions['motion.custom'], { tag: 'preserve-me', weight: 7 });
  assert.equal(validateExtensionNamespace('motion.custom', result.project.extensions['motion.custom']).valid, true);
  assert.equal(result.validation.valid, true);
  assert.equal(deserializeProject(serializeProject(legacy), { autoMigrate: true }).validation.valid, true);
});
