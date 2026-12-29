// Phase 8: Advanced Motion & Graphics helpers for HyperFrames + GSAP.
// Provides pure, deterministic, injection-safe implementations of:
// - char/word/line text splitting with bounded stagger
// - variable font `font-variation-settings` CSS serialization
// - offline SVG motion path parsing & arc-length sampling (no MotionPathPlugin required)
// - structured SVG text & text-on-path markup (no raw SVG injection)
// - procedural linear/grid/radial cloners with seeded PRNG jitter

import { createSeededRng, computeClonerInstances } from '../../core/src/cloner.mjs';
export { createSeededRng, computeClonerInstances };

export const MAX_SPLIT_UNITS = 500;
export const MAX_CLONER_2D_COUNT = 200;

const SAFE_SVG_PATH_RE = /^[MLHVCSQTAZmlhvcsqtaz0-9.,+\-\s]+$/;
const FONT_AXIS_TAG_RE = /^[a-zA-Z0-9 ]{4}$/;

const esc = value => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const safeHexOrColor = (value, fallback = '#ffffff') => {
  const s = String(value ?? '').trim();
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return s;
  if (/^(none|transparent|black|white|currentColor)$/i.test(s)) return s;
  if (/^(rgba?|hsla?)\([0-9.% ,+-]+\)$/i.test(s)) return s;
  return fallback;
};

// Deterministic PRNG imported from packages/core/src/cloner.mjs.

// ---------- Variable Fonts ----------
export function buildFontVariationCss(variationSettings) {
  if (!variationSettings || typeof variationSettings !== 'object' || Array.isArray(variationSettings)) return null;
  const parts = [];
  for (const [axis, raw] of Object.entries(variationSettings)) {
    if (!FONT_AXIS_TAG_RE.test(axis)) continue;
    const val = Number(raw);
    if (!Number.isFinite(val)) continue;
    const clamped = Math.max(-10000, Math.min(10000, Number(val.toFixed(3))));
    parts.push(`"${axis}" ${clamped}`);
  }
  return parts.length ? parts.join(', ') : null;
}

// ---------- Char / Word / Line Text Split ----------
export function splitTextIntoUnits(text, mode = 'chars', { maxUnits = MAX_SPLIT_UNITS } = {}) {
  const raw = String(text ?? '');
  const limit = Math.max(1, Math.min(MAX_SPLIT_UNITS, Number(maxUnits) || MAX_SPLIT_UNITS));
  if (!['chars', 'words', 'lines'].includes(mode)) {
    throw new Error(`Unsupported splitText mode: ${String(mode)}. Use chars, words, or lines.`);
  }
  if (!raw) return { units: [], truncated: false, mode };

  let units = [];
  if (mode === 'lines') {
    units = raw.split(/\r?\n/);
  } else if (mode === 'words') {
    units = raw.split(/(\s+)/).filter(Boolean).filter(tok => !/^\s+$/.test(tok));
  } else {
    units = Array.from(raw);
  }
  const truncated = units.length > limit;
  if (truncated) units = units.slice(0, limit);
  return { units, truncated, mode };
}

export function renderSplitTextMarkup(text, splitConfig, { maxUnits = MAX_SPLIT_UNITS } = {}) {
  const mode = splitConfig?.mode || 'chars';
  const raw = String(text ?? '');
  const warnings = [];
  const limit = Math.max(1, Math.min(MAX_SPLIT_UNITS, Number(maxUnits) || MAX_SPLIT_UNITS));

  if (mode === 'lines') {
    const lines = raw.split(/\r?\n/);
    const truncated = lines.length > limit;
    if (truncated) warnings.push({ code: 'TEXT_SPLIT_CAPPED', mode, originalCount: lines.length, emittedCount: limit });
    const html = lines.slice(0, limit).map((line, i) =>
      `<span class="ms-split-unit ms-split-line" data-split-index="${i}" style="display:block;will-change:transform,opacity">${line ? esc(line) : '&nbsp;'}</span>`
    ).join('');
    return { html: `<span class="ms-split-root" data-split-mode="lines" style="display:block;width:100%">${html}</span>`, count: Math.min(lines.length, limit), warnings };
  }

  if (mode === 'words') {
    const tokens = raw.split(/(\s+)/).filter(Boolean);
    let idx = 0;
    const parts = [];
    for (const tok of tokens) {
      if (/^\s+$/.test(tok)) {
        parts.push(tok.includes('\n') ? '<br/>' : esc(tok));
      } else if (idx < limit) {
        parts.push(`<span class="ms-split-unit ms-split-word" data-split-index="${idx}" style="display:inline-block;will-change:transform,opacity">${esc(tok)}</span>`);
        idx += 1;
      } else {
        if (!warnings.some(w => w.code === 'TEXT_SPLIT_CAPPED')) {
          warnings.push({ code: 'TEXT_SPLIT_CAPPED', mode, emittedCount: limit });
        }
        parts.push(esc(tok));
      }
    }
    return { html: `<span class="ms-split-root" data-split-mode="words" style="display:inline-block">${parts.join('')}</span>`, count: idx, warnings };
  }

  // chars
  const chars = Array.from(raw);
  const truncated = chars.length > limit;
  if (truncated) warnings.push({ code: 'TEXT_SPLIT_CAPPED', mode, originalCount: chars.length, emittedCount: limit });
  let idx = 0;
  const parts = [];
  for (const ch of chars) {
    if (ch === '\n') {
      parts.push('<br/>');
    } else if (ch === ' ') {
      parts.push('<span class="ms-split-space" style="display:inline-block;white-space:pre"> </span>');
    } else if (idx < limit) {
      parts.push(`<span class="ms-split-unit ms-split-char" data-split-index="${idx}" style="display:inline-block;will-change:transform,opacity">${esc(ch)}</span>`);
      idx += 1;
    } else {
      parts.push(esc(ch));
    }
  }
  return { html: `<span class="ms-split-root" data-split-mode="chars" style="display:inline-block">${parts.join('')}</span>`, count: idx, warnings };
}

// ---------- Motion Paths (Pure Offline Sampling) ----------
function tokenizePathD(d) {
  const tokens = d.match(/[MLHVCSQTAZmlhvcsqtaz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  return tokens || [];
}

function sampleCubicBezier2D(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  const x = mt ** 3 * p0.x + 3 * mt ** 2 * t * p1.x + 3 * mt * t ** 2 * p2.x + t ** 3 * p3.x;
  const y = mt ** 3 * p0.y + 3 * mt ** 2 * t * p1.y + 3 * mt * t ** 2 * p2.y + t ** 3 * p3.y;
  return { x, y };
}

function sampleQuadBezier2D(p0, p1, p2, t) {
  const mt = 1 - t;
  const x = mt ** 2 * p0.x + 2 * mt * t * p1.x + t ** 2 * p2.x;
  const y = mt ** 2 * p0.y + 2 * mt * t * p1.y + t ** 2 * p2.y;
  return { x, y };
}

export function sanitizeSvgPathD(d) {
  if (typeof d !== 'string') return null;
  const trimmed = d.trim();
  if (!trimmed || trimmed.length > 8192 || !SAFE_SVG_PATH_RE.test(trimmed) || !/[Mm]/.test(trimmed)) return null;
  return trimmed;
}

export function pathSpecToPolyline(pathSpec, { segmentsPerCurve = 20 } = {}) {
  if (!pathSpec || typeof pathSpec !== 'object') return [];
  if (Array.isArray(pathSpec.points) && pathSpec.points.length >= 2) {
    return pathSpec.points
      .filter(p => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
      .map(p => ({ x: Number(p.x), y: Number(p.y) }));
  }
  const safeD = sanitizeSvgPathD(pathSpec.d);
  if (!safeD) return [];
  const tokens = tokenizePathD(safeD);
  const pts = [];
  let i = 0;
  let cmd = '';
  let cur = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };
  let lastCtrl = null;
  const nextNum = () => Number(tokens[i++]);
  const isCmd = tok => tok && /^[MLHVCSQTAZmlhvcsqtaz]$/.test(tok);

  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++];
    if (!cmd) break;
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'Z') {
      pts.push({ x: start.x, y: start.y });
      cur = { ...start };
      lastCtrl = null;
      cmd = '';
      continue;
    }
    if (C === 'M') {
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      cur = { x, y }; start = { x, y };
      pts.push({ x, y });
      cmd = rel ? 'l' : 'L';
      lastCtrl = null;
    } else if (C === 'L') {
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      cur = { x, y }; pts.push({ x, y }); lastCtrl = null;
    } else if (C === 'H') {
      const x = nextNum() + (rel ? cur.x : 0);
      if (!Number.isFinite(x)) break;
      cur = { x, y: cur.y }; pts.push({ ...cur }); lastCtrl = null;
    } else if (C === 'V') {
      const y = nextNum() + (rel ? cur.y : 0);
      if (!Number.isFinite(y)) break;
      cur = { x: cur.x, y }; pts.push({ ...cur }); lastCtrl = null;
    } else if (C === 'C') {
      const p1 = { x: nextNum() + (rel ? cur.x : 0), y: nextNum() + (rel ? cur.y : 0) };
      const p2 = { x: nextNum() + (rel ? cur.x : 0), y: nextNum() + (rel ? cur.y : 0) };
      const p3 = { x: nextNum() + (rel ? cur.x : 0), y: nextNum() + (rel ? cur.y : 0) };
      if (![p1.x, p1.y, p2.x, p2.y, p3.x, p3.y].every(Number.isFinite)) break;
      for (let s = 1; s <= segmentsPerCurve; s += 1) pts.push(sampleCubicBezier2D(cur, p1, p2, p3, s / segmentsPerCurve));
      cur = p3; lastCtrl = p2;
    } else if (C === 'S') {
      const p1 = lastCtrl ? { x: 2 * cur.x - lastCtrl.x, y: 2 * cur.y - lastCtrl.y } : { ...cur };
      const p2 = { x: nextNum() + (rel ? cur.x : 0), y: nextNum() + (rel ? cur.y : 0) };
      const p3 = { x: nextNum() + (rel ? cur.x : 0), y: nextNum() + (rel ? cur.y : 0) };
      if (![p2.x, p2.y, p3.x, p3.y].every(Number.isFinite)) break;
      for (let s = 1; s <= segmentsPerCurve; s += 1) pts.push(sampleCubicBezier2D(cur, p1, p2, p3, s / segmentsPerCurve));
      cur = p3; lastCtrl = p2;
    } else if (C === 'Q') {
      const p1 = { x: nextNum() + (rel ? cur.x : 0), y: nextNum() + (rel ? cur.y : 0) };
      const p2 = { x: nextNum() + (rel ? cur.x : 0), y: nextNum() + (rel ? cur.y : 0) };
      if (![p1.x, p1.y, p2.x, p2.y].every(Number.isFinite)) break;
      for (let s = 1; s <= segmentsPerCurve; s += 1) pts.push(sampleQuadBezier2D(cur, p1, p2, s / segmentsPerCurve));
      cur = p2; lastCtrl = p1;
    } else if (C === 'T') {
      const p1 = lastCtrl ? { x: 2 * cur.x - lastCtrl.x, y: 2 * cur.y - lastCtrl.y } : { ...cur };
      const p2 = { x: nextNum() + (rel ? cur.x : 0), y: nextNum() + (rel ? cur.y : 0) };
      if (![p2.x, p2.y].every(Number.isFinite)) break;
      for (let s = 1; s <= segmentsPerCurve; s += 1) pts.push(sampleQuadBezier2D(cur, p1, p2, s / segmentsPerCurve));
      cur = p2; lastCtrl = p1;
    } else if (C === 'A') {
      // Skip rx, ry, x-axis-rotation, large-arc-flag, sweep-flag; connect endpoint smoothly.
      i += 5;
      const x = nextNum() + (rel ? cur.x : 0);
      const y = nextNum() + (rel ? cur.y : 0);
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      pts.push({ x, y }); cur = { x, y }; lastCtrl = null;
    } else {
      break;
    }
  }
  return pts;
}

export function sampleMotionPath(pathSpec, progress = 0) {
  const pts = Array.isArray(pathSpec) ? pathSpec : pathSpecToPolyline(pathSpec);
  if (pts.length === 0) return { x: 0, y: 0, angleDeg: 0 };
  if (pts.length === 1) return { x: pts[0].x, y: pts[0].y, angleDeg: 0 };
  const startOff = !Array.isArray(pathSpec) && Number.isFinite(Number(pathSpec?.startOffset)) ? Number(pathSpec.startOffset) : 0;
  const endOff = !Array.isArray(pathSpec) && Number.isFinite(Number(pathSpec?.endOffset)) ? Number(pathSpec.endOffset) : 1;
  const clamped = Math.max(0, Math.min(1, Number(progress) || 0));
  const u = Math.max(0, Math.min(1, startOff + (endOff - startOff) * clamped));

  const segLens = [];
  let total = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    segLens.push(len);
    total += len;
  }
  if (total <= 1e-9) return { x: pts[0].x, y: pts[0].y, angleDeg: 0 };
  const target = u * total;
  let acc = 0;
  for (let i = 0; i < segLens.length; i += 1) {
    const len = segLens[i];
    if (acc + len >= target || i === segLens.length - 1) {
      const localT = len <= 1e-9 ? 0 : Math.max(0, Math.min(1, (target - acc) / len));
      const a = pts[i];
      const b = pts[i + 1];
      return {
        x: Number((a.x + (b.x - a.x) * localT).toFixed(3)),
        y: Number((a.y + (b.y - a.y) * localT).toFixed(3)),
        angleDeg: Number((Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI).toFixed(3))
      };
    }
    acc += len;
  }
  const last = pts[pts.length - 1];
  return { x: last.x, y: last.y, angleDeg: 0 };
}

export function buildMotionPathData(pathSpec, { samples = 24 } = {}) {
  const poly = pathSpecToPolyline(pathSpec);
  if (poly.length < 2) return null;
  const count = Math.max(2, Math.min(120, Math.round(samples)));
  const startOff = Number.isFinite(Number(pathSpec?.startOffset)) ? Number(pathSpec.startOffset) : 0;
  const endOff = Number.isFinite(Number(pathSpec?.endOffset)) ? Number(pathSpec.endOffset) : 1;
  const out = [];
  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    const pt = sampleMotionPath({ points: poly, startOffset: startOff, endOffset: endOff }, t);
    out.push({ t: Number(t.toFixed(4)), x: pt.x, y: pt.y, ...(pathSpec.autoRotate ? { rotation: pt.angleDeg } : {}) });
  }
  return out;
}

// ---------- Structured SVG Text & Text-on-Path ----------
export function renderSvgTextMarkup(layer, idPrefix = 'ms-svg') {
  const content = layer?.content && typeof layer.content === 'object' ? layer.content : {};
  const spec = content.svgText && typeof content.svgText === 'object' ? content.svgText : content;
  const width = Math.max(1, Number(layer?.transform?.width ?? layer?.layout?.width ?? 800));
  const height = Math.max(1, Number(layer?.transform?.height ?? layer?.layout?.height ?? 200));
  const text = String(spec.text ?? content.text ?? '');
  const fill = safeHexOrColor(spec.fill ?? layer?.style?.color, '#ffffff');
  const stroke = spec.stroke ? safeHexOrColor(spec.stroke, 'none') : 'none';
  const strokeWidth = Math.max(0, Math.min(40, Number(spec.strokeWidth ?? 0)));
  const fontSize = Math.max(6, Math.min(500, Number(spec.fontSize ?? layer?.typography?.sizePx ?? 64)));
  const fontFamily = esc(String(spec.fontFamily ?? layer?.typography?.family ?? 'Arial'));
  const fontWeight = Number(spec.fontWeight ?? layer?.typography?.weight ?? 700) || 700;
  const letterSpacing = Number(spec.letterSpacing ?? layer?.typography?.tracking ?? 0) || 0;
  const textAnchor = ['start', 'middle', 'end'].includes(spec.textAnchor) ? spec.textAnchor : 'start';
  const safePathD = sanitizeSvgPathD(spec.textPath || spec.path);
  const pathId = String(idPrefix).replace(/[^a-zA-Z0-9_-]/g, '-') + '-tp';
  const startOffset = Number.isFinite(Number(spec.startOffset)) ? `${Math.max(0, Math.min(100, Number(spec.startOffset)))}%` : '0%';
  const variation = buildFontVariationCss(layer?.typography?.variationSettings);
  const varStyle = variation ? ` style="font-variation-settings:${esc(variation)}"` : '';

  const textAttrs = `fill="${esc(fill)}" stroke="${esc(stroke)}" stroke-width="${strokeWidth}" font-family="${fontFamily}" font-size="${fontSize}" font-weight="${fontWeight}" letter-spacing="${letterSpacing}" text-anchor="${textAnchor}"${varStyle}`;

  if (safePathD) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="100%" role="img" aria-label="${esc(text)}">` +
      `<defs><path id="${pathId}" d="${esc(safePathD)}" fill="none"/></defs>` +
      `<text ${textAttrs}><textPath href="#${pathId}" startOffset="${esc(startOffset)}">${esc(text)}</textPath></text></svg>`;
  }
  const x = Number.isFinite(Number(spec.x)) ? Number(spec.x) : (textAnchor === 'middle' ? width / 2 : 0);
  const y = Number.isFinite(Number(spec.y)) ? Number(spec.y) : Math.round(fontSize * 1.1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="100%" role="img" aria-label="${esc(text)}">` +
    `<text x="${x}" y="${y}" ${textAttrs}>${esc(text)}</text></svg>`;
}

// Procedural cloners imported and re-exported from packages/core/src/cloner.mjs.
