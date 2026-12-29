import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  FINISHING_PRESETS,
  buildPostProcessShader,
  compileThreeJsScene,
  getObjectShaderPreset,
  validateDepthOfField,
  validateFinishingChain,
  validatePbrMaterial,
  validateThreeJsScene
} from './index.mjs';

function makeProject({ material = {}, shaderPreset, finishing, depthOfField, cloner } = {}) {
  return {
    schemaVersion: '1.0.0',
    project: { id: 'phase8-3d', name: 'Phase 8 3D', objective: 'Test GLSL finishing, PBR, DoF, cloner', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 640, height: 360 }, totalDurationFrames: 18, colorSpace: 'Rec.709' },
    creative: { concept: '3D finishing', audience: 'QA', message: 'Deterministic' },
    brand: { colors: { background: '#0b1020', accent: '#38bdf8' } },
    assets: [],
    scenes: [{
      id: 'p8-scene', name: 'P8 Scene', durationFrames: 18, intent: 'Showcase PBR + DoF + finishing',
      camera: { position: { x: 0, y: 0, z: 6 }, lookAt: { x: 0, y: 0, z: 0 }, fov: 45, ...(depthOfField ? { depthOfField } : {}) },
      ...(finishing ? { production: { finishing } } : {}),
      layers: [{
        id: 'hero', kind: '3d', engineHint: 'threejs',
        content: {
          primitive: 'torus',
          material,
          ...(shaderPreset ? { shaderPreset } : {}),
          ...(cloner ? { cloner } : {})
        }
      }]
    }],
    delivery: { targets: [{ id: 'master', format: 'mp4', width: 640, height: 360, frameRate: { numerator: 30, denominator: 1 } }] }
  };
}

test('all 5 GLSL finishing presets return structurally valid shaders', () => {
  assert.deepEqual([...FINISHING_PRESETS], ['glass', 'liquid', 'bloom', 'grain', 'chromatic-aberration']);
  for (const preset of FINISHING_PRESETS) {
    const sh = getObjectShaderPreset(preset, { intensity: 1.2, tint: '#6ee7b7' });
    assert.match(sh.vertex, /void\s+main\s*\(/);
    assert.match(sh.fragment, /void\s+main\s*\(/);
    const val = validateThreeJsScene(makeProject({ shaderPreset: preset }), 'p8-scene');
    assert.equal(val.valid, true, `${preset}: ${JSON.stringify(val.issues)}`);
    if (preset === 'glass') assert.equal(val.scene.objects[0].shader.transparent, true);
    else assert.equal(val.scene.objects[0].shader.transparent, undefined);
  }
  assert.throws(() => getObjectShaderPreset('unknown'), /Unsupported shader preset/);
});

test('validates PBR material, DoF, finishing chains, and rejects out-of-range inputs', () => {
  const pbr = validatePbrMaterial({ color: '#ff9900', metalness: 0.9, roughness: 0.1, clearcoat: 0.8, transmission: 0.5, ior: 1.52, emissive: '#112233', emissiveIntensity: 2 }, 'm1');
  assert.equal(pbr.clearcoat, 0.8);
  assert.throws(() => validatePbrMaterial({ metalness: 1.5 }, 'm1'), /between 0 and 1/);
  assert.throws(() => validatePbrMaterial({ ior: 5 }, 'm1'), /between 1 and 2.333/);

  const dof = validateDepthOfField({ enabled: true, focusDistance: 5.5, aperture: 0.04, maxBlur: 0.02 });
  assert.equal(dof.focusDistance, 5.5);
  assert.throws(() => validateDepthOfField({ focusDistance: -1 }), /positive finite/);

  const chain = validateFinishingChain([{ preset: 'bloom', intensity: 0.9 }, { preset: 'grain', amount: 0.2 }, { preset: 'chromatic-aberration', offset: 0.005 }]);
  const pp = buildPostProcessShader(chain, dof);
  assert.deepEqual(pp.activePresets, ['bloom', 'grain', 'chromatic-aberration']);
  assert.equal(pp.uniforms.uDofEnabled, 1.0);
  assert.throws(() => validateFinishingChain([{ preset: 'nope' }]), /supported preset/);
});

test('compiles Three.js scene with MeshPhysicalMaterial, post-process GLSL pass, DoF DepthTexture, and 3D cloner', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-three-p8-'));
  try {
    const project = makeProject({
      material: { color: '#70e0cc', metalness: 0.85, roughness: 0.15, clearcoat: 0.9, transmission: 0.35, ior: 1.45 },
      depthOfField: { enabled: true, focusDistance: 6, aperture: 0.03, maxBlur: 0.015 },
      finishing: [{ preset: 'bloom', intensity: 0.8 }, { preset: 'liquid', intensity: 0.3 }, { preset: 'grain', amount: 0.25 }, { preset: 'chromatic-aberration', offset: 0.004 }],
      cloner: { mode: 'grid', count: 6, cols: 3, spacingX: 2, spacingY: 2, seed: 42, jitter: 0.1 }
    });
    const compiled = await compileThreeJsScene(project, 'p8-scene', { projectRoot: root });
    const html = await readFile(compiled.htmlPath, 'utf8');
    assert.match(html, /MeshPhysicalMaterial/);
    assert.match(html, /WebGLRenderTarget/);
    assert.match(html, /DepthTexture/);
    assert.match(html, /timeUniforms/);
    const encoded = html.match(/atob\('([^']+)'\)/)?.[1];
    const spec = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    assert.equal(spec.objects[0].cloner.instances.length, 6);
    assert.equal(spec.postProcess.uniforms.uDofEnabled, 1);
    assert.deepEqual(spec.postProcess.activePresets, ['bloom', 'liquid', 'grain', 'chromatic-aberration']);
    assert.doesNotMatch(html, /https?:\/\//);
  } finally { await rm(root, { recursive: true, force: true }); }
});
