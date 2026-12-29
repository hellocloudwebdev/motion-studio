// Phase 11: Optional Remotion adapter built on Phase 3 Adapter SDK.
// License-documented: Remotion has a custom license (free for qualifying
// individuals/small teams, commercial license required for larger companies).
// Never bundled or enabled by default.

import { createRequire } from 'node:module';
import { CONTRACT_SCHEMA_VERSION, defineAdapter } from '../../adapter-sdk/src/index.mjs';

const require = createRequire(import.meta.url);

export const REMOTION_LICENSE_NOTICE =
  'Remotion uses the Remotion License (free for individuals and qualifying small teams <=3 people; paid company license required otherwise). Review https://www.remotion.dev/license before enabling for commercial use.';

export const REMOTION_ADAPTER_MANIFEST = Object.freeze({
  schemaVersion: CONTRACT_SCHEMA_VERSION,
  id: 'motion.remotion',
  engineKey: 'remotion',
  name: 'Remotion (Optional)',
  description: 'Optional React-based programmatic video renderer adapter. License-documented and disabled by default.',
  version: '1.0.0',
  category: 'renderer',
  capabilities: ['react-video', 'programmatic-video'],
  platforms: ['win32', 'darwin', 'linux'],
  dependencies: ['remotion'],
  permissions: ['workspace:read', 'workspace:write', 'process:chromium'],
  skills: [],
  tools: [],
  runtimeRequirements: { node: '>=24.0.0' },
  documentation: 'docs/PRODUCT-ROADMAP-V2.md',
  license: 'Remotion License (commercial license may apply)',
  builtin: false,
  defaultEnabled: false
});

function probeRemotion() {
  try {
    const pkg = require('remotion/package.json');
    return { installed: true, version: pkg.version || 'unknown' };
  } catch {
    return { installed: false, version: null };
  }
}

export function createRemotionAdapter({ probe = probeRemotion } = {}) {
  return defineAdapter(REMOTION_ADAPTER_MANIFEST, {
    validate(project) {
      const issues = [];
      for (const scene of project?.scenes || []) {
        if (!Number.isInteger(scene?.durationFrames) || scene.durationFrames <= 0) {
          issues.push({ code: 'REMOTION_INVALID_DURATION', message: `Scene ${scene?.id} needs positive integer durationFrames.` });
        }
      }
      return { valid: issues.length === 0, issues, licenseNotice: REMOTION_LICENSE_NOTICE };
    },
    async prepare() {
      const status = probe();
      if (!status.installed) {
        const err = new Error('Optional dependency "remotion" is not installed. ' + REMOTION_LICENSE_NOTICE);
        err.code = 'MISSING_DEPENDENCY';
        throw err;
      }
      return { ready: true, version: status.version, licenseNotice: REMOTION_LICENSE_NOTICE };
    },
    async render() {
      const status = probe();
      if (!status.installed) {
        const err = new Error('Optional dependency "remotion" is not installed.');
        err.code = 'MISSING_DEPENDENCY';
        throw err;
      }
      throw new Error('Remotion CLI execution requires explicit project-level opt-in and license acknowledgment.');
    },
    cancel() { return { cancelled: true }; },
    dispose() { return { disposed: true }; },
    async healthCheck() {
      const status = probe();
      if (status.installed) return { healthy: true, version: status.version, details: `remotion ${status.version} installed. ${REMOTION_LICENSE_NOTICE}` };
      return { healthy: false, missingDependency: true, details: `Optional "remotion" is not installed. ${REMOTION_LICENSE_NOTICE}` };
    }
  });
}
