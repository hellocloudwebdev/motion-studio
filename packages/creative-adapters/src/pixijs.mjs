// Phase 11: PixiJS GPU 2D layer adapter built on Phase 3 Adapter SDK.
// Capability-gated: reports missingDependency honestly if pixi.js is not installed.

import { createRequire } from 'node:module';
import { CONTRACT_SCHEMA_VERSION, defineAdapter } from '../../adapter-sdk/src/index.mjs';

const require = createRequire(import.meta.url);

export const PIXIJS_ADAPTER_MANIFEST = Object.freeze({
  schemaVersion: CONTRACT_SCHEMA_VERSION,
  id: 'motion.pixijs',
  engineKey: 'pixijs',
  name: 'PixiJS',
  description: 'Capability-gated GPU-accelerated 2D WebGL layer adapter for high-density sprites, blend modes, and particles.',
  version: '1.0.0',
  category: 'renderer',
  capabilities: ['gpu-2d', 'sprites', 'blend-modes', 'webgl-2d'],
  platforms: ['win32', 'darwin', 'linux'],
  dependencies: ['pixi.js'],
  permissions: ['workspace:read', 'workspace:write'],
  skills: [],
  tools: [],
  runtimeRequirements: { node: '>=24.0.0' },
  documentation: 'docs/PRODUCT-ROADMAP-V2.md',
  license: 'MIT',
  builtin: false,
  defaultEnabled: false
});

function probePixiPackage() {
  try {
    const pkg = require('pixi.js/package.json');
    return { installed: true, version: pkg.version || 'unknown' };
  } catch {
    return { installed: false, version: null };
  }
}

export function validatePixiLayer(layer) {
  const issues = [];
  if (!layer || typeof layer !== 'object') {
    return { valid: false, issues: [{ code: 'PIXI_INVALID_LAYER', message: 'Layer must be an object.' }] };
  }
  const spriteCount = Number(layer.content?.sprites?.length ?? 0);
  if (spriteCount > 10000) {
    issues.push({ code: 'PIXI_SPRITE_LIMIT', message: 'PixiJS layer exceeds 10000 sprites safety cap.' });
  }
  const blend = layer.style?.blendMode;
  if (blend !== undefined && !['normal', 'add', 'multiply', 'screen'].includes(blend)) {
    issues.push({ code: 'PIXI_INVALID_BLEND', message: `Unsupported PixiJS blendMode: ${String(blend)}.` });
  }
  return { valid: issues.length === 0, issues };
}

export function createPixiJsAdapter({ probe = probePixiPackage } = {}) {
  return defineAdapter(PIXIJS_ADAPTER_MANIFEST, {
    validate(project) {
      const issues = [];
      for (const scene of project?.scenes || []) {
        for (const layer of scene?.layers || []) {
          if (layer?.engineHint === 'pixijs') {
            issues.push(...validatePixiLayer(layer).issues);
          }
        }
      }
      return { valid: issues.length === 0, issues };
    },
    async prepare() {
      const status = probe();
      if (!status.installed) {
        const err = new Error('PixiJS runtime package "pixi.js" is not installed. Enable and install pixi.js before rendering PixiJS layers.');
        err.code = 'MISSING_DEPENDENCY';
        throw err;
      }
      return { ready: true, version: status.version };
    },
    async render() {
      const status = probe();
      if (!status.installed) {
        const err = new Error('PixiJS runtime package "pixi.js" is not installed.');
        err.code = 'MISSING_DEPENDENCY';
        throw err;
      }
      throw new Error('PixiJS headless browser renderer requires an active pixi.js runtime binding.');
    },
    cancel() { return { cancelled: true }; },
    dispose() { return { disposed: true }; },
    async healthCheck() {
      const status = probe();
      if (status.installed) return { healthy: true, version: status.version, details: `pixi.js ${status.version} installed.` };
      return { healthy: false, missingDependency: true, details: 'Optional dependency "pixi.js" is not installed.' };
    }
  });
}
