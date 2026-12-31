// Phase 2 + selective single-step undo (inspired by Phantom-Con-Artist/jatraa src/film/history.ts, MIT).
// Bounded, immutable undo/redo + targeted rollback operating directly on Canonical Video IR documents.

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Computes atomic layer- and top-level-scoped changes between two IR documents.
 */
export function diffIrChanges(before, after) {
  const changes = [];
  if (!before || !after) return changes;
  for (const key of ['project', 'brand', 'assets', 'delivery', 'markers', 'extensions']) {
    if (!deepEqual(before[key], after[key])) {
      changes.push({ kind: 'section', key, from: structuredClone(before[key]), to: structuredClone(after[key]) });
    }
  }
  const beforeScenes = new Map((before.scenes || []).map(s => [s.id, s]));
  const afterScenes = new Map((after.scenes || []).map(s => [s.id, s]));
  for (const [sceneId, aScene] of afterScenes) {
    const bScene = beforeScenes.get(sceneId);
    if (!bScene) {
      changes.push({ kind: 'scene-add', sceneId, scene: structuredClone(aScene) });
      continue;
    }
    const bLayers = new Map((bScene.layers || []).map(l => [l.id, l]));
    const aLayers = new Map((aScene.layers || []).map(l => [l.id, l]));
    for (const [layerId, aLayer] of aLayers) {
      const bLayer = bLayers.get(layerId);
      if (!bLayer) {
        changes.push({ kind: 'layer-add', sceneId, layerId, layer: structuredClone(aLayer) });
      } else if (!deepEqual(bLayer, aLayer)) {
        changes.push({ kind: 'layer-set', sceneId, layerId, from: structuredClone(bLayer), to: structuredClone(aLayer) });
      }
    }
    for (const [layerId, bLayer] of bLayers) {
      if (!aLayers.has(layerId)) {
        changes.push({ kind: 'layer-remove', sceneId, layerId, layer: structuredClone(bLayer) });
      }
    }
    const bMeta = { ...bScene, layers: undefined };
    const aMeta = { ...aScene, layers: undefined };
    if (!deepEqual(bMeta, aMeta)) {
      changes.push({ kind: 'scene-meta', sceneId, from: structuredClone(bMeta), to: structuredClone(aMeta) });
    }
  }
  for (const [sceneId, bScene] of beforeScenes) {
    if (!afterScenes.has(sceneId)) {
      changes.push({ kind: 'scene-remove', sceneId, scene: structuredClone(bScene) });
    }
  }
  return changes;
}

/**
 * Reverts a specific list of atomic changes on top of `currentDoc`, keeping all
 * unrelated edits made afterward. Reports conflicts instead of silently clobbering.
 */
export function revertIrChanges(currentDoc, changes = []) {
  const next = structuredClone(currentDoc);
  const conflicts = [];
  const applied = [];
  const findScene = id => (next.scenes || []).find(s => s.id === id);

  for (const ch of changes) {
    if (ch.kind === 'section') {
      if (!deepEqual(next[ch.key], ch.to)) conflicts.push({ change: ch.kind, target: ch.key, reason: 'section modified after this step' });
      else { next[ch.key] = structuredClone(ch.from); applied.push(`${ch.key}`); }
    } else if (ch.kind === 'layer-set') {
      const sc = findScene(ch.sceneId);
      const idx = sc?.layers?.findIndex(l => l.id === ch.layerId) ?? -1;
      if (!sc || idx < 0 || !deepEqual(sc.layers[idx], ch.to)) {
        conflicts.push({ change: ch.kind, target: `${ch.sceneId}/${ch.layerId}`, reason: 'layer modified or removed after this step' });
      } else {
        sc.layers[idx] = structuredClone(ch.from);
        applied.push(`${ch.sceneId}/${ch.layerId}`);
      }
    } else if (ch.kind === 'layer-add') {
      const sc = findScene(ch.sceneId);
      const idx = sc?.layers?.findIndex(l => l.id === ch.layerId) ?? -1;
      if (!sc || idx < 0 || !deepEqual(sc.layers[idx], ch.layer)) {
        conflicts.push({ change: ch.kind, target: `${ch.sceneId}/${ch.layerId}`, reason: 'added layer modified or removed since' });
      } else {
        sc.layers.splice(idx, 1);
        applied.push(`-${ch.sceneId}/${ch.layerId}`);
      }
    } else if (ch.kind === 'layer-remove') {
      const sc = findScene(ch.sceneId);
      if (!sc || sc.layers?.some(l => l.id === ch.layerId)) {
        conflicts.push({ change: ch.kind, target: `${ch.sceneId}/${ch.layerId}`, reason: 'scene missing or layer ID re-created since' });
      } else {
        sc.layers = sc.layers || [];
        sc.layers.push(structuredClone(ch.layer));
        applied.push(`+${ch.sceneId}/${ch.layerId}`);
      }
    } else if (ch.kind === 'scene-add') {
      const idx = (next.scenes || []).findIndex(s => s.id === ch.sceneId);
      if (idx < 0 || !deepEqual(next.scenes[idx], ch.scene)) {
        conflicts.push({ change: ch.kind, target: ch.sceneId, reason: 'added scene modified or removed since' });
      } else {
        next.scenes.splice(idx, 1);
        applied.push(`-${ch.sceneId}`);
      }
    } else if (ch.kind === 'scene-remove') {
      if ((next.scenes || []).some(s => s.id === ch.sceneId)) {
        conflicts.push({ change: ch.kind, target: ch.sceneId, reason: 'removed scene ID re-created since' });
      } else {
        next.scenes = next.scenes || [];
        next.scenes.push(structuredClone(ch.scene));
        applied.push(`+${ch.sceneId}`);
      }
    } else if (ch.kind === 'scene-meta') {
      const sc = findScene(ch.sceneId);
      const curMeta = sc ? { ...sc, layers: undefined } : null;
      if (!sc || !deepEqual(curMeta, ch.to)) {
        conflicts.push({ change: ch.kind, target: `${ch.sceneId}:meta`, reason: 'scene metadata changed since' });
      } else {
        const layers = sc.layers;
        Object.keys(sc).forEach(k => delete sc[k]);
        Object.assign(sc, structuredClone(ch.from), { layers });
        applied.push(`${ch.sceneId}:meta`);
      }
    }
  }
  return { ok: conflicts.length === 0, document: conflicts.length === 0 ? next : currentDoc, applied, conflicts };
}

export function summarizeIrDiff(before, after) {
  const changes = [];
  if (!before || !after) return ['document-initialized'];
  if (JSON.stringify(before.project) !== JSON.stringify(after.project)) changes.push('project');
  if (JSON.stringify(before.brand) !== JSON.stringify(after.brand)) changes.push('brand');
  if (JSON.stringify(before.assets) !== JSON.stringify(after.assets)) changes.push('assets');
  if (JSON.stringify(before.delivery) !== JSON.stringify(after.delivery)) changes.push('delivery');
  const beforeScenes = new Map((before.scenes || []).map(s => [s.id, JSON.stringify(s)]));
  const afterScenes = new Map((after.scenes || []).map(s => [s.id, JSON.stringify(s)]));
  for (const [id, json] of afterScenes) {
    if (!beforeScenes.has(id)) changes.push(`scene:+${id}`);
    else if (beforeScenes.get(id) !== json) changes.push(`scene:${id}`);
  }
  for (const id of beforeScenes.keys()) {
    if (!afterScenes.has(id)) changes.push(`scene:-${id}`);
  }
  if (JSON.stringify(before.markers) !== JSON.stringify(after.markers)) changes.push('markers');
  if (JSON.stringify(before.extensions) !== JSON.stringify(after.extensions)) changes.push('extensions');
  return changes;
}

export function createDocumentHistory(initialDocument, { maxEntries = 100 } = {}) {
  if (!initialDocument || typeof initialDocument !== 'object') {
    throw new TypeError('createDocumentHistory requires an initial document object.');
  }
  const cap = Math.max(2, Math.floor(Number(maxEntries) || 100));
  let entries = [{ label: 'Initial state', snapshot: structuredClone(initialDocument), diff: [], at: new Date().toISOString() }];
  let cursor = 0;
  let savedCursor = 0;

  return {
    current: () => structuredClone(entries[cursor].snapshot),
    canUndo: () => cursor > 0,
    canRedo: () => cursor < entries.length - 1,
    isDirty: () => cursor !== savedCursor,
    markSaved: () => { savedCursor = cursor; },
    push(nextDocument, { label = 'Edit', at = new Date().toISOString() } = {}) {
      if (!nextDocument || typeof nextDocument !== 'object') throw new TypeError('Document snapshot must be an object.');
      const prev = entries[cursor].snapshot;
      const diff = summarizeIrDiff(prev, nextDocument);
      if (diff.length === 0) return { pushed: false, cursor, length: entries.length };
      if (cursor < entries.length - 1) {
        entries = entries.slice(0, cursor + 1);
        if (savedCursor > cursor) savedCursor = -1;
      }
      entries.push({ label: String(label || 'Edit').slice(0, 120), snapshot: structuredClone(nextDocument), diff, at });
      if (entries.length > cap) {
        const overflow = entries.length - cap;
        entries = entries.slice(overflow);
        savedCursor = savedCursor >= overflow ? savedCursor - overflow : -1;
      }
      cursor = entries.length - 1;
      return { pushed: true, cursor, length: entries.length, diff };
    },
    undo() {
      if (cursor <= 0) return null;
      cursor -= 1;
      return { label: entries[cursor + 1].label, document: structuredClone(entries[cursor].snapshot), cursor };
    },
    redo() {
      if (cursor >= entries.length - 1) return null;
      cursor += 1;
      return { label: entries[cursor].label, document: structuredClone(entries[cursor].snapshot), cursor };
    },
    summary() {
      return {
        cursor,
        length: entries.length,
        canUndo: cursor > 0,
        canRedo: cursor < entries.length - 1,
        dirty: cursor !== savedCursor,
        entries: entries.map((e, i) => ({ index: i, label: e.label, diff: e.diff, at: e.at, active: i === cursor }))
      };
    }
  };
}
