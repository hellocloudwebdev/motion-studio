import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildFontVariationCss,
  buildMotionPathData,
  compileHyperFramesProject,
  renderSplitTextMarkup,
  renderSvgTextMarkup,
  sampleMotionPath,
  sanitizeSvgPathD,
  splitTextIntoUnits
} from './index.mjs';

const baseProject = layers => ({
  schemaVersion: '1.0.0',
  project: { id: 'phase8-hf', name: 'Phase 8 HF', objective: 'Test advanced motion', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 1920, height: 1080 }, totalDurationFrames: 90 },
  creative: { concept: 'Advanced motion', audience: 'QA', message: 'Deterministic' },
  brand: { colors: { background: '#101010' }, fonts: { display: 'Inter' } },
  assets: [],
  scenes: [{ id: 'scene-1', name: 'Motion', intent: 'Verify Phase 8', durationFrames: 90, layers }],
  delivery: { targets: [{ id: 'master', format: 'mp4', width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 } }] }
});

test('splitText supports chars, words, lines, XML escaping, and cap warnings', () => {
  assert.deepEqual(splitTextIntoUnits('Hi', 'chars').units, ['H', 'i']);
  assert.deepEqual(splitTextIntoUnits('Hello  Motion\nStudio', 'words').units, ['Hello', 'Motion', 'Studio']);
  assert.deepEqual(splitTextIntoUnits('A\nB\nC', 'lines').units, ['A', 'B', 'C']);

  const escaped = renderSplitTextMarkup('<Hi & Go>', { mode: 'words' });
  assert.match(escaped.html, /&lt;Hi/);
  assert.match(escaped.html, /&amp;/);
  assert.equal(escaped.count, 3);
  assert.equal(escaped.warnings.length, 0);

  const capped = renderSplitTextMarkup('abcdefghij', { mode: 'chars' }, { maxUnits: 4 });
  assert.equal(capped.count, 4);
  assert.equal(capped.warnings[0].code, 'TEXT_SPLIT_CAPPED');
});

test('variable font CSS serialization filters invalid tags and clamps numeric axes', () => {
  assert.equal(buildFontVariationCss({ wght: 650, wdth: 112.5, 'bad-tag!': 10, slnt: 'NaN' }), '"wght" 650, "wdth" 112.5');
  assert.equal(buildFontVariationCss({ wght: 99999 }), '"wght" 10000');
  assert.equal(buildFontVariationCss(null), null);
});

test('offline motion path sampling handles lines, cubics, autoRotate, and injection rejection', () => {
  assert.equal(sanitizeSvgPathD('M 0 0 L 100 0'), 'M 0 0 L 100 0');
  assert.equal(sanitizeSvgPathD('javascript:alert(1)'), null);
  assert.equal(sanitizeSvgPathD('L 10 10'), null);

  const mid = sampleMotionPath({ d: 'M 0 0 L 100 0' }, 0.5);
  assert.deepEqual(mid, { x: 50, y: 0, angleDeg: 0 });

  const curve = sampleMotionPath({ d: 'M 0 0 C 0 100 100 100 100 0', autoRotate: true }, 0.5);
  assert.ok(Math.abs(curve.x - 50) < 1);
  assert.ok(curve.y > 50);

  const sampled = buildMotionPathData({ points: [{ x: 0, y: 0 }, { x: 0, y: 100 }], autoRotate: true }, { samples: 4 });
  assert.equal(sampled.length, 5);
  assert.equal(sampled[0].rotation, 90);
  assert.equal(sampled[4].y, 100);
});

test('structured SVG text and textPath escape untrusted strings', () => {
  const out = renderSvgTextMarkup({
    transform: { width: 800, height: 200 },
    content: { text: '<Arc & Curve>', textPath: 'M 10 100 Q 400 10 790 100', fill: 'javascript:bad', stroke: '#38bdf8', strokeWidth: 2, fontSize: 48 }
  }, 'layer-arc');
  assert.match(out, /<textPath href="#layer-arc-tp"/);
  assert.match(out, /&lt;Arc &amp; Curve&gt;/);
  assert.doesNotMatch(out, /javascript:/);
  assert.match(out, /fill="#ffffff"/);
});

test('compiles split text, variable fonts, motion path, SVG text, and procedural cloner end-to-end', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-hf-p8-'));
  try {
    const project = baseProject([
      {
        id: 'hero-split', kind: 'text', engineHint: 'hyperframes',
        content: { text: 'Motion Studio' },
        typography: { family: 'Inter', sizePx: 72, variationSettings: { wght: 800, wdth: 110 }, splitText: { mode: 'words', staggerFrames: 3, preset: 'fade-up' } },
        transform: { x: 120, y: 160, width: 900, height: 140 },
        motion: { path: { d: 'M 0 0 C 80 -60 160 60 240 0', autoRotate: true } }
      },
      {
        id: 'arc-svg', kind: 'svg', engineHint: 'hyperframes',
        content: { svgText: { text: 'Along Path', path: 'M 20 120 Q 300 20 580 120', fill: '#f8fafc', fontSize: 44 } },
        transform: { x: 120, y: 360, width: 600, height: 180 }
      },
      {
        id: 'bad-svg', kind: 'svg', engineHint: 'hyperframes',
        content: '<svg><script>alert(1)</script></svg>',
        transform: { x: 0, y: 0, width: 200, height: 100 }
      },
      {
        id: 'dot-cloner', kind: 'shape', engineHint: 'hyperframes',
        transform: { x: 960, y: 540, width: 32, height: 32 },
        style: { backgroundColor: '#38bdf8', borderRadius: 16 },
        cloner: { mode: 'radial', count: 6, radius: 120, staggerFrames: 2 }
      }
    ]);
    const res = await compileHyperFramesProject(project, { outputDir: dir, sourceRoot: process.cwd() });
    const html = await readFile(path.join(dir, 'scenes', 'scene-1.html'), 'utf8');
    assert.match(html, /font-variation-settings:&quot;wght&quot; 800, &quot;wdth&quot; 110/);
    assert.match(html, /data-split-mode="words"/);
    assert.match(html, /ms-split-word/);
    assert.match(html, /data-motion-path=/);
    assert.match(html, /data-motion-path-autorotate="1"/);
    assert.match(html, /<textPath href="#scene-1-arc-svg-tp"/);
    assert.doesNotMatch(html, /alert\(1\)/);
    assert.ok(res.warnings.some(w => w.code === 'SVG_RAW_MARKUP_BLOCKED' && w.layerId === 'bad-svg'));
    assert.match(html, /data-cloner-mode="radial" data-cloner-count="6"/);
    assert.match(html, /data-clone-index="5"/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
