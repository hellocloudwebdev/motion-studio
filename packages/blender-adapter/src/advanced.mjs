// Phase 10 / Phase 8 upgraded: Cycles explicit profiles, native Blender 5.x
// GeometryNodeTree recipes (ZERO arbitrary Python execution; see
// RECIPE_IMPLEMENTATION_MAP), named PBR material presets, and structured live
// Blender render-log progress parsing.

export const CYCLES_PROFILES = Object.freeze({
  draft: Object.freeze({ samples: 16, maxBounces: 4, denoising: false, adaptiveSampling: true, device: 'CPU', threads: 2 }),
  standard: Object.freeze({ samples: 64, maxBounces: 6, denoising: true, adaptiveSampling: true, device: 'CPU', threads: 2 }),
  high: Object.freeze({ samples: 128, maxBounces: 8, denoising: true, adaptiveSampling: true, device: 'CPU', threads: 2 }),
  final: Object.freeze({ samples: 256, maxBounces: 12, denoising: true, adaptiveSampling: true, device: 'CPU', threads: 2 })
});

export const BLENDER_MATERIAL_PRESETS = Object.freeze({
  'matte-clay': Object.freeze({ color: '#c8bfb5', metallic: 0.0, roughness: 0.88, emission: 0 }),
  'brushed-metal': Object.freeze({ color: '#9aa4b2', metallic: 0.92, roughness: 0.34, emission: 0 }),
  'polished-chrome': Object.freeze({ color: '#e5e7eb', metallic: 1.0, roughness: 0.05, emission: 0 }),
  'frosted-glass': Object.freeze({ color: '#c7f0ff', metallic: 0.0, roughness: 0.22, emission: 0.05 }),
  'emissive-neon': Object.freeze({ color: '#38bdf8', metallic: 0.0, roughness: 0.2, emission: 4.5 }),
  'obsidian-gloss': Object.freeze({ color: '#111827', metallic: 0.2, roughness: 0.08, emission: 0 })
});

export const GEOMETRY_NODE_RECIPES = Object.freeze([
  'scatter-grid',
  'radial-array',
  'bevel-extrude',
  'smooth-subdiv'
]);

export const RECIPE_IMPLEMENTATION_KIND = 'geometry-nodes';

export const RECIPE_IMPLEMENTATION_MAP = Object.freeze({
  'scatter-grid': 'GeometryNodeMeshGrid+InstanceOnPoints+RealizeInstances',
  'radial-array': 'GeometryNodeCurvePrimitiveCircle+InstanceOnPoints+RealizeInstances',
  'bevel-extrude': 'GeometryNodeMeshBevel',
  'smooth-subdiv': 'GeometryNodeSubdivisionSurface'
});

export function resolveMaterialPreset(presetName, overrides = {}) {
  const base = BLENDER_MATERIAL_PRESETS[presetName];
  if (!base) {
    throw new Error(`Unsupported Blender material preset: ${String(presetName)}. Supported: ${Object.keys(BLENDER_MATERIAL_PRESETS).join(', ')}.`);
  }
  const merged = {
    metallic: overrides.metallic ?? base.metallic,
    roughness: overrides.roughness ?? base.roughness,
    emission: overrides.emission ?? base.emission
  };
  return { color: overrides.color || base.color, material: merged };
}

export function validateCyclesSettings(cycles, qualityName = 'standard') {
  const base = CYCLES_PROFILES[qualityName] || CYCLES_PROFILES.standard;
  if (cycles === undefined || cycles === null) return { ...base };
  if (typeof cycles !== 'object' || Array.isArray(cycles)) {
    throw new Error('scene.production.cycles must be an object when provided.');
  }
  const device = cycles.device ?? base.device;
  if (!['CPU', 'GPU'].includes(device)) {
    throw new Error('cycles.device must be CPU or GPU.');
  }
  const samples = cycles.samples ?? base.samples;
  if (!Number.isInteger(samples) || samples < 1 || samples > 4096) {
    throw new Error('cycles.samples must be an integer between 1 and 4096.');
  }
  const maxBounces = cycles.maxBounces ?? base.maxBounces;
  if (!Number.isInteger(maxBounces) || maxBounces < 0 || maxBounces > 32) {
    throw new Error('cycles.maxBounces must be an integer between 0 and 32.');
  }
  const threads = cycles.threads ?? base.threads;
  if (!Number.isInteger(threads) || threads < 1 || threads > 2) {
    throw new Error('cycles.threads is bounded to 1 or 2 for local resource safety.');
  }
  return {
    device,
    samples,
    maxBounces,
    denoising: cycles.denoising !== undefined ? Boolean(cycles.denoising) : base.denoising,
    adaptiveSampling: cycles.adaptiveSampling !== undefined ? Boolean(cycles.adaptiveSampling) : base.adaptiveSampling,
    threads
  };
}

export function validateGeometryNodesRecipe(recipe, label = 'layer') {
  if (recipe === undefined || recipe === null) return null;
  if (typeof recipe !== 'object' || Array.isArray(recipe)) {
    throw new Error(`${label} content.geometryNodes must be an object.`);
  }
  const { recipe: name } = recipe;
  if (!GEOMETRY_NODE_RECIPES.includes(name)) {
    throw new Error(`${label} geometryNodes.recipe must be one of: ${GEOMETRY_NODE_RECIPES.join(', ')}. Arbitrary node Python is disallowed.`);
  }
  if (name === 'scatter-grid') {
    const countX = Math.max(1, Math.min(25, Math.round(Number(recipe.countX ?? 3))));
    const countY = Math.max(1, Math.min(25, Math.round(Number(recipe.countY ?? 3))));
    const spacing = Number(recipe.spacing ?? 2.2);
    if (!Number.isFinite(spacing) || spacing <= 0 || spacing > 100) throw new Error(`${label} geometryNodes.spacing must be between 0 and 100.`);
    return { recipe: name, countX, countY, spacing };
  }
  if (name === 'radial-array') {
    const count = Math.max(2, Math.min(64, Math.round(Number(recipe.count ?? 8))));
    const radius = Number(recipe.radius ?? 3.0);
    if (!Number.isFinite(radius) || radius <= 0 || radius > 100) throw new Error(`${label} geometryNodes.radius must be between 0 and 100.`);
    return { recipe: name, count, radius };
  }
  if (name === 'bevel-extrude') {
    const width = Number(recipe.width ?? 0.08);
    const segments = Math.max(1, Math.min(8, Math.round(Number(recipe.segments ?? 3))));
    if (!Number.isFinite(width) || width < 0 || width > 2) throw new Error(`${label} geometryNodes.width must be between 0 and 2.`);
    return { recipe: name, width, segments };
  }
  // smooth-subdiv
  const levels = Math.max(0, Math.min(3, Math.round(Number(recipe.levels ?? 2))));
  return { recipe: name, levels };
}

// Parse a single line from Blender headless stdout/stderr into structured progress.
export function parseBlenderRenderLogLine(line, totalFrames = null) {
  const text = String(line ?? '').trim();
  if (!text) return null;
  const fraMatch = /Fra:(\d+)\b/i.exec(text);
  const sampleMatch = /Sample\s+(\d+)\s*\/\s*(\d+)/i.exec(text);
  const remMatch = /Remaining:([0-9:.]+)/i.exec(text);
  const savedMatch = /Saved:\s*'([^']+)'/i.exec(text);
  if (savedMatch) {
    return { stage: 'frame-saved', savedPath: savedMatch[1], raw: text };
  }
  if (fraMatch) {
    const frame = Number(fraMatch[1]);
    const sample = sampleMatch ? Number(sampleMatch[1]) : null;
    const totalSamples = sampleMatch ? Number(sampleMatch[2]) : null;
    const sampleRatio = sample && totalSamples ? sample / totalSamples : 0;
    const percent = totalFrames && totalFrames > 0
      ? Math.max(0, Math.min(100, Math.round(((frame + sampleRatio) / totalFrames) * 100)))
      : (totalSamples ? Math.round(sampleRatio * 100) : null);
    return {
      stage: totalSamples ? 'sampling' : 'rendering',
      frame,
      sample,
      totalSamples,
      remaining: remMatch ? remMatch[1] : null,
      percent,
      raw: text
    };
  }
  if (/Rendering\s+(\d+)\s*\/\s*(\d+)\s*samples/i.test(text)) {
    const m = /Rendering\s+(\d+)\s*\/\s*(\d+)\s*samples/i.exec(text);
    const sample = Number(m[1]), totalSamples = Number(m[2]);
    return {
      stage: 'sampling',
      sample,
      totalSamples,
      percent: totalSamples ? Math.round((sample / totalSamples) * 100) : null,
      raw: text
    };
  }
  return null;
}
