import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTypeScale, checkFontAvailability, detectTextScripts, discoverSystemFonts, estimateTextFit } from './typography.mjs';

test('calculateTypeScale scales roles proportionally with a 14 px floor', () => {
  const hd = calculateTypeScale({ width: 1920, height: 1080 });
  assert.equal(hd.scale, 1);
  assert.equal(hd.sizesPx.hero, 108);
  const tiny = calculateTypeScale({ width: 320, height: 180 });
  assert.equal(tiny.sizesPx.footnote, 14);
});

test('estimateTextFit detects wrapping overflow against box bounds', () => {
  assert.equal(estimateTextFit({ text: 'Hi', fontSizePx: 48, boxWidthPx: 400, boxHeightPx: 100 }).fits, true);
  assert.equal(estimateTextFit({ text: 'This headline is far too long for one narrow box', fontSizePx: 48, boxWidthPx: 200, boxHeightPx: 60 }).fits, false);
});

test('detectTextScripts identifies Latin and non-ASCII script blocks', () => {
  assert.deepEqual(detectTextScripts('Hello 2026'), ['latin']);
  assert.ok(detectTextScripts('Hello नमस्ते 世界').includes('devanagari'));
  assert.ok(detectTextScripts('Hello नमस्ते 世界').includes('cjk'));
  assert.ok(detectTextScripts('Launch 🚀').includes('emoji-or-symbol'));
});

test('checkFontAvailability resolves aliases, reports missing fonts, and flags non-ASCII glyph review', () => {
  const ok = checkFontAvailability({
    families: ['Segoe UI', { family: 'Arial' }],
    sampleText: 'Clean English copy',
    availableFonts: ['segoeui', 'arialbd']
  });
  assert.deepEqual(ok.missingFonts, []);
  assert.equal(ok.glyphCoverage, 'verified-ascii-only');
  assert.deepEqual(ok.issues, []);

  const missing = checkFontAvailability({
    families: ['CustomBrandFont', 'Arial'],
    sampleText: 'Launch 🚀 café',
    availableFonts: ['arial']
  });
  assert.deepEqual(missing.missingFonts, ['CustomBrandFont']);
  assert.equal(missing.glyphCoverage, 'fallback-review-required');
  assert.ok(missing.issues.some(item => item.code === 'FONT_UNAVAILABLE' && item.family === 'CustomBrandFont'));
  assert.ok(missing.issues.some(item => item.code === 'GLYPH_COVERAGE_REVIEW'));
});

test('checkFontAvailability stays honest when no font catalog is found', () => {
  const result = checkFontAvailability({ families: ['Inter'], sampleText: 'Hello', availableFonts: [] });
  assert.equal(result.glyphCoverage, 'unknown');
  assert.ok(result.issues.some(item => item.code === 'FONT_CATALOG_EMPTY'));
});

test('discoverSystemFonts safely ignores nonexistent directories', () => {
  const found = discoverSystemFonts({ dirs: ['/does/not/exist/motion-studio-fonts'] });
  assert.equal(found.size, 0);
});
