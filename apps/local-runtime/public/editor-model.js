// Pure, zero-DOM, zero-Node-builtin model operations shared by the Phase 6
// browser Visual Editor (editor.js) and automated Node unit tests.
// Every mutating helper works on Canonical Video IR directly (never introduces
// a private editor document format).

export const NAMED_EASINGS = Object.freeze({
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
});

export const TEXT_SPLIT_MODES = Object.freeze(['none', 'chars', 'words', 'lines']);
export const CLONER_MODES = Object.freeze(['none', 'linear', 'grid', 'radial']);
export const FINISHING_PRESET_IDS = Object.freeze(['glass', 'liquid', 'bloom', 'grain', 'chromatic-aberration']);

export const EFFECT_PRESETS = Object.freeze([
  Object.freeze({ id: 'blur', name: 'Soft Blur', defaultParams: { radiusPx: 6 }, cssFilter: params => `blur(${Math.max(0, Number(params?.radiusPx ?? 6))}px)` }),
  Object.freeze({ id: 'glow', name: 'Soft Glow', defaultParams: { intensity: 1.2 }, cssFilter: params => `brightness(${100 + Math.round(Number(params?.intensity ?? 1.2) * 20)}%)` }),
  Object.freeze({ id: 'brightness', name: 'Brightness', defaultParams: { percent: 115 }, cssFilter: params => `brightness(${Math.max(0, Number(params?.percent ?? 115))}%)` }),
  Object.freeze({ id: 'contrast', name: 'Contrast', defaultParams: { percent: 120 }, cssFilter: params => `contrast(${Math.max(0, Number(params?.percent ?? 120))}%)` }),
  Object.freeze({ id: 'saturate', name: 'Saturate', defaultParams: { percent: 135 }, cssFilter: params => `saturate(${Math.max(0, Number(params?.percent ?? 135))}%)` }),
  Object.freeze({ id: 'grayscale', name: 'Grayscale', defaultParams: { percent: 100 }, cssFilter: params => `grayscale(${Math.max(0, Math.min(100, Number(params?.percent ?? 100)))}%)` }),
  Object.freeze({ id: 'glass', name: 'Glass Frost (GLSL)', stage: 'glsl-finishing', defaultParams: { intensity: 0.7 }, cssFilter: params => `blur(${Math.max(0, Math.round(Number(params?.intensity ?? 0.7) * 4))}px) brightness(108%)` }),
  Object.freeze({ id: 'liquid', name: 'Liquid Sheen (GLSL)', stage: 'glsl-finishing', defaultParams: { intensity: 0.6 }, cssFilter: () => 'contrast(112%) saturate(125%)' }),
  Object.freeze({ id: 'bloom', name: 'Soft Bloom (GLSL)', stage: 'glsl-finishing', defaultParams: { intensity: 0.8 }, cssFilter: params => `brightness(${108 + Math.round(Number(params?.intensity ?? 0.8) * 18)}%) contrast(108%)` }),
  Object.freeze({ id: 'grain', name: 'Film Grain (GLSL)', stage: 'glsl-finishing', defaultParams: { amount: 0.35 }, cssFilter: () => 'contrast(105%)' }),
  Object.freeze({ id: 'chromatic-aberration', name: 'Chromatic Shift (GLSL)', stage: 'glsl-finishing', defaultParams: { offset: 0.004 }, cssFilter: () => 'saturate(118%)' })
]);

export const TRANSITION_TYPES = Object.freeze(['none', 'fade', 'wipe', 'slide-left', 'slide-right', 'zoom', 'blur']);

export function parseCubicBezier(spec) {
  if (typeof spec !== 'string') return null;
  const m = /^cubic-bezier\(\s*([0-9.+-]+)\s*,\s*([0-9.+-]+)\s*,\s*([0-9.+-]+)\s*,\s*([0-9.+-]+)\s*\)$/i.exec(spec.trim());
  if (!m) return null;
  const vals = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (!vals.every(Number.isFinite)) return null;
  if (vals[0] < 0 || vals[0] > 1 || vals[2] < 0 || vals[2] > 1) return null;
  return { x1: vals[0], y1: vals[1], x2: vals[2], y2: vals[3] };
}

export function formatCubicBezier({ x1, y1, x2, y2 }) {
  const clamp01 = v => Math.max(0, Math.min(1, Number(v) || 0));
  const clampY = v => Math.max(-0.5, Math.min(1.5, Number(v) || 0));
  const fmt = v => Number(v.toFixed(2));
  return `cubic-bezier(${fmt(clamp01(x1))}, ${fmt(clampY(y1))}, ${fmt(clamp01(x2))}, ${fmt(clampY(y2))})`;
}

export function solveCubicBezier(x1, y1, x2, y2, x) {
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
    const bz = parseCubicBezier(name);
    if (bz) return solveCubicBezier(bz.x1, bz.y1, bz.x2, bz.y2, t);
  }
  return NAMED_EASINGS['power3.out'](t);
}

export function evalLayer(layer, localFrame) {
  const start = Number.isInteger(layer?.startFrame) ? layer.startFrame : 0;
  const dur = Number.isInteger(layer?.durationFrames) ? layer.durationFrames : Infinity;
  const active = layer?.visible !== false && localFrame >= start && localFrame < start + dur;
  const lf = Math.max(0, localFrame - start);
  const t = {
    x: Number(layer?.transform?.x ?? layer?.layout?.x ?? 80),
    y: Number(layer?.transform?.y ?? layer?.layout?.y ?? 80),
    width: Number(layer?.transform?.width ?? layer?.layout?.width ?? (layer?.kind === 'text' ? 680 : 320)),
    height: Number(layer?.transform?.height ?? layer?.layout?.height ?? (layer?.kind === 'text' ? 120 : 180)),
    scale: Number(layer?.transform?.scale ?? 1),
    rotation: Number(layer?.transform?.rotation ?? 0),
    opacity: Number(layer?.style?.opacity ?? 1)
  };
  const kfs = Array.isArray(layer?.motion?.keyframes)
    ? [...layer.motion.keyframes].filter(k => k && Number.isInteger(k.frame)).sort((a, b) => a.frame - b.frame)
    : [];
  if (kfs.length) {
    for (const prop of ['x', 'y', 'width', 'height', 'scale', 'rotation', 'opacity']) {
      const track = kfs.filter(k => k[prop] !== undefined && Number.isFinite(Number(k[prop])));
      if (!track.length) continue;
      if (lf <= track[0].frame) t[prop] = Number(track[0][prop]);
      else if (lf >= track[track.length - 1].frame) t[prop] = Number(track[track.length - 1][prop]);
      else {
        for (let i = 1; i < track.length; i += 1) {
          const a = track[i - 1], b = track[i];
          if (lf >= a.frame && lf <= b.frame) {
            const p = (lf - a.frame) / Math.max(1, b.frame - a.frame);
            const eased = applyEasing(b.easing || layer.motion?.easing || 'linear', p);
            t[prop] = Number(a[prop]) + (Number(b[prop]) - Number(a[prop])) * eased;
            break;
          }
        }
      }
    }
  }
  return { active, layerFrame: lf, ...t };
}

export function buildCanvasFilterFromEffects(effects) {
  if (!Array.isArray(effects) || !effects.length) return 'none';
  const presetMap = new Map(EFFECT_PRESETS.map(p => [p.id, p]));
  const parts = [];
  for (const fx of effects) {
    if (!fx || fx.enabled === false) continue;
    const key = String(fx.id || fx.name || '').trim().toLowerCase();
    const preset = presetMap.get(key);
    if (preset) parts.push(preset.cssFilter(fx.params || preset.defaultParams));
  }
  return parts.length ? parts.join(' ') : 'none';
}

export function makeUniqueLayerId(scene, kind) {
  const used = new Set();
  const collect = list => {
    for (const l of list || []) {
      if (l?.id) used.add(l.id);
      if (Array.isArray(l?.children)) collect(l.children);
    }
  };
  collect(scene?.layers);
  let n = used.size + 1;
  const prefix = `${scene?.id || 'scene'}-${kind}`;
  while (used.has(`${prefix}-${n}`)) n += 1;
  return `${prefix}-${n}`;
}

export function recalcProjectDuration(doc) {
  if (!doc || typeof doc !== 'object') return 0;
  let maxEnd = 0;
  let cursor = 0;
  for (const sc of doc.scenes || []) {
    const start = Number.isInteger(sc?.startFrame) && sc.startFrame >= 0 ? sc.startFrame : cursor;
    const dur = Math.max(1, Number(sc?.durationFrames) || 1);
    maxEnd = Math.max(maxEnd, start + dur);
    cursor = maxEnd;
  }
  doc.project = doc.project && typeof doc.project === 'object' ? doc.project : {};
  doc.project.totalDurationFrames = Math.max(1, maxEnd);
  return doc.project.totalDurationFrames;
}

// Reorder layer in array order (higher index renders on top).
// delta = +1 brings forward (toward top), delta = -1 sends backward.
export function reorderLayer(scene, layerId, delta) {
  if (!scene || !Array.isArray(scene.layers)) return false;
  const idx = scene.layers.findIndex(l => l?.id === layerId);
  if (idx < 0) return false;
  const nextIdx = idx + (delta > 0 ? 1 : -1);
  if (nextIdx < 0 || nextIdx >= scene.layers.length) return false;
  const [item] = scene.layers.splice(idx, 1);
  scene.layers.splice(nextIdx, 0, item);
  return true;
}

export function duplicateLayers(scene, ids, { offset = 24 } = {}) {
  if (!scene || !Array.isArray(scene.layers)) return [];
  const idSet = new Set(ids);
  const created = [];
  for (const layer of [...scene.layers]) {
    if (!idSet.has(layer?.id)) continue;
    const copy = structuredClone(layer);
    copy.id = makeUniqueLayerId(scene, layer.kind || 'layer');
    const rewriteChildren = children => {
      for (const ch of children || []) {
        ch.id = makeUniqueLayerId(scene, ch.kind || 'layer');
        if (Array.isArray(ch.children)) rewriteChildren(ch.children);
      }
    };
    if (Array.isArray(copy.children)) rewriteChildren(copy.children);
    copy.transform = {
      ...(copy.transform || {}),
      x: Number(copy.transform?.x ?? copy.layout?.x ?? 0) + offset,
      y: Number(copy.transform?.y ?? copy.layout?.y ?? 0) + offset
    };
    scene.layers.push(copy);
    created.push(copy.id);
  }
  return created;
}

export function groupSelectedLayers(scene, ids) {
  if (!scene || !Array.isArray(scene.layers)) return null;
  const idSet = new Set(ids);
  const targets = scene.layers.filter(l => idSet.has(l?.id) && !l.locked);
  if (targets.length < 2) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let minStart = Infinity, maxEnd = 0;
  for (const l of targets) {
    const x = Number(l.transform?.x ?? l.layout?.x ?? 0);
    const y = Number(l.transform?.y ?? l.layout?.y ?? 0);
    const w = Number(l.transform?.width ?? l.layout?.width ?? 320);
    const ht = Number(l.transform?.height ?? l.layout?.height ?? 180);
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + ht);
    const s = Number.isInteger(l.startFrame) ? l.startFrame : 0;
    const e = s + (Number.isInteger(l.durationFrames) ? l.durationFrames : scene.durationFrames || 120);
    minStart = Math.min(minStart, s); maxEnd = Math.max(maxEnd, e);
  }

  const groupId = makeUniqueLayerId(scene, 'composite');
  const children = targets.map(l => {
    const copy = structuredClone(l);
    const x = Number(copy.transform?.x ?? copy.layout?.x ?? 0);
    const y = Number(copy.transform?.y ?? copy.layout?.y ?? 0);
    copy.transform = { ...(copy.transform || {}), x: x - minX, y: y - minY };
    if (Number.isInteger(copy.startFrame)) copy.startFrame = Math.max(0, copy.startFrame - minStart);
    return copy;
  });

  const group = {
    id: groupId,
    kind: 'composite',
    startFrame: minStart,
    durationFrames: Math.max(1, maxEnd - minStart),
    visible: true,
    locked: false,
    transform: { x: minX, y: minY, width: Math.max(24, maxX - minX), height: Math.max(24, maxY - minY), rotation: 0, scale: 1 },
    style: { opacity: 1 },
    children
  };

  const firstIdx = scene.layers.findIndex(l => idSet.has(l?.id) && !l.locked);
  const removed = new Set(targets.map(t => t.id));
  scene.layers = scene.layers.filter(l => !removed.has(l?.id));
  scene.layers.splice(Math.max(0, Math.min(firstIdx, scene.layers.length)), 0, group);
  return groupId;
}

export function ungroupLayer(scene, groupId) {
  if (!scene || !Array.isArray(scene.layers)) return [];
  const idx = scene.layers.findIndex(l => l?.id === groupId);
  if (idx < 0) return [];
  const group = scene.layers[idx];
  if (group.kind !== 'composite' || !Array.isArray(group.children) || !group.children.length) return [];
  const gx = Number(group.transform?.x ?? 0);
  const gy = Number(group.transform?.y ?? 0);
  const gs = Number.isInteger(group.startFrame) ? group.startFrame : 0;
  const restored = group.children.map(ch => {
    const copy = structuredClone(ch);
    copy.transform = {
      ...(copy.transform || {}),
      x: Number(copy.transform?.x ?? 0) + gx,
      y: Number(copy.transform?.y ?? 0) + gy
    };
    copy.startFrame = Math.max(0, (Number.isInteger(copy.startFrame) ? copy.startFrame : 0) + gs);
    return copy;
  });
  scene.layers.splice(idx, 1, ...restored);
  return restored.map(l => l.id);
}

export function alignLayers(scene, ids, mode, canvasW = 1920, canvasH = 1080) {
  const targets = (scene?.layers || []).filter(l => ids.includes(l?.id) && !l.locked);
  if (!targets.length) return false;
  const box = l => ({
    x: Number(l.transform?.x ?? 0), y: Number(l.transform?.y ?? 0),
    w: Number(l.transform?.width ?? 320), h: Number(l.transform?.height ?? 180)
  });
  const ref = targets.length === 1
    ? { minX: 0, minY: 0, maxX: canvasW, maxY: canvasH }
    : targets.reduce((acc, l) => {
      const b = box(l);
      return { minX: Math.min(acc.minX, b.x), minY: Math.min(acc.minY, b.y), maxX: Math.max(acc.maxX, b.x + b.w), maxY: Math.max(acc.maxY, b.y + b.h) };
    }, { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });

  for (const l of targets) {
    const b = box(l);
    l.transform = { ...(l.transform || {}) };
    if (mode === 'left') l.transform.x = Math.round(ref.minX);
    else if (mode === 'center') l.transform.x = Math.round((ref.minX + ref.maxX - b.w) / 2);
    else if (mode === 'right') l.transform.x = Math.round(ref.maxX - b.w);
    else if (mode === 'top') l.transform.y = Math.round(ref.minY);
    else if (mode === 'middle') l.transform.y = Math.round((ref.minY + ref.maxY - b.h) / 2);
    else if (mode === 'bottom') l.transform.y = Math.round(ref.maxY - b.h);
  }
  return true;
}

export function distributeLayers(scene, ids, axis) {
  const targets = (scene?.layers || []).filter(l => ids.includes(l?.id) && !l.locked);
  if (targets.length < 3) return false;
  const key = axis === 'x' ? 'x' : 'y';
  const dim = axis === 'x' ? 'width' : 'height';
  targets.sort((a, b) => Number(a.transform?.[key] ?? 0) - Number(b.transform?.[key] ?? 0));
  const first = Number(targets[0].transform?.[key] ?? 0);
  const last = targets[targets.length - 1];
  const lastEnd = Number(last.transform?.[key] ?? 0) + Number(last.transform?.[dim] ?? 0);
  const totalSize = targets.reduce((sum, l) => sum + Number(l.transform?.[dim] ?? 0), 0);
  const gap = (lastEnd - first - totalSize) / (targets.length - 1);
  let cursor = first;
  for (const l of targets) {
    l.transform = { ...(l.transform || {}), [key]: Math.round(cursor) };
    cursor += Number(l.transform?.[dim] ?? 0) + gap;
  }
  return true;
}

export function moveKeyframe(layer, fromFrame, toFrame, maxDuration = Infinity) {
  if (!layer || !Array.isArray(layer.motion?.keyframes)) return false;
  const idx = layer.motion.keyframes.findIndex(k => k?.frame === fromFrame);
  if (idx < 0) return false;
  const clamped = Math.max(0, Math.min(Number.isFinite(maxDuration) ? maxDuration : 999999, Math.round(toFrame)));
  if (clamped === fromFrame) return false;
  // Refuse colliding onto another distinct keyframe frame silently
  const existingIdx = layer.motion.keyframes.findIndex((k, i) => i !== idx && k?.frame === clamped);
  if (existingIdx >= 0) layer.motion.keyframes.splice(existingIdx, 1);
  const updated = layer.motion.keyframes.find(k => k?.frame === fromFrame);
  if (!updated) return false;
  updated.frame = clamped;
  layer.motion.keyframes.sort((a, b) => a.frame - b.frame);
  return true;
}

export function duplicateScene(doc, sceneIdx) {
  if (!Array.isArray(doc?.scenes) || !doc.scenes[sceneIdx]) return -1;
  const src = doc.scenes[sceneIdx];
  const copy = structuredClone(src);
  const usedSceneIds = new Set(doc.scenes.map(s => s.id));
  let n = doc.scenes.length + 1;
  while (usedSceneIds.has(`${src.id}-copy-${n}`)) n += 1;
  copy.id = `${src.id}-copy-${n}`.slice(0, 80);
  copy.name = `${src.name} (Copy)`;
  copy.layers = [];
  const tempHolder = { id: copy.id, layers: [] };
  for (const l of src.layers || []) {
    const lc = structuredClone(l);
    lc.id = makeUniqueLayerId(tempHolder, lc.kind || 'layer');
    tempHolder.layers.push(lc);
    copy.layers.push(lc);
  }
  doc.scenes.splice(sceneIdx + 1, 0, copy);
  recalcProjectDuration(doc);
  return sceneIdx + 1;
}

export function deleteScene(doc, sceneIdx) {
  if (!Array.isArray(doc?.scenes) || doc.scenes.length <= 1 || !doc.scenes[sceneIdx]) return -1;
  doc.scenes.splice(sceneIdx, 1);
  recalcProjectDuration(doc);
  return Math.max(0, Math.min(sceneIdx, doc.scenes.length - 1));
}
