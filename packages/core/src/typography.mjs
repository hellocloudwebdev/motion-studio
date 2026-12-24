import { readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE_SCALE = { hero: 108, sceneHeading: 72, supportingHeadline: 50, body: 36, caption: 27, footnote: 20 };
const FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.ttc', '.otc', '.woff', '.woff2']);
const FONT_FAMILY_ALIASES = {
  arial: ['arial', 'arialbd', 'ariali', 'arialbi', 'liberation sans', 'dejavusans'],
  'segoe ui': ['segoeui', 'segoeuib', 'segoeuil', 'seguisb'],
  calibri: ['calibri', 'calibrib', 'calibrii'],
  consolas: ['consola', 'consolab'],
  georgia: ['georgia', 'georgiab'],
  'times new roman': ['times', 'timesbd', 'timesi'],
  verdana: ['verdana', 'verdanab'],
  tahoma: ['tahoma', 'tahomabd'],
  impact: ['impact'],
  'trebuchet ms': ['trebuc', 'trebucbd'],
  helvetica: ['helvetica', 'helveticaneue'],
  inter: ['inter'],
  roboto: ['roboto']
};
const SCRIPT_PATTERNS = [
  ['latin-extended', /[\u00C0-\u024F\u1E00-\u1EFF]/],
  ['greek', /[\u0370-\u03FF\u1F00-\u1FFF]/],
  ['cyrillic', /[\u0400-\u052F]/],
  ['hebrew', /[\u0590-\u05FF]/],
  ['arabic', /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/],
  ['devanagari', /[\u0900-\u097F]/],
  ['cjk', /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/],
  ['emoji-or-symbol', /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u]
];
const normalizeFontKey = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function defaultFontDirs(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'win32') {
    const windir = env.WINDIR || env.SystemRoot || 'C:\\Windows';
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [path.join(windir, 'Fonts'), path.join(local, 'Microsoft', 'Windows', 'Fonts')];
  }
  if (platform === 'darwin') {
    return ['/System/Library/Fonts', '/Library/Fonts', path.join(home, 'Library', 'Fonts')];
  }
  return ['/usr/share/fonts', '/usr/local/share/fonts', path.join(home, '.local', 'share', 'fonts')];
}

function collectFontFiles(dir, out, depth = 3) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && depth > 0) collectFontFiles(full, out, depth - 1);
    else if (entry.isFile() && FONT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      out.add(normalizeFontKey(path.basename(entry.name, path.extname(entry.name))));
    }
  }
}

export function discoverSystemFonts({ dirs, platform, env, home } = {}) {
  const roots = Array.isArray(dirs) ? dirs : defaultFontDirs(platform, env, home);
  const found = new Set();
  for (const dir of roots) collectFontFiles(dir, found, 3);
  return found;
}

export function detectTextScripts(text = '') {
  const value = String(text || '');
  const scripts = [];
  if (/[A-Za-z0-9]/.test(value)) scripts.push('latin');
  for (const [name, pattern] of SCRIPT_PATTERNS) {
    if (pattern.test(value)) scripts.push(name);
  }
  return scripts;
}

export function checkFontAvailability({ families = [], sampleText = '', availableFonts } = {}) {
  const normalizedFamilies = [];
  for (const entry of Array.isArray(families) ? families : []) {
    const raw = typeof entry === 'string' ? entry : entry?.family;
    if (typeof raw === 'string' && raw.trim()) normalizedFamilies.push(raw.trim());
  }
  const uniqueFamilies = [...new Set(normalizedFamilies)];
  const installedSet = availableFonts !== undefined
    ? new Set([...availableFonts].map(normalizeFontKey).filter(Boolean))
    : discoverSystemFonts();
  const hasFontCatalog = installedSet.size > 0;
  const scripts = detectTextScripts(sampleText);
  const needsScriptReview = scripts.some(script => script !== 'latin');

  const fonts = uniqueFamilies.map(family => {
    const key = normalizeFontKey(family);
    const lower = family.toLowerCase();
    const aliases = (FONT_FAMILY_ALIASES[lower] || []).map(normalizeFontKey);
    const candidates = [key, ...aliases].filter(Boolean);
    const available = hasFontCatalog
      ? candidates.some(candidate => installedSet.has(candidate) || [...installedSet].some(installed => installed.startsWith(candidate)))
      : null;
    return { family, available };
  });

  const missingFonts = fonts.filter(item => item.available === false).map(item => item.family);
  const issues = [];
  if (!hasFontCatalog && uniqueFamilies.length > 0) {
    issues.push({ code: 'FONT_CATALOG_EMPTY', severity: 'warning', message: 'No local font catalog was discovered; font availability could not be verified.' });
  }
  for (const family of missingFonts) {
    issues.push({ code: 'FONT_UNAVAILABLE', severity: 'warning', family, message: `Declared font "${family}" was not found in the local font catalog; fallback rendering may occur.` });
  }
  if (needsScriptReview) {
    issues.push({ code: 'GLYPH_COVERAGE_REVIEW', severity: 'warning', scripts, message: `Sample copy uses non-ASCII scripts (${scripts.filter(s => s !== 'latin').join(', ')}); verify OpenType glyph coverage before final render.` });
  }
  const glyphCoverage = !hasFontCatalog
    ? 'unknown'
    : (needsScriptReview || missingFonts.length > 0 ? 'fallback-review-required' : 'verified-ascii-only');

  return { fonts, scripts, missingFonts, glyphCoverage, issues };
}

export function calculateTypeScale({ width = 1920, height = 1080, overrides = {} } = {}) {
  if (!(width > 0 && height > 0)) throw new Error('Canvas width and height must be positive.');
  const scale = Math.min(width / 1920, height / 1080);
  const result = {};
  for (const [role, base] of Object.entries(BASE_SCALE)) result[role] = Math.max(14, Math.round((overrides[role] ?? base) * scale));
  return { canvas: { width, height }, scale: Number(scale.toFixed(4)), sizesPx: result, note: 'Starting scale only. Validate actual text fit, glyph coverage and safe areas for each scene.' };
}

export function estimateTextFit({ text, fontSizePx, boxWidthPx, boxHeightPx, lineHeight = 1.15, averageGlyphWidth = 0.54, maxLines = Infinity }) {
  if (typeof text !== 'string' || !(fontSizePx > 0) || !(boxWidthPx > 0) || !(boxHeightPx > 0)) throw new Error('Text and positive fontSizePx/boxWidthPx/boxHeightPx are required.');
  const charsPerLine = Math.max(1, Math.floor(boxWidthPx / (fontSizePx * averageGlyphWidth)));
  const words = text.split(/\s+/).filter(Boolean);
  let lines = 1, current = 0;
  for (const word of words) {
    const extra = (current ? 1 : 0) + word.length;
    if (current + extra > charsPerLine) { lines += 1; current = word.length; }
    else current += extra;
  }
  const requiredHeightPx = lines * fontSizePx * lineHeight;
  const fits = lines <= maxLines && requiredHeightPx <= boxHeightPx;
  return { fits, estimatedLines: lines, charsPerLine, requiredHeightPx: Math.ceil(requiredHeightPx), availableHeightPx: boxHeightPx, recommendation: fits ? 'fit' : 'increase text box, shorten copy, or revise composition before reducing the font size.' };
}
