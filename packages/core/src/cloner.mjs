// Shared deterministic procedural cloner (linear / grid / radial) with seeded PRNG jitter.
// Used by both HyperFrames (2D) and Three.js (3D) adapters with zero duplication.

export function createSeededRng(seed = 0x4d53) {
  let state = (Number.isInteger(seed) ? seed : 0x4d53) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function computeClonerInstances(cloner, { maxCount = 200 } = {}) {
  if (!cloner || typeof cloner !== 'object') return { instances: [], truncated: false };
  const mode = cloner.mode || 'linear';
  if (!['linear', 'grid', 'radial'].includes(mode)) {
    throw new Error(`Unsupported cloner mode: ${String(mode)}. Use linear, grid, or radial.`);
  }
  const requested = Math.max(1, Math.round(Number(cloner.count) || 1));
  const limit = Math.max(1, Number(maxCount) || 200);
  const count = Math.min(requested, limit);
  const truncated = requested > limit;
  const rng = createSeededRng(Number.isInteger(cloner.seed) ? cloner.seed : 0x4d53);
  const jitter = Number.isFinite(Number(cloner.jitter)) ? Math.max(0, Number(cloner.jitter)) : 0;
  const spacingX = Number.isFinite(Number(cloner.spacingX)) ? Number(cloner.spacingX) : 60;
  const spacingY = Number.isFinite(Number(cloner.spacingY)) ? Number(cloner.spacingY) : 0;
  const spacingZ = Number.isFinite(Number(cloner.spacingZ)) ? Number(cloner.spacingZ) : 0;
  const scaleStep = Number.isFinite(Number(cloner.scaleStep)) ? Number(cloner.scaleStep) : 0;
  const rotationStep = Number.isFinite(Number(cloner.rotationStep)) ? Number(cloner.rotationStep) : 0;
  const opacityStep = Number.isFinite(Number(cloner.opacityStep)) ? Number(cloner.opacityStep) : 0;
  const staggerFrames = Number.isInteger(cloner.staggerFrames) && cloner.staggerFrames > 0 ? cloner.staggerFrames : 0;
  const cols = Math.max(1, Math.round(Number(cloner.cols) || Math.ceil(Math.sqrt(count))));
  const radius = Number.isFinite(Number(cloner.radius)) ? Number(cloner.radius) : 160;
  const startAngle = Number.isFinite(Number(cloner.startAngle)) ? Number(cloner.startAngle) : 0;
  const endAngle = Number.isFinite(Number(cloner.endAngle)) ? Number(cloner.endAngle) : 360;

  const instances = [];
  for (let i = 0; i < count; i += 1) {
    let x = 0, y = 0, z = 0, rotation = i * rotationStep;
    if (mode === 'linear') {
      x = i * spacingX;
      y = i * spacingY;
      z = i * spacingZ;
    } else if (mode === 'grid') {
      const col = i % cols;
      const row = Math.floor(i / cols);
      x = col * spacingX;
      y = row * (spacingY || spacingX);
    } else {
      const span = endAngle - startAngle;
      const divisor = Math.abs(span) >= 360 ? count : Math.max(1, count - 1);
      const deg = startAngle + (span * i) / divisor;
      const rad = (deg * Math.PI) / 180;
      x = Math.cos(rad) * radius;
      y = Math.sin(rad) * radius;
      rotation = deg + i * rotationStep;
    }
    if (jitter > 0) {
      x += (rng() - 0.5) * 2 * jitter;
      y += (rng() - 0.5) * 2 * jitter;
      z += (rng() - 0.5) * 2 * jitter;
    }
    instances.push({
      index: i,
      x: Number(x.toFixed(3)),
      y: Number(y.toFixed(3)),
      z: Number(z.toFixed(3)),
      scale: Number(Math.max(0.05, 1 + i * scaleStep).toFixed(4)),
      rotation: Number(rotation.toFixed(3)),
      opacity: Number(Math.max(0, Math.min(1, 1 + i * opacityStep)).toFixed(4)),
      delayFrames: i * staggerFrames
    });
  }
  return { instances, truncated, mode };
}
