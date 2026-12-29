// Phase 11: Rive interactive vector & state-machine adapter built on Phase 3 Adapter SDK.
// Validates genuine .riv magic headers offline and checks state-machine specs.

import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { CONTRACT_SCHEMA_VERSION, defineAdapter } from '../../adapter-sdk/src/index.mjs';

const require = createRequire(import.meta.url);
const RIVE_MAGIC = Buffer.from('RIVE', 'ascii');

export const RIVE_ADAPTER_MANIFEST = Object.freeze({
  schemaVersion: CONTRACT_SCHEMA_VERSION,
  id: 'motion.rive',
  engineKey: 'rive',
  name: 'Rive',
  description: 'Rive (.riv) binary validator, state-machine contract inspector, and optional runtime adapter.',
  version: '1.0.0',
  category: 'asset',
  capabilities: ['rive', 'state-machines', 'interactive-vector', 'asset-import'],
  platforms: ['win32', 'darwin', 'linux'],
  dependencies: ['@rive-app/canvas'],
  permissions: ['workspace:read'],
  skills: [],
  tools: [],
  runtimeRequirements: { node: '>=24.0.0' },
  documentation: 'docs/PRODUCT-ROADMAP-V2.md',
  license: 'MIT',
  builtin: false,
  defaultEnabled: false
});

function probeRiveRuntime() {
  try {
    const pkg = require('@rive-app/canvas/package.json');
    return { installed: true, version: pkg.version || 'unknown' };
  } catch {
    return { installed: false, version: null };
  }
}

export function validateRiveBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) {
    return { valid: false, issues: [{ code: 'RIVE_TOO_SHORT', message: 'Rive file is missing or shorter than 8 bytes.' }] };
  }
  if (!buf.subarray(0, 4).equals(RIVE_MAGIC)) {
    return { valid: false, issues: [{ code: 'RIVE_INVALID_MAGIC', message: 'File does not start with the RIVE binary signature.' }] };
  }
  return {
    valid: true,
    issues: [],
    metadata: {
      magic: 'RIVE',
      majorVersion: buf[4],
      minorVersion: buf[5],
      bytes: buf.length
    }
  };
}

export function validateRiveStateMachineSpec(spec) {
  const issues = [];
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { valid: false, issues: [{ code: 'RIVE_SM_INVALID', message: 'Rive stateMachine spec must be an object.' }] };
  }
  if (typeof spec.artboard !== 'string' || !spec.artboard.trim()) {
    issues.push({ code: 'RIVE_ARTBOARD_REQUIRED', message: 'Rive spec requires a non-empty artboard name.' });
  }
  if (spec.stateMachine !== undefined && (typeof spec.stateMachine !== 'string' || !spec.stateMachine.trim())) {
    issues.push({ code: 'RIVE_SM_NAME_INVALID', message: 'Rive stateMachine must be a non-empty string when provided.' });
  }
  if (spec.inputs !== undefined && (typeof spec.inputs !== 'object' || Array.isArray(spec.inputs))) {
    issues.push({ code: 'RIVE_INPUTS_INVALID', message: 'Rive inputs must be a plain object of primitive state values.' });
  }
  return { valid: issues.length === 0, issues };
}

export function createRiveAdapter({ probe = probeRiveRuntime } = {}) {
  return defineAdapter(RIVE_ADAPTER_MANIFEST, {
    async inspect(filePath) {
      const info = await stat(filePath);
      if (!info.isFile()) throw new Error('Rive asset path must be a file.');
      const buf = await readFile(filePath);
      return validateRiveBuffer(buf);
    },
    async importAsset(filePath, options = {}) {
      const inspected = await this.inspect(filePath);
      if (!inspected.valid) {
        const err = new Error('Rive import failed: ' + inspected.issues.map(i => i.message).join('; '));
        err.code = 'INVALID_RIVE_ASSET';
        throw err;
      }
      if (options.stateMachineSpec) {
        const sm = validateRiveStateMachineSpec(options.stateMachineSpec);
        if (!sm.valid) {
          const err = new Error('Invalid Rive state machine spec: ' + sm.issues.map(i => i.message).join('; '));
          err.code = 'INVALID_RIVE_STATE_MACHINE';
          throw err;
        }
      }
      return {
        kind: 'rive',
        uri: filePath,
        metadata: inspected.metadata,
        extensions: { 'motion.rive': options.stateMachineSpec || {} }
      };
    },
    async healthCheck() {
      const status = probe();
      return {
        healthy: true,
        runtimeInstalled: status.installed,
        version: status.version || undefined,
        details: status.installed
          ? `@rive-app/canvas ${status.version} installed; offline .riv validator ready.`
          : 'Offline .riv header validator ready; install optional @rive-app/canvas for live playback.'
      };
    }
  });
}
