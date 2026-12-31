// Offline Sanzo Wada color palette lookup (348 curated 2-, 3-, and 4-color
// combinations from references/wada-palettes.json, MIT via Phantom-Con-Artist/jatraa).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WADA_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../references/wada-palettes.json');

let cachedData = null;

function loadWada() {
  if (cachedData) return cachedData;
  const raw = JSON.parse(readFileSync(WADA_PATH, 'utf8'));
  const colors = Array.isArray(raw?.colors) ? raw.colors : [];
  const combinations = Array.isArray(raw?.combinations) ? raw.combinations : [];
  const palettes = combinations.map((indices, idx) => ({
    id: `wada-${String(idx + 1).padStart(3, '0')}`,
    index: idx,
    size: indices.length,
    swatches: indices
      .filter(i => Number.isInteger(i) && i >= 0 && i < colors.length)
      .map(i => ({ index: i, name: colors[i][0], hex: String(colors[i][1]).toLowerCase() }))
  }));
  cachedData = Object.freeze({ colors, palettes });
  return cachedData;
}

function relativeLuminance(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
  if (!m) return 0;
  const ch = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)].map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

export function wcagContrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function listWadaPalettes({ size, query, minContrast, limit = 20 } = {}) {
  const { palettes } = loadWada();
  const q = typeof query === 'string' && query.trim() ? query.trim().toLowerCase() : null;
  const out = [];
  for (const p of palettes) {
    if (size && p.size !== Number(size)) continue;
    if (q && !p.swatches.some(s => s.name.toLowerCase().includes(q) || s.hex.includes(q))) continue;
    let bestContrast = 1;
    for (let i = 0; i < p.swatches.length; i += 1) {
      for (let j = i + 1; j < p.swatches.length; j += 1) {
        const c = wcagContrastRatio(p.swatches[i].hex, p.swatches[j].hex);
        if (c > bestContrast) bestContrast = c;
      }
    }
    if (Number.isFinite(minContrast) && bestContrast < minContrast) continue;
    out.push({ ...p, bestContrast: Number(bestContrast.toFixed(2)) });
    if (out.length >= Math.max(1, Math.min(348, Number(limit) || 20))) break;
  }
  return out;
}

export function getWadaPalette(id) {
  const { palettes } = loadWada();
  const norm = String(id || '').trim().toLowerCase();
  const match = palettes.find(p => p.id === norm || String(p.index + 1) === norm);
  if (!match) return null;
  let bestPair = null;
  for (let i = 0; i < match.swatches.length; i += 1) {
    for (let j = i + 1; j < match.swatches.length; j += 1) {
      const ratio = Number(wcagContrastRatio(match.swatches[i].hex, match.swatches[j].hex).toFixed(2));
      if (!bestPair || ratio > bestPair.ratio) bestPair = { a: match.swatches[i].hex, b: match.swatches[j].hex, ratio };
    }
  }
  return { ...match, bestContrastPair: bestPair };
}

export function getWadaCatalogStats() {
  const { colors, palettes } = loadWada();
  return {
    colorCount: colors.length,
    paletteCount: palettes.length,
    bySize: {
      2: palettes.filter(p => p.size === 2).length,
      3: palettes.filter(p => p.size === 3).length,
      4: palettes.filter(p => p.size === 4).length
    }
  };
}
