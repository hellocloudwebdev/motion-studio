// Phase 2: Bounded, immutable undo/redo command history operating directly on
// Canonical Video IR documents. Used by the visual editor (Phase 6) and AI
// proposal apply/reject flows (Phase 7).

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
