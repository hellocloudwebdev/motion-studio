import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cssPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/styles.css');

function parseBlockVars(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(escaped + '\\s*\\{([\\s\\S]*?)\\}').exec(css);
  assert.ok(match, 'Missing CSS block for ' + selector);
  const vars = {};
  for (const [, name, value] of match[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[name] = value.trim();
  }
  return vars;
}

function hexToRgb(hex) {
  let clean = hex.replace('#', '').trim();
  if (clean.length === 3) clean = clean.split('').map(c => c + c).join('');
  assert.match(clean, /^[0-9a-f]{6}$/i, 'Expected 6-digit hex color, got ' + hex);
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
}

function parseRgba(value) {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)$/i.exec(value);
  assert.ok(m, 'Unsupported color value: ' + value);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], a: m[4] === undefined ? 1 : Number(m[4]) };
}

function blend(fgRgb, bgRgb, alpha) {
  return fgRgb.map((c, i) => Math.round(c * alpha + bgRgb[i] * (1 - alpha)));
}

function luminance([r, g, b]) {
  const ch = [r, g, b].map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrast(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('Studio dark and light CSS tokens meet WCAG AA (4.5:1) across all surfaces and soft status tags', async () => {
  const css = await readFile(cssPath, 'utf8');
  const dark = parseBlockVars(css, ':root');
  const light = parseBlockVars(css, 'body[data-theme="light"]');
  const surfaces = ['--canvas', '--sidebar', '--elevated', '--surface-2', '--hover'];
  const textTokens = ['--text', '--text-2', '--text-3', '--accent', '--ok', '--warn', '--err'];

  for (const [themeName, tokens] of [['dark', dark], ['light', light]]) {
    for (const fgKey of textTokens) {
      const fg = hexToRgb(tokens[fgKey]);
      for (const bgKey of surfaces) {
        const bg = hexToRgb(tokens[bgKey]);
        const ratio = contrast(fg, bg);
        assert.ok(ratio >= 4.5, `${themeName} ${fgKey} (${tokens[fgKey]}) on ${bgKey} (${tokens[bgKey]}) = ${ratio.toFixed(2)} < 4.5`);
      }
    }
    for (const sem of ['ok', 'warn', 'err', 'accent']) {
      const soft = parseRgba(tokens[`--${sem}-soft`]);
      const bg = blend(soft.rgb, hexToRgb(tokens['--elevated']), soft.a);
      const ratio = contrast(hexToRgb(tokens[`--${sem}`]), bg);
      assert.ok(ratio >= 4.5, `${themeName} --${sem} on --${sem}-soft/elevated = ${ratio.toFixed(2)} < 4.5`);
    }
    const stopRatio = contrast(hexToRgb(tokens['--canvas']), hexToRgb(tokens['--err']));
    assert.ok(stopRatio >= 4.5, `${themeName} stop button (--canvas on --err) = ${stopRatio.toFixed(2)} < 4.5`);
  }
});
