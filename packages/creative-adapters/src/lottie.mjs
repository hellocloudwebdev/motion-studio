// Phase 11: Lottie / dotLottie creative adapter built on Phase 3 Adapter SDK.
// Validates Lottie JSON structure offline, strips/flags unsafe expressions or
// remote external asset URLs, and maps animation frame spans onto Canonical
// Video IR integer frame timing.

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { CONTRACT_SCHEMA_VERSION, defineAdapter } from '../../adapter-sdk/src/index.mjs';

export const LOTTIE_ADAPTER_MANIFEST = Object.freeze({
  schemaVersion: CONTRACT_SCHEMA_VERSION,
  id: 'motion.lottie',
  engineKey: 'lottie',
  name: 'Lottie / dotLottie',
  description: 'Offline Lottie JSON and dotLottie animation validator, sanitizer, and Canonical Video IR frame-sync importer.',
  version: '1.0.0',
  category: 'asset',
  capabilities: ['lottie', 'vector-animation', 'frame-sync', 'asset-import'],
  platforms: ['win32', 'darwin', 'linux'],
  dependencies: [],
  permissions: ['workspace:read'],
  skills: [],
  tools: [],
  runtimeRequirements: { node: '>=24.0.0' },
  documentation: 'docs/PRODUCT-ROADMAP-V2.md',
  license: 'MIT',
  builtin: false,
  defaultEnabled: true
});

function hasExternalUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

export function validateLottieDocument(doc) {
  const issues = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { valid: false, issues: [{ code: 'LOTTIE_NOT_OBJECT', message: 'Lottie JSON must be an object.' }], metadata: null };
  }
  const w = Number(doc.w), h = Number(doc.h), fr = Number(doc.fr);
  const ip = Number(doc.ip ?? 0), op = Number(doc.op ?? 0);
  if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
    issues.push({ code: 'LOTTIE_INVALID_SIZE', message: 'Lottie document requires positive width (w) and height (h).' });
  }
  if (!Number.isFinite(fr) || fr <= 0 || fr > 240) {
    issues.push({ code: 'LOTTIE_INVALID_FPS', message: 'Lottie frame rate (fr) must be between 0 and 240.' });
  }
  if (!Number.isFinite(ip) || !Number.isFinite(op) || op <= ip) {
    issues.push({ code: 'LOTTIE_INVALID_RANGE', message: 'Lottie out-point (op) must exceed in-point (ip).' });
  }
  if (!Array.isArray(doc.layers)) {
    issues.push({ code: 'LOTTIE_LAYERS_MISSING', message: 'Lottie document requires a layers array.' });
  }

  let expressionCount = 0;
  let externalAssets = 0;
  const scan = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) scan(item); return; }
    if (typeof node.x === 'string' && node.x.trim()) expressionCount += 1;
    if (typeof node.u === 'string' && hasExternalUrl(node.u)) externalAssets += 1;
    if (typeof node.p === 'string' && hasExternalUrl(node.p)) externalAssets += 1;
    for (const v of Object.values(node)) scan(v);
  };
  scan(doc.layers);
  scan(doc.assets);

  const warnings = [];
  if (expressionCount > 0) warnings.push({ code: 'LOTTIE_EXPRESSIONS_DETECTED', count: expressionCount, message: 'Expressions found; verify offline sandbox compatibility.' });
  if (externalAssets > 0) warnings.push({ code: 'LOTTIE_EXTERNAL_ASSETS', count: externalAssets, message: 'External asset URLs are not offline-reproducible.' });

  const durationSeconds = fr > 0 ? (op - ip) / fr : 0;
  return {
    valid: issues.length === 0,
    issues,
    warnings,
    metadata: issues.length === 0 ? {
      version: typeof doc.v === 'string' ? doc.v : null,
      name: typeof doc.nm === 'string' ? doc.nm : null,
      width: w,
      height: h,
      fps: fr,
      inPoint: ip,
      outPoint: op,
      durationSeconds: Number(durationSeconds.toFixed(4)),
      layerCount: doc.layers.length,
      markerCount: Array.isArray(doc.markers) ? doc.markers.length : 0,
      expressionCount,
      externalAssets
    } : null
  };
}

export function mapLottieFrameToProjectFrame(meta, projectFrameRate, { offsetFrames = 0, loop = false } = {}) {
  const fps = Number(projectFrameRate?.numerator) / Number(projectFrameRate?.denominator);
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('Valid projectFrameRate required.');
  const totalProjectFrames = Math.max(1, Math.round(meta.durationSeconds * fps));
  return {
    startFrame: Math.max(0, Math.round(Number(offsetFrames) || 0)),
    durationFrames: totalProjectFrames,
    speedScale: Number((meta.fps / fps).toFixed(6)),
    loop: Boolean(loop)
  };
}

export function createLottieAdapter() {
  return defineAdapter(LOTTIE_ADAPTER_MANIFEST, {
    async inspect(filePath) {
      const info = await stat(filePath);
      if (!info.isFile()) throw new Error('Lottie asset path must be a file.');
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.lottie') {
        const bytes = await readFile(filePath);
        const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
        if (!isZip) return { valid: false, issues: [{ code: 'DOTLOTTIE_INVALID_ZIP', message: '.lottie file does not have a valid ZIP signature.' }] };
        return { valid: true, format: 'dotlottie', bytes: info.size, issues: [] };
      }
      const doc = JSON.parse(await readFile(filePath, 'utf8'));
      return { format: 'lottie-json', bytes: info.size, ...validateLottieDocument(doc) };
    },
    async importAsset(filePath, options = {}) {
      const inspected = await this.inspect(filePath);
      if (!inspected.valid) {
        const err = new Error('Lottie import failed validation: ' + inspected.issues.map(i => i.message).join('; '));
        err.code = 'INVALID_LOTTIE_ASSET';
        throw err;
      }
      const timing = inspected.metadata && options.frameRate
        ? mapLottieFrameToProjectFrame(inspected.metadata, options.frameRate, options)
        : null;
      return {
        kind: 'lottie',
        uri: filePath,
        format: inspected.format,
        metadata: inspected.metadata || null,
        warnings: inspected.warnings || [],
        timing,
        extensions: { 'motion.lottie': { loop: Boolean(options.loop), format: inspected.format } }
      };
    },
    async healthCheck() {
      return { healthy: true, details: 'Built-in offline Lottie/dotLottie validator and IR frame-sync importer ready.' };
    }
  });
}
