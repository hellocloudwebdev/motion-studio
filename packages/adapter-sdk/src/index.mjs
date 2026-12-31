import {
  CONTRACT_SCHEMA_VERSION,
  validate3dAdapter,
  validateAdapterManifest,
  validateAnimationAdapter,
  validateAssetAdapter,
  validateRendererAdapter
} from '../../core/src/contracts.mjs';

export { CONTRACT_SCHEMA_VERSION };

const INTERFACE_VALIDATORS = {
  renderer: validateRendererAdapter,
  animation: validateAnimationAdapter,
  '3d': validate3dAdapter,
  asset: validateAssetAdapter
};

// Build and strictly validate a Motion Studio adapter package object.
export function defineAdapter(manifest, implementation = null) {
  const manifestResult = validateAdapterManifest(manifest);
  if (!manifestResult.valid) {
    const err = new Error('Invalid adapter manifest: ' + manifestResult.issues.map(i => `${i.path}: ${i.message}`).join('; '));
    err.code = 'INVALID_ADAPTER_MANIFEST';
    err.issues = manifestResult.issues;
    throw err;
  }

  let impl = null;
  if (implementation !== null) {
    const validator = INTERFACE_VALIDATORS[manifest.category];
    const candidate = { id: manifest.id, category: manifest.category, ...implementation };
    if (validator) {
      const implResult = validator(candidate);
      if (!implResult.valid) {
        const err = new Error('Invalid adapter implementation: ' + implResult.issues.map(i => `${i.path}: ${i.message}`).join('; '));
        err.code = 'INVALID_ADAPTER_IMPLEMENTATION';
        err.issues = implResult.issues;
        throw err;
      }
    }
    impl = candidate;
  }

  return Object.freeze({
    manifest: structuredClone(manifest),
    implementation: impl,
    healthCheck: typeof implementation?.healthCheck === 'function' ? implementation.healthCheck : null
  });
}

// Accurate manifests for the 7 real built-in integrations shipped in this repo.
// No placeholder/fake adapters are included here; uninstalled future engines
// live separately in EXTENSION_CATALOG below.
export const BUILTIN_ADAPTER_MANIFESTS = Object.freeze([
  Object.freeze({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    id: 'motion.hyperframes',
    engineKey: 'hyperframes',
    name: 'motion-render',
    description: 'Primary zero-dependency Chromium CDP + FFmpeg renderer (motion-render) for HTML/Canvas/SVG Reels, GSAP 2D compositions, and multi-scene IR projects.',
    version: '1.0.0',
    category: 'renderer',
    capabilities: ['2d-motion', 'kinetic-typography', 'charts', 'shapes', 'web-layout', 'image', 'video-clip', 'audio-clip'],
    platforms: ['win32', 'darwin', 'linux'],
    dependencies: ['node>=24', 'chromium', 'ffmpeg'],
    permissions: ['workspace:read', 'workspace:write', 'process:chromium'],
    skills: ['motion-render', 'hyperframes-gsap', 'typography-system', 'engine-routing'],
    tools: ['render_project', 'video.render_project'],
    runtimeRequirements: { node: '>=24.0.0' },
    documentation: 'docs/HYPERFRAMES-CAPABILITIES.md',
    license: 'Open Source',
    builtin: true,
    defaultEnabled: true
  }),
  Object.freeze({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    id: 'motion.gsap',
    engineKey: 'gsap',
    name: 'GSAP',
    description: 'Deterministic timeline sequencing, easing curves, stagger, and kinetic typography motion engine.',
    version: '3.14.2',
    category: 'animation',
    capabilities: ['2d-motion', 'kinetic-typography', 'keyframes', 'easing', 'stagger'],
    platforms: ['win32', 'darwin', 'linux'],
    dependencies: [],
    permissions: [],
    skills: ['hyperframes-gsap'],
    tools: [],
    runtimeRequirements: { node: '>=24.0.0' },
    documentation: 'references/hyperframes-gsap.json',
    license: 'Check current GSAP license terms for commercial distribution',
    builtin: true,
    defaultEnabled: true
  }),
  Object.freeze({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    id: 'motion.threejs',
    engineKey: 'threejs',
    name: 'Three.js',
    description: 'Procedural WebGL 3D scenes, .glb/.gltf imports, validated GLSL shaders, seeded particles, and alpha PNG sequences.',
    version: '1.6.0-alpha.1',
    category: '3d',
    capabilities: ['webgl', 'shader', 'procedural-3d', 'interactive-3d', 'alpha-sequence'],
    platforms: ['win32', 'darwin', 'linux'],
    dependencies: ['chromium', 'ffmpeg'],
    permissions: ['workspace:read', 'workspace:write'],
    skills: ['engine-routing'],
    tools: ['video.render_threejs_scene'],
    runtimeRequirements: { node: '>=24.0.0' },
    documentation: 'docs/THREEJS-ADAPTER.md',
    license: 'MIT',
    builtin: true,
    defaultEnabled: true
  }),
  Object.freeze({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    id: 'motion.blender',
    engineKey: 'blender',
    name: 'Blender',
    description: 'Headless Blender 5.x EEVEE/Cycles 3D renderer with camera keyframes, lighting rigs, materials, imports, particles, and rigid-body physics.',
    version: '0.1.0',
    category: '3d',
    capabilities: ['3d', 'simulation', 'product-visualization', 'camera-animation', 'lighting', 'alpha-sequence'],
    platforms: ['win32', 'darwin', 'linux'],
    dependencies: ['blender'],
    permissions: ['workspace:read', 'workspace:write', 'process:blender'],
    skills: ['engine-routing'],
    tools: ['video.render_blender_scene'],
    runtimeRequirements: { node: '>=24.0.0' },
    documentation: 'docs/ARCHITECTURE-BASELINE.md',
    license: 'GPL',
    builtin: true,
    defaultEnabled: true
  }),
  Object.freeze({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    id: 'motion.effectcraft',
    engineKey: 'effectcraft',
    name: 'EffectCraft',
    description: 'Free open-source specialist motion graphics, compositing, VFX, expressions, template rendering, and Lottie export.',
    version: '0.1.0-alpha.1',
    category: 'renderer',
    capabilities: ['compositing', 'vfx', 'tracking', 'roto', 'advanced-typography', 'motion-graphics', 'keyframing', 'expressions', 'lottie-export'],
    platforms: ['win32', 'darwin', 'linux'],
    dependencies: ['effectcraft-cli', 'ffmpeg'],
    permissions: ['workspace:read', 'workspace:write', 'mcp:effectcraft'],
    skills: ['effectcraft'],
    tools: ['render_effectcraft_scene', 'list_effectcraft_effects', 'video.render_effectcraft_scene'],
    runtimeRequirements: { node: '>=24.0.0' },
    documentation: 'docs/CRAFT-MCP-AND-UXP.md',
    license: 'MIT OR Apache-2.0',
    builtin: true,
    defaultEnabled: true
  }),
  Object.freeze({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    id: 'motion.filmcraft',
    engineKey: 'filmcraft',
    name: 'FilmCraft',
    description: 'Free open-source editorial timeline assembly, audio post, captions, color, FCPXML 1.10 import, and verified exports.',
    version: '0.1.0-alpha.1',
    category: 'editorial',
    capabilities: ['timeline-editing', 'audio-assembly', 'captions', 'color', 'sound-post', 'export', 'fcpxml-interchange'],
    platforms: ['win32', 'darwin', 'linux'],
    dependencies: ['filmcraft-cli', 'ffmpeg'],
    permissions: ['workspace:read', 'workspace:write', 'mcp:filmcraft'],
    skills: ['filmcraft'],
    tools: ['video.export_editorial_interchange'],
    runtimeRequirements: { node: '>=24.0.0' },
    documentation: 'docs/CRAFT-MCP-AND-UXP.md',
    license: 'MIT OR Apache-2.0',
    builtin: true,
    defaultEnabled: true
  }),
  Object.freeze({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    id: 'motion.ffmpeg',
    engineKey: 'ffmpeg',
    name: 'FFmpeg / FFprobe',
    description: 'Media probing, transcoding, concat assembly, audio mixing, stems, color grades, libass subtitles, and independent verification.',
    version: '0.2.0',
    category: 'media',
    capabilities: ['transcode', 'trim', 'scale', 'audio-mix', 'image-sequence', 'media-probe', 'audio-reactive', 'subtitle-burn'],
    platforms: ['win32', 'darwin', 'linux'],
    dependencies: ['ffmpeg', 'ffprobe'],
    permissions: ['workspace:read', 'workspace:write', 'process:ffmpeg'],
    skills: ['qa-and-repair'],
    tools: ['video.probe_asset', 'video.package_delivery'],
    runtimeRequirements: { node: '>=24.0.0' },
    documentation: 'references/ffmpeg-finishing.json',
    license: 'LGPL/GPL (system build)',
    builtin: true,
    defaultEnabled: true
  })
]);

// Honest catalog of planned optional extension points (NOT installed in core).
export const EXTENSION_CATALOG = Object.freeze([
  Object.freeze({ id: 'motion.lottie', name: 'Lottie / dotLottie', category: 'asset', installed: false, plannedPhase: 11, license: 'MIT (runtime varies)', description: 'Vector animation import and frame-synced playback adapter.' }),
  Object.freeze({ id: 'motion.pixijs', name: 'PixiJS', category: 'renderer', installed: false, plannedPhase: 11, license: 'MIT', description: 'GPU-accelerated 2D sprites, particles, filters, and blend modes.' }),
  Object.freeze({ id: 'motion.rive', name: 'Rive', category: 'asset', installed: false, plannedPhase: 11, license: 'MIT (runtime)', description: 'Interactive state-machine vector animation import and frame sync.' }),
  Object.freeze({ id: 'motion.remotion', name: 'Remotion (Optional)', category: 'renderer', installed: false, plannedPhase: 11, license: 'Proprietary (free tier up to 3 people; company license required beyond)', description: 'Optional React-driven video composition rendering backend.' }),
  Object.freeze({ id: 'motion.theatre', name: 'Theatre.js', category: 'animation', installed: false, plannedPhase: 11, license: 'Apache-2.0', description: 'Optional visual keyframe sequence authoring integration.' })
]);
