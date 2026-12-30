const DEFAULT_CAPABILITIES = {
  'hyperframes': ['2d-motion', 'kinetic-typography', 'charts', 'shapes', 'web-layout', 'image', 'video-clip', 'audio-clip'],
  // Specialist compositing and VFX are handled by EffectCraft (free craft stack).
  'effectcraft': ['compositing', 'vfx', 'tracking', 'roto', 'advanced-typography', 'motion-graphics'],
  'blender': ['3d', 'simulation', 'product-visualization', 'camera-animation', 'lighting'],
  'threejs': ['webgl', 'shader', 'procedural-3d', 'interactive-3d'],
  'ffmpeg': ['transcode', 'trim', 'scale', 'audio-mix', 'image-sequence', 'media-probe']
};

function inferEngine(layer) {
  if (layer.engineHint && layer.engineHint !== 'auto') return layer.engineHint;
  const caps = new Set(layer.requiredCapabilities || []);
  if (['transcode', 'trim', 'scale', 'image-sequence', 'media-probe'].some(x => caps.has(x))) return 'ffmpeg';
  if (layer.kind === '3d' || ['simulation', 'product-visualization', 'lighting'].some(x => caps.has(x))) return 'blender';
  if (['shader', 'webgl', 'procedural-3d', 'interactive-3d'].some(x => caps.has(x))) return 'threejs';
  if (['compositing', 'vfx', 'tracking', 'roto', 'advanced-typography'].some(x => caps.has(x))) return 'effectcraft';
  // Video and audio assets are timeline clips inside a HyperFrames composition;
  // FFmpeg is a media preprocessor/delivery engine, not the visual scene compositor.
  return 'hyperframes';
}

function collectLayerRoutes(layer, out = []) {
  if (!layer || typeof layer !== 'object') return out;
  if (layer.kind === 'composite' && Array.isArray(layer.children) && layer.children.length > 0 && (!layer.engineHint || layer.engineHint === 'auto')) {
    for (const child of layer.children) collectLayerRoutes(child, out);
    return out;
  }
  out.push({ engine: inferEngine(layer), layer });
  return out;
}

export function routeScenes(project, options = {}) {
  const capabilityMap = options.capabilities && typeof options.capabilities === 'object' && !Array.isArray(options.capabilities)
    ? options.capabilities
    : DEFAULT_CAPABILITIES;
  const availableEngines = new Set(options.availableEngines || Object.keys(capabilityMap));
  const resourcePolicy = { maxWorkers: 1, draftPreview: true, ...options.resourcePolicy };
  // Editorial assembly is owned by FilmCraft (free craft stack).
  const editorialEngine = options.editorialEngine || 'filmcraft';
  const plans = [];
  const issues = [];
  for (const scene of project.scenes || []) {
    const grouped = new Map();
    for (const layer of scene.layers || []) {
      for (const { engine, layer: targetLayer } of collectLayerRoutes(layer)) {
        const supported = capabilityMap[engine] || [];
        const missingCapabilities = (targetLayer.requiredCapabilities || []).filter(cap => !supported.includes(cap));
        if (!availableEngines.has(engine)) issues.push({ code: 'ENGINE_UNAVAILABLE', severity: 'error', sceneId: scene.id, layerId: targetLayer.id, engine, message: `${engine} is required by layer ${targetLayer.id}, but is not available in this runtime.` });
        if (missingCapabilities.length) issues.push({ code: 'CAPABILITY_UNMAPPED', severity: 'warning', sceneId: scene.id, layerId: targetLayer.id, engine, missingCapabilities, message: `Engine capability map does not yet describe: ${missingCapabilities.join(', ')}.` });
        if (!grouped.has(engine)) grouped.set(engine, []);
        grouped.get(engine).push(targetLayer.id);
      }
    }
    const tasks = [...grouped.entries()].map(([engine, layerIds], index) => ({
      taskId: `${scene.id}:${engine}`, engine, layerIds, sequence: index,
      outputContract: scene.outputContract || { width: project.project.canvas.width, height: project.project.canvas.height, frameRate: project.project.frameRate, durationFrames: scene.durationFrames, colorSpace: project.project.colorSpace || 'Rec.709', alpha: false }
    }));
    plans.push({ sceneId: scene.id, name: scene.name, durationFrames: scene.durationFrames, tasks, assembly: { engine: editorialEngine, required: true }, delivery: { engine: 'ffmpeg', required: true } });
  }
  return { plans, issues, executionPolicy: { maxWorkers: Math.max(1, Math.min(4, Number(resourcePolicy.maxWorkers) || 1)), draftPreview: Boolean(resourcePolicy.draftPreview), resumeFromCheckpoint: resourcePolicy.resumeFromCheckpoint !== false }, summary: { scenes: plans.length, engineTasks: plans.reduce((n, x) => n + x.tasks.length, 0), blockedTasks: issues.filter(x => x.code === 'ENGINE_UNAVAILABLE').length } };
}

export const engineCapabilities = DEFAULT_CAPABILITIES;
