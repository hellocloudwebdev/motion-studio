import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHyperFramesAdapter } from '../../hyperframes-adapter/src/index.mjs';
import { createThreeJsAdapter } from '../../threejs-adapter/src/index.mjs';
import { createBlenderAdapter } from '../../blender-adapter/src/index.mjs';
import { createEffectCraftAdapter } from '../../effectcraft-adapter/src/index.mjs';
import { dispatchEngineRender } from '../../render-manager/src/engine-runners.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SAMPLE = JSON.parse(readFileSync(path.join(REPO_ROOT, 'templates/startup-ad/project.json'), 'utf8'));

test('all 4 active adapters expose defineAdapter 5-method lifecycle (validate/prepare/render/cancel/dispose)', async () => {
  const factories = [
    ['hyperframes', createHyperFramesAdapter],
    ['threejs', createThreeJsAdapter],
    ['blender', createBlenderAdapter],
    ['effectcraft', createEffectCraftAdapter]
  ];

  for (const [key, factory] of factories) {
    const adapter = await factory({
      renderFn: async () => ({ verified: true, engine: key })
    });
    assert.equal(adapter.manifest.engineKey, key);
    for (const method of ['validate', 'prepare', 'render', 'cancel', 'dispose']) {
      assert.equal(typeof adapter.implementation[method], 'function', `${key} missing ${method}()`);
    }
    const val = adapter.implementation.validate(SAMPLE);
    assert.equal(val.valid, true, `${key} validate failed on startup-ad`);
    const prep = await adapter.implementation.prepare(SAMPLE, { sceneId: SAMPLE.scenes[0].id });
    assert.equal(prep.ready, true, `${key} prepare failed`);
    const rendered = await adapter.implementation.render(SAMPLE, { sceneId: SAMPLE.scenes[0].id });
    assert.equal(rendered.verified, true, `${key} render failed`);
    assert.deepEqual(adapter.implementation.cancel('test'), { cancelled: true });
    assert.deepEqual(adapter.implementation.dispose(), { disposed: true });
  }
});

test('dispatchEngineRender always calls dispose() in finally even when adapter render throws', async () => {
  let disposed = false;
  const adapter = await createThreeJsAdapter({
    renderFn: async () => { throw new Error('Simulated WebGL failure'); }
  });
  const wrapped = {
    ...adapter,
    implementation: {
      ...adapter.implementation,
      dispose() {
        disposed = true;
        return { disposed: true };
      }
    }
  };
  await assert.rejects(
    () => dispatchEngineRender('threejs', { project: SAMPLE, projectDir: '/tmp', job: { id: 'rjob-x', quality: 'draft' } }, { adapters: { threejs: wrapped } }),
    /Simulated WebGL failure/
  );
  assert.equal(disposed, true, 'dispose() must always execute in finally');
});
