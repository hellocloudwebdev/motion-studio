import test from 'node:test';
import assert from 'node:assert/strict';
import {
  diffIrChanges,
  getWadaCatalogStats,
  getWadaPalette,
  listWadaPalettes,
  revertIrChanges,
  wcagContrastRatio
} from '../src/index.mjs';

test('Sanzo Wada offline palette catalog loads all 348 combinations and computes WCAG contrast', () => {
  const stats = getWadaCatalogStats();
  assert.equal(stats.colorCount, 159);
  assert.equal(stats.paletteCount, 348);
  assert.equal(stats.bySize[2] + stats.bySize[3] + stats.bySize[4], 348);

  const highContrast = listWadaPalettes({ size: 3, minContrast: 4.5, limit: 15 });
  assert.ok(highContrast.length > 0);
  assert.ok(highContrast.every(p => p.size === 3 && p.bestContrast >= 4.5));

  const first = getWadaPalette('wada-001');
  assert.ok(first && first.swatches.length === 2 && first.bestContrastPair.ratio >= 1);
  assert.equal(Math.round(wcagContrastRatio('#000000', '#ffffff')), 21);
});

test('selective undo reverts an earlier layer edit while keeping unrelated later edits', () => {
  const base = {
    schemaVersion: '1.0.0',
    project: { id: 'undo-demo', revision: 1 },
    scenes: [{
      id: 's1',
      durationFrames: 60,
      layers: [
        { id: 'title', kind: 'text', content: { text: 'Hello' } },
        { id: 'badge', kind: 'shape', style: { backgroundColor: '#ff0000' } }
      ]
    }]
  };

  // Step 1: change title text
  const step1 = structuredClone(base);
  step1.scenes[0].layers[0].content.text = 'Changed Title';
  const step1Changes = diffIrChanges(base, step1);

  // Step 2: change badge color (unrelated)
  const step2 = structuredClone(step1);
  step2.scenes[0].layers[1].style.backgroundColor = '#00ff00';

  // Revert step 1 on top of step 2 -> title reverts, badge stays green!
  const reverted = revertIrChanges(step2, step1Changes);
  assert.equal(reverted.ok, true);
  assert.equal(reverted.conflicts.length, 0);
  assert.equal(reverted.document.scenes[0].layers[0].content.text, 'Hello');
  assert.equal(reverted.document.scenes[0].layers[1].style.backgroundColor, '#00ff00');

  // If title changed AGAIN afterward, selective revert refuses cleanly with a conflict.
  const step3 = structuredClone(step2);
  step3.scenes[0].layers[0].content.text = 'Title v3';
  const conflict = revertIrChanges(step3, step1Changes);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflicts.length, 1);
  assert.equal(conflict.conflicts[0].target, 's1/title');
  assert.equal(conflict.document.scenes[0].layers[0].content.text, 'Title v3');
});
