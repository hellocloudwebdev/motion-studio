// Phase 2: Engine-independent deterministic frame evaluator for Canonical Video IR.
// Evaluates integer-frame properties and easing curves identically for the
// Phase 6 visual editor preview, headless checks, and animation adapters.

const NAMED_EASINGS = {
  linear: t => t,
  none: t => t,
  'power1.out': t => 1 - (1 - t) ** 2,
  'power2.out': t => 1 - (1 - t) ** 3,
  'power3.out': t => 1 - (1 - t) ** 4,
  'power4.out': t => 1 - (1 - t) ** 5,
  'power2.inOut': t => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2),
  'sine.out': t => Math.sin((t * Math.PI) / 2),
  'sine.inOut': t => -(Math.cos(Math.PI * t) - 1) / 2,
  'circ.out': t => Math.sqrt(Math.max(0, 1 - (t - 1) ** 2)),
  'back.out(1.7)': t => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * ((t - 1) ** 3) + c1 * ((t - 1) ** 2);
  },
  step: t => (t >= 1 ? 1 : 0)
};

function solveCubicBezier(x1, y1, x2, y2, x) {
  const sample = (p1, p2, u) => (((1 - 3 * p2 + 3 * p1) * u + (3 * p2 - 6 * p1)) * u + 3 * p1) * u;
  const deriv = (p1, p2, u) => (3 * (1 - 3 * p2 + 3 * p1) * u + 2 * (3 * p2 - 6 * p1)) * u + 3 * p1;
  let u = x;
  for (let i = 0; i < 8; i += 1) {
    const err = sample(x1, x2, u) - x;
    if (Math.abs(err) < 1e-6) break;
    const d = deriv(x1, x2, u);
    if (Math.abs(d) < 1e-6) break;
    u -= err / d;
  }
  u = Math.max(0, Math.min(1, u));
  return sample(y1, y2, u);
}

export function applyEasing(name, progress) {
  const t = Math.max(0, Math.min(1, Number(progress) || 0));
  if (typeof name === 'string') {
    if (NAMED_EASINGS[name]) return NAMED_EASINGS[name](t);
    const bz = /^cubic-bezier\(\s*([0-9.+-]+)\s*,\s*([0-9.+-]+)\s*,\s*([0-9.+-]+)\s*,\s*([0-9.+-]+)\s*\)$/i.exec(name.trim());
    if (bz) {
      const [x1, y1, x2, y2] = [Number(bz[1]), Number(bz[2]), Number(bz[3]), Number(bz[4])];
      if ([x1, y1, x2, y2].every(Number.isFinite) && x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1) {
        return solveCubicBezier(x1, y1, x2, y2, t);
      }
    }
  }
  return NAMED_EASINGS['power3.out'](t);
}

export function evaluateLayerAtFrame(layer, localFrame) {
  if (!layer || typeof layer !== 'object') return null;
  const start = Number.isInteger(layer.startFrame) ? layer.startFrame : 0;
  const duration = Number.isInteger(layer.durationFrames) ? layer.durationFrames : Infinity;
  const active = layer.visible !== false && localFrame >= start && localFrame < start + duration;
  const layerFrame = Math.max(0, localFrame - start);

  const transform = {
    x: Number(layer.transform?.x ?? layer.layout?.x ?? 0),
    y: Number(layer.transform?.y ?? layer.layout?.y ?? 0),
    width: Number(layer.transform?.width ?? layer.layout?.width ?? 0),
    height: Number(layer.transform?.height ?? layer.layout?.height ?? 0),
    scale: Number(layer.transform?.scale ?? 1),
    rotation: Number(layer.transform?.rotation ?? 0),
    opacity: Number(layer.style?.opacity ?? 1)
  };

  const keyframes = Array.isArray(layer.motion?.keyframes)
    ? [...layer.motion.keyframes].filter(kf => kf && Number.isInteger(kf.frame)).sort((a, b) => a.frame - b.frame)
    : [];

  if (keyframes.length > 0) {
    const props = new Set();
    for (const kf of keyframes) {
      for (const key of Object.keys(kf)) {
        if (key !== 'frame' && key !== 'easing' && Number.isFinite(Number(kf[key]))) props.add(key);
      }
    }
    for (const prop of props) {
      const track = keyframes.filter(kf => kf[prop] !== undefined && Number.isFinite(Number(kf[prop])));
      if (!track.length) continue;
      if (layerFrame <= track[0].frame) {
        transform[prop] = Number(track[0][prop]);
      } else if (layerFrame >= track[track.length - 1].frame) {
        transform[prop] = Number(track[track.length - 1][prop]);
      } else {
        for (let i = 1; i < track.length; i += 1) {
          const prev = track[i - 1];
          const cur = track[i];
          if (layerFrame >= prev.frame && layerFrame <= cur.frame) {
            const span = Math.max(1, cur.frame - prev.frame);
            const eased = applyEasing(cur.easing || layer.motion?.easing || 'linear', (layerFrame - prev.frame) / span);
            const a = Number(prev[prop]);
            const b = Number(cur[prop]);
            transform[prop] = a + (b - a) * eased;
            break;
          }
        }
      }
    }
  }

  return { id: layer.id, kind: layer.kind, active, layerFrame, transform, locked: Boolean(layer.locked) };
}

export function evaluateSceneAtFrame(scene, sceneFrame) {
  if (!scene || typeof scene !== 'object') return null;
  const frame = Math.max(0, Math.min(Number(scene.durationFrames) || 0, Math.floor(Number(sceneFrame) || 0)));
  const layers = (Array.isArray(scene.layers) ? scene.layers : [])
    .map(layer => evaluateLayerAtFrame(layer, frame))
    .filter(Boolean);
  let transition = null;
  if (scene.transition?.in && frame < scene.transition.in.durationFrames) {
    transition = { edge: 'in', type: scene.transition.in.type, progress: frame / Math.max(1, scene.transition.in.durationFrames) };
  } else if (scene.transition?.out && frame >= scene.durationFrames - scene.transition.out.durationFrames) {
    const startOut = scene.durationFrames - scene.transition.out.durationFrames;
    transition = { edge: 'out', type: scene.transition.out.type, progress: (frame - startOut) / Math.max(1, scene.transition.out.durationFrames) };
  }
  return { sceneId: scene.id, frame, layers, transition };
}
