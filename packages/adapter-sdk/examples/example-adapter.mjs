import { CONTRACT_SCHEMA_VERSION, defineAdapter } from '../src/index.mjs';

// Minimal reference example showing how a third-party developer defines a
// Motion Studio animation adapter without modifying core modules.
export function createExamplePulseAdapter() {
  return defineAdapter(
    {
      schemaVersion: CONTRACT_SCHEMA_VERSION,
      id: 'example.pulse',
      name: 'Example Pulse Animation',
      description: 'Reference sinusoidal opacity pulse adapter illustrating the Motion Studio Adapter SDK.',
      version: '1.0.0',
      category: 'animation',
      capabilities: ['pulse-effect'],
      platforms: ['win32', 'darwin', 'linux'],
      dependencies: [],
      permissions: [],
      skills: [],
      tools: [],
      license: 'MIT',
      builtin: false,
      defaultEnabled: true
    },
    {
      validate: doc => ({ valid: Boolean(doc && typeof doc === 'object'), issues: [] }),
      compile: layer => ({ id: layer.id, effect: 'pulse', amplitude: Number(layer?.extensions?.['example.pulse']?.amplitude ?? 0.2) }),
      evaluateAtFrame: (layer, frame) => {
        const amp = Number(layer?.extensions?.['example.pulse']?.amplitude ?? 0.2);
        return { opacity: Math.max(0, Math.min(1, 1 - amp * (0.5 - 0.5 * Math.cos(frame * 0.2)))) };
      },
      healthCheck: async () => ({ healthy: true, version: '1.0.0', details: 'In-process reference adapter ready.' })
    }
  );
}
