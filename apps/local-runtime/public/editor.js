// Phase 6: Direct-manipulation Motion Studio Visual Editor.
// Operates DIRECTLY on the Canonical Video IR (zero private document format).
// Saves via PUT /api/projects/:id with expectedRevision compare-and-swap.
// Rendering loop stays isolated from DOM/state churn during playback.

const EASINGS = {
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
  'back.out(1.7)': t => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * ((t - 1) ** 3) + c1 * ((t - 1) ** 2); }
};

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else if (k === 'class') node.className = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child !== null && child !== undefined && child !== false) {
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }
  return node;
}

function evalLayer(layer, localFrame) {
  const start = Number.isInteger(layer.startFrame) ? layer.startFrame : 0;
  const dur = Number.isInteger(layer.durationFrames) ? layer.durationFrames : Infinity;
  const active = layer.visible !== false && localFrame >= start && localFrame < start + dur;
  const lf = Math.max(0, localFrame - start);
  const t = {
    x: Number(layer.transform?.x ?? layer.layout?.x ?? 80),
    y: Number(layer.transform?.y ?? layer.layout?.y ?? 80),
    width: Number(layer.transform?.width ?? layer.layout?.width ?? (layer.kind === 'text' ? 680 : 320)),
    height: Number(layer.transform?.height ?? layer.layout?.height ?? (layer.kind === 'text' ? 120 : 180)),
    scale: Number(layer.transform?.scale ?? 1),
    rotation: Number(layer.transform?.rotation ?? 0),
    opacity: Number(layer.style?.opacity ?? 1)
  };
  const kfs = Array.isArray(layer.motion?.keyframes)
    ? [...layer.motion.keyframes].filter(k => k && Number.isInteger(k.frame)).sort((a, b) => a.frame - b.frame)
    : [];
  if (kfs.length) {
    for (const prop of ['x', 'y', 'width', 'height', 'scale', 'rotation', 'opacity']) {
      const track = kfs.filter(k => k[prop] !== undefined && Number.isFinite(Number(k[prop])));
      if (!track.length) continue;
      if (lf <= track[0].frame) t[prop] = Number(track[0][prop]);
      else if (lf >= track[track.length - 1].frame) t[prop] = Number(track[track.length - 1][prop]);
      else {
        for (let i = 1; i < track.length; i++) {
          const a = track[i - 1], b = track[i];
          if (lf >= a.frame && lf <= b.frame) {
            const p = (lf - a.frame) / Math.max(1, b.frame - a.frame);
            const easeFn = EASINGS[b.easing || layer.motion?.easing || 'linear'] || EASINGS.linear;
            t[prop] = Number(a[prop]) + (Number(b[prop]) - Number(a[prop])) * easeFn(p);
            break;
          }
        }
      }
    }
  }
  return { active, layerFrame: lf, ...t };
}

function makeLayerId(scene, kind) {
  const used = new Set((scene.layers || []).map(l => l.id));
  let n = (scene.layers || []).length + 1;
  while (used.has(`${scene.id}-${kind}-${n}`)) n += 1;
  return `${scene.id}-${kind}-${n}`;
}

export function buildVisualEditor({ project: initialProject, projectId, api, toast, onProjectSaved }) {
  if (!initialProject) {
    return h('div', { class: 'me-shell', style: 'align-items:center;justify-content:center;padding:32px;' }, [
      h('p', { class: 'dim', text: 'Select or create a project first to open the Visual Editor.' })
    ]);
  }

  // Immutable undo/redo history stack over Canonical Video IR snapshots
  let history = [structuredClone(initialProject)];
  let histIdx = 0;
  let savedIdx = 0;
  let doc = structuredClone(initialProject);
  let activeSceneIdx = 0;
  let selectedIds = new Set();
  let playFrame = 0;
  let playing = false;
  let rafId = null;
  let playStartTime = 0;
  let playStartFrame = 0;
  let zoom = 0.5;
  let panX = 0;
  let panY = 0;
  let snapGrid = true;
  let showSafeArea = true;
  let pxPerFrame = 6;
  const SNAP = 16;

  const activeScene = () => {
    if (!Array.isArray(doc.scenes) || !doc.scenes.length) {
      doc.scenes = [{ id: 'scene-1', name: 'Scene 1', intent: 'Opening', durationFrames: 120, layers: [] }];
    }
    if (activeSceneIdx >= doc.scenes.length) activeSceneIdx = 0;
    return doc.scenes[activeSceneIdx];
  };
  const fpsVal = () => {
    const fr = doc.project?.frameRate;
    return fr?.numerator && fr?.denominator ? fr.numerator / fr.denominator : 30;
  };
  const canvasW = () => Number(doc.project?.canvas?.width) || 1920;
  const canvasH = () => Number(doc.project?.canvas?.height) || 1080;
  const isDirty = () => histIdx !== savedIdx;

  const commit = (label = 'Edit', { rerender = true } = {}) => {
    if (histIdx < history.length - 1) {
      history = history.slice(0, histIdx + 1);
      if (savedIdx > histIdx) savedIdx = -1;
    }
    history.push(structuredClone(doc));
    if (history.length > 60) {
      history.shift();
      savedIdx = savedIdx > 0 ? savedIdx - 1 : -1;
    }
    histIdx = history.length - 1;
    if (rerender) renderAll();
    else { drawCanvas(); syncMeta(); }
  };

  const undo = () => {
    if (histIdx <= 0) return;
    histIdx -= 1;
    doc = structuredClone(history[histIdx]);
    selectedIds = new Set([...selectedIds].filter(id => (activeScene().layers || []).some(l => l.id === id)));
    renderAll();
  };
  const redo = () => {
    if (histIdx >= history.length - 1) return;
    histIdx += 1;
    doc = structuredClone(history[histIdx]);
    renderAll();
  };

  const saveProject = async () => {
    if (!projectId) { toast('No active project folder selected.', 'err'); return; }
    const payload = { project: doc };
    if (Number.isInteger(doc.project?.revision)) payload.expectedRevision = doc.project.revision;
    try {
      const saved = await api('PUT', '/api/projects/' + encodeURIComponent(projectId), payload);
      if (Number.isInteger(saved.revision)) {
        doc.project = doc.project && typeof doc.project === 'object' ? doc.project : {};
        doc.project.revision = saved.revision;
        history[histIdx] = structuredClone(doc);
      }
      savedIdx = histIdx;
      if (typeof onProjectSaved === 'function') onProjectSaved(structuredClone(doc));
      toast(`Saved revision ${doc.project?.revision ?? '?'}.`, 'ok');
      syncMeta();
    } catch (err) {
      toast('Save failed: ' + err.message, 'err');
    }
  };

  // DOM Containers
  const shell = h('div', { class: 'me-shell', tabindex: '0' });
  const toolbar = h('div', { class: 'me-toolbar' });
  const main = h('div', { class: 'me-main' });
  const leftPanel = h('div', { class: 'me-panel me-panel-left' });
  const viewport = h('div', { class: 'me-viewport' });
  const canvas = h('canvas', { class: 'me-canvas' });
  const ctx = canvas.getContext('2d');
  viewport.appendChild(canvas);
  const rightPanel = h('div', { class: 'me-panel me-panel-right' });
  const timeline = h('div', { class: 'me-timeline' });
  main.append(leftPanel, viewport, rightPanel);
  shell.append(toolbar, main, timeline);

  const metaBadge = h('span', { class: 'dim mono', style: 'font-size:11.5px;' });
  const frameReadout = h('span', { class: 'mono', style: 'font-size:11.5px;min-width:96px;text-align:center;' });
  const playheadEl = h('div', { class: 'me-tl-playhead' });

  const syncMeta = () => {
    const s = activeScene();
    metaBadge.textContent = `${projectId || 'local'} · r${doc.project?.revision ?? 1}${isDirty() ? ' • unsaved' : ''}`;
    frameReadout.textContent = `f${playFrame} / ${s.durationFrames} (${(playFrame / fpsVal()).toFixed(2)}s)`;
    playheadEl.style.left = `${190 + playFrame * pxPerFrame}px`;
  };

  // ---- Isolated Canvas Rendering Loop ----
  const layerBoxes = new Map();

  const drawCanvas = () => {
    const cw = canvasW(), ch = canvasH();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const dw = Math.max(160, Math.round(cw * zoom));
    const dh = Math.max(90, Math.round(ch * zoom));
    if (canvas.width !== dw * dpr || canvas.height !== dh * dpr) {
      canvas.width = dw * dpr;
      canvas.height = dh * dpr;
      canvas.style.width = `${dw}px`;
      canvas.style.height = `${dh}px`;
    }
    canvas.style.transform = `translate(${panX}px, ${panY}px)`;
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, 0, 0);

    const bg = doc.brand?.colors?.background || '#101014';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cw, ch);

    if (snapGrid) {
      ctx.strokeStyle = 'rgba(255,255,255,0.045)';
      ctx.lineWidth = 1 / zoom;
      for (let x = 0; x < cw; x += SNAP * 4) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ch); ctx.stroke(); }
      for (let y = 0; y < ch; y += SNAP * 4) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cw, y); ctx.stroke(); }
    }

    if (showSafeArea) {
      const mx = cw * 0.05, my = ch * 0.05;
      ctx.save();
      ctx.setLineDash([8 / zoom, 6 / zoom]);
      ctx.strokeStyle = 'rgba(56,189,248,0.4)';
      ctx.lineWidth = 1.5 / zoom;
      ctx.strokeRect(mx, my, cw - mx * 2, ch - my * 2);
      ctx.restore();
    }

    layerBoxes.clear();
    const s = activeScene();
    for (const layer of s.layers || []) {
      const ev = evalLayer(layer, playFrame);
      if (!ev.active) continue;
      layerBoxes.set(layer.id, ev);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, ev.opacity));
      const cx = ev.x + ev.width / 2, cy = ev.y + ev.height / 2;
      ctx.translate(cx, cy);
      if (ev.rotation) ctx.rotate((ev.rotation * Math.PI) / 180);
      if (ev.scale !== 1) ctx.scale(ev.scale, ev.scale);
      const x = -ev.width / 2, y = -ev.height / 2;

      if (layer.kind === 'shape') {
        ctx.fillStyle = layer.style?.backgroundColor || '#38bdf8';
        const r = Math.min(ev.width / 2, ev.height / 2, Number(layer.style?.borderRadius ?? 0));
        ctx.beginPath();
        ctx.roundRect(x, y, ev.width, ev.height, Math.max(0, r));
        ctx.fill();
      } else if (layer.kind === 'text') {
        const typo = layer.typography || {};
        const size = Number(typo.sizePx) || 48;
        ctx.fillStyle = layer.style?.color || '#ffffff';
        ctx.font = `${typo.weight || 700} ${size}px "${typo.family || 'Segoe UI'}", Arial, sans-serif`;
        ctx.textBaseline = 'top';
        const text = String(layer.content?.text ?? layer.content ?? layer.text ?? 'Text');
        const words = text.split(/\s+/);
        let line = '', yy = y + 6;
        const lh = size * (Number(typo.lineHeight) || 1.15);
        for (const w of words) {
          const test = line ? line + ' ' + w : w;
          if (ctx.measureText(test).width > ev.width - 12 && line) {
            ctx.fillText(line, x + 6, yy);
            line = w; yy += lh;
          } else line = test;
        }
        if (line) ctx.fillText(line, x + 6, yy);
      } else {
        ctx.fillStyle = layer.style?.backgroundColor || 'rgba(148,163,184,0.2)';
        ctx.fillRect(x, y, ev.width, ev.height);
        ctx.strokeStyle = 'rgba(255,255,255,0.4)';
        ctx.lineWidth = 2 / zoom;
        ctx.strokeRect(x, y, ev.width, ev.height);
        ctx.fillStyle = '#e4e4e7';
        ctx.font = `600 ${Math.max(18, Math.round(22 / Math.max(0.4, zoom)))}px monospace`;
        ctx.textBaseline = 'middle';
        ctx.fillText(`[${layer.kind.toUpperCase()}] ${layer.assetId || layer.id}`, x + 16, 0);
      }
      ctx.restore();

      // Selection box + resize handle
      if (selectedIds.has(layer.id)) {
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2 / zoom;
        ctx.strokeRect(ev.x, ev.y, ev.width, ev.height);
        const hs = 10 / zoom;
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(ev.x + ev.width - hs / 2, ev.y + ev.height - hs / 2, hs, hs);
        ctx.restore();
      }
    }
    syncMeta();
  };

  // ---- Playback Loop ----
  const stopPlayback = () => {
    playing = false;
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
  };
  const togglePlayback = () => {
    if (playing) { stopPlayback(); renderToolbar(); return; }
    playing = true;
    playStartTime = performance.now();
    playStartFrame = playFrame;
    const tick = now => {
      if (!playing) return;
      const s = activeScene();
      const elapsed = (now - playStartTime) / 1000;
      playFrame = (playStartFrame + Math.floor(elapsed * fpsVal())) % Math.max(1, s.durationFrames);
      drawCanvas();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    renderToolbar();
  };

  // ---- Canvas Pointer Manipulation (select, drag-move, corner resize, pan) ----
  let dragState = null;
  const toCanvasCoords = e => {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / zoom, y: (e.clientY - r.top) / zoom };
  };
  const snapVal = v => (snapGrid ? Math.round(v / SNAP) * SNAP : Math.round(v));

  canvas.addEventListener('pointerdown', e => {
    shell.focus({ preventScroll: true });
    if (e.button === 1 || e.altKey) {
      dragState = { mode: 'pan', sx: e.clientX, sy: e.clientY, ox: panX, oy: panY };
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    const pt = toCanvasCoords(e);
    const s = activeScene();
    const layers = [...(s.layers || [])].reverse();

    // Check resize handle on selected layer first
    for (const l of layers) {
      if (!selectedIds.has(l.id) || l.locked) continue;
      const box = layerBoxes.get(l.id);
      if (!box) continue;
      const tol = 14 / zoom;
      if (Math.abs(pt.x - (box.x + box.width)) <= tol && Math.abs(pt.y - (box.y + box.height)) <= tol) {
        dragState = { mode: 'resize', id: l.id, sx: pt.x, sy: pt.y, ow: box.width, oh: box.height, moved: false };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }

    // Hit-test layers top-down
    const hit = layers.find(l => {
      const box = layerBoxes.get(l.id);
      return box && pt.x >= box.x && pt.x <= box.x + box.width && pt.y >= box.y && pt.y <= box.y + box.height;
    });
    if (!hit) {
      selectedIds.clear();
      renderAll();
      return;
    }
    if (e.shiftKey) {
      if (selectedIds.has(hit.id)) selectedIds.delete(hit.id);
      else selectedIds.add(hit.id);
    } else if (!selectedIds.has(hit.id)) {
      selectedIds = new Set([hit.id]);
    }
    if (!hit.locked) {
      const origins = {};
      for (const id of selectedIds) {
        const ly = (s.layers || []).find(item => item.id === id);
        if (ly && !ly.locked) {
          origins[id] = { x: Number(ly.transform?.x ?? ly.layout?.x ?? 0), y: Number(ly.transform?.y ?? ly.layout?.y ?? 0) };
        }
      }
      dragState = { mode: 'move', sx: pt.x, sy: pt.y, origins, moved: false };
      canvas.setPointerCapture(e.pointerId);
    }
    renderAll();
  });

  canvas.addEventListener('pointermove', e => {
    if (!dragState) return;
    if (dragState.mode === 'pan') {
      panX = dragState.ox + (e.clientX - dragState.sx);
      panY = dragState.oy + (e.clientY - dragState.sy);
      drawCanvas();
      return;
    }
    const pt = toCanvasCoords(e);
    const dx = pt.x - dragState.sx, dy = pt.y - dragState.sy;
    const s = activeScene();
    if (dragState.mode === 'move') {
      for (const [id, origin] of Object.entries(dragState.origins)) {
        const ly = (s.layers || []).find(item => item.id === id);
        if (!ly) continue;
        ly.transform = { ...(ly.transform || {}), x: snapVal(origin.x + dx), y: snapVal(origin.y + dy) };
      }
      dragState.moved = true;
      drawCanvas();
    } else if (dragState.mode === 'resize') {
      const ly = (s.layers || []).find(item => item.id === dragState.id);
      if (ly) {
        ly.transform = {
          ...(ly.transform || {}),
          width: Math.max(24, snapVal(dragState.ow + dx)),
          height: Math.max(24, snapVal(dragState.oh + dy))
        };
        dragState.moved = true;
        drawCanvas();
      }
    }
  });

  canvas.addEventListener('pointerup', () => {
    if (dragState?.moved) commit(dragState.mode === 'resize' ? 'Resize layer' : 'Move layer');
    dragState = null;
  });

  viewport.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoom = Math.max(0.2, Math.min(2, zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
    drawCanvas();
    renderToolbar();
  }, { passive: false });

  // ---- Toolbar ----
  const renderToolbar = () => {
    const sceneSel = h('select', {
      'aria-label': 'Active scene',
      onchange: e => { activeSceneIdx = Number(e.target.value); playFrame = 0; selectedIds.clear(); renderAll(); }
    }, (doc.scenes || []).map((s, idx) => {
      const opt = h('option', { value: String(idx), text: `${idx + 1}. ${s.name} (${s.durationFrames}f)` });
      if (idx === activeSceneIdx) opt.selected = true;
      return opt;
    }));
    const zoomSel = h('select', {
      'aria-label': 'Zoom level',
      onchange: e => { zoom = Number(e.target.value); drawCanvas(); }
    }, [0.25, 0.35, 0.5, 0.75, 1, 1.5].map(z => {
      const opt = h('option', { value: String(z), text: `${Math.round(z * 100)}%` });
      if (Math.abs(zoom - z) < 0.04) opt.selected = true;
      return opt;
    }));
    toolbar.replaceChildren(
      h('div', { class: 'me-tb-group' }, [
        sceneSel,
        h('button', { type: 'button', class: 'btn small', text: '+ Scene', onclick: () => {
          const n = doc.scenes.length + 1;
          doc.scenes.push({ id: `scene-${Date.now().toString(36)}`, name: `Scene ${n}`, intent: 'New scene', durationFrames: 90, layers: [] });
          doc.project.totalDurationFrames = doc.scenes.reduce((sum, s) => sum + (s.durationFrames || 0), 0);
          activeSceneIdx = doc.scenes.length - 1;
          selectedIds.clear();
          commit('Add scene');
        } }),
        h('button', { type: 'button', class: 'btn small', text: playing ? 'Pause' : 'Play', onclick: togglePlayback }),
        frameReadout
      ]),
      h('div', { class: 'me-tb-group' }, [
        zoomSel,
        h('button', { type: 'button', class: 'btn small', 'aria-pressed': String(snapGrid), text: 'Snap', onclick: () => { snapGrid = !snapGrid; drawCanvas(); renderToolbar(); } }),
        h('button', { type: 'button', class: 'btn small', 'aria-pressed': String(showSafeArea), text: 'Guides', onclick: () => { showSafeArea = !showSafeArea; drawCanvas(); renderToolbar(); } }),
        h('button', { type: 'button', class: 'btn small', disabled: histIdx <= 0, text: 'Undo', onclick: undo }),
        h('button', { type: 'button', class: 'btn small', disabled: histIdx >= history.length - 1, text: 'Redo', onclick: redo }),
        metaBadge,
        h('button', { type: 'button', class: 'btn small', text: 'Validate', onclick: async () => {
          try {
            const res = await api('POST', '/api/validate', { project: doc });
            toast(res.valid ? `Valid IR (${res.summary?.warnings || 0} warnings).` : `${res.summary?.errors || 1} validation errors.`, res.valid ? 'ok' : 'err');
          } catch (err) { toast(err.message, 'err'); }
        } }),
        h('button', { type: 'button', class: 'btn small btn-primary', text: 'Save IR', onclick: saveProject })
      ])
    );
  };

  // ---- Layers Panel ----
  const addLayer = kind => {
    const s = activeScene();
    s.layers = Array.isArray(s.layers) ? s.layers : [];
    const id = makeLayerId(s, kind);
    const base = {
      id, kind, startFrame: 0, durationFrames: s.durationFrames,
      visible: true, locked: false,
      transform: { x: 160, y: 160, width: kind === 'text' ? 760 : 320, height: kind === 'text' ? 140 : 200, rotation: 0, scale: 1 },
      style: kind === 'text' ? { color: '#ffffff', opacity: 1 } : { backgroundColor: '#38bdf8', borderRadius: 16, opacity: 1 }
    };
    if (kind === 'text') { base.content = { text: 'New headline' }; base.typography = { family: 'Segoe UI', sizePx: 64, weight: 700, lineHeight: 1.1, alignment: 'left' }; }
    s.layers.push(base);
    selectedIds = new Set([id]);
    commit(`Add ${kind} layer`);
  };

  const renderLayersPanel = () => {
    const s = activeScene();
    const layers = [...(s.layers || [])].reverse();
    leftPanel.replaceChildren(
      h('div', { class: 'me-panel-head' }, [h('span', { text: `Layers (${layers.length})` })]),
      h('div', { class: 'me-add-bar' }, [
        ...['text', 'shape', 'svg', 'image', 'lottie'].map(k =>
          h('button', { type: 'button', class: 'btn small', text: `+ ${k}`, onclick: () => addLayer(k) })
        )
      ]),
      h('div', { class: 'me-panel-scroll' }, layers.length ? layers.map(layer =>
        h('div', {
          class: 'me-layer-row' + (selectedIds.has(layer.id) ? ' selected' : ''),
          onclick: e => {
            if (e.shiftKey) { if (selectedIds.has(layer.id)) selectedIds.delete(layer.id); else selectedIds.add(layer.id); }
            else selectedIds = new Set([layer.id]);
            renderAll();
          }
        }, [
          h('span', { class: 'me-layer-kind', text: layer.kind }),
          h('span', { class: 'me-layer-name', text: layer.kind === 'text' ? (layer.content?.text || layer.id) : layer.id }),
          h('button', {
            type: 'button', class: 'me-mini-btn', title: 'Toggle visibility', 'aria-pressed': String(layer.visible !== false),
            text: layer.visible !== false ? '◉' : '○',
            onclick: e => { e.stopPropagation(); layer.visible = layer.visible === false; commit('Toggle visibility'); }
          }),
          h('button', {
            type: 'button', class: 'me-mini-btn', title: 'Toggle lock', 'aria-pressed': String(Boolean(layer.locked)),
            text: layer.locked ? 'L' : 'U',
            onclick: e => { e.stopPropagation(); layer.locked = !layer.locked; commit('Toggle lock'); }
          })
        ])
      ) : [h('p', { class: 'dim', style: 'font-size:12px;', text: 'No layers yet. Click + text or + shape.' })])
    );
  };

  // ---- Properties Inspector ----
  const numField = (label, value, onChange, { step = 1, min = undefined, max = undefined } = {}) => {
    const inp = h('input', { type: 'number', value: String(value ?? 0), step: String(step), min, max });
    inp.addEventListener('change', () => onChange(Number(inp.value)));
    return h('div', { class: 'me-prop-field' }, [h('label', { text: label }), inp]);
  };
  const textField = (label, value, onChange, full = false) => {
    const inp = h('input', { type: 'text', value: String(value ?? '') });
    inp.addEventListener('change', () => onChange(inp.value));
    return h('div', { class: 'me-prop-field' + (full ? ' full' : '') }, [h('label', { text: label }), inp]);
  };

  const renderInspector = () => {
    const s = activeScene();
    const selList = (s.layers || []).filter(l => selectedIds.has(l.id));
    if (selList.length !== 1) {
      const markers = Array.isArray(s.markers) ? s.markers : [];
      rightPanel.replaceChildren(
        h('div', { class: 'me-panel-head' }, [h('span', { text: selList.length > 1 ? `${selList.length} Layers Selected` : 'Scene Properties' })]),
        h('div', { class: 'me-panel-scroll' }, [
          h('div', { class: 'me-prop-grid' }, [
            textField('Scene name', s.name, v => { s.name = v; commit('Rename scene'); }, true),
            numField('Duration (f)', s.durationFrames, v => {
              s.durationFrames = Math.max(1, Math.round(v));
              doc.project.totalDurationFrames = doc.scenes.reduce((sum, sc) => sum + (sc.durationFrames || 0), 0);
              commit('Scene duration');
            }, { min: 1 }),
            (() => {
              const sel = h('select', {}, ['static', 'push-in', 'pull-out', 'pan-left', 'pan-right', 'zoom', 'orbit'].map(m => {
                const o = h('option', { value: m, text: m });
                if ((s.camera?.movement || 'static') === m) o.selected = true;
                return o;
              }));
              sel.addEventListener('change', () => { s.camera = { ...(s.camera || {}), movement: sel.value }; commit('Camera movement'); });
              return h('div', { class: 'me-prop-field' }, [h('label', { text: 'Camera' }), sel]);
            })()
          ]),
          h('div', { class: 'me-prop-section' }, [
            h('h3', { text: `Markers (${markers.length})` }),
            h('button', { type: 'button', class: 'btn small', text: `+ Marker at f${playFrame}`, onclick: () => {
              s.markers = [...markers, { id: `m-${Date.now().toString(36)}`, frame: playFrame, label: `Mark f${playFrame}`, color: '#fbbf24' }];
              commit('Add marker');
            } }),
            ...markers.map((m, idx) => h('div', { class: 'me-kf-row' }, [
              h('span', { text: `f${m.frame} ${m.label}` }),
              h('button', { type: 'button', class: 'me-mini-btn', text: '×', onclick: () => { s.markers.splice(idx, 1); commit('Remove marker'); } })
            ]))
          ])
        ])
      );
      return;
    }

    const layer = selList[0];
    layer.transform = layer.transform || {};
    layer.style = layer.style || {};
    const kfs = Array.isArray(layer.motion?.keyframes) ? layer.motion.keyframes : [];
    const curLocalFrame = Math.max(0, playFrame - (layer.startFrame || 0));

    const contentFields = [];
    if (layer.kind === 'text') {
      layer.typography = layer.typography || {};
      const ta = h('textarea', { rows: '3' });
      ta.value = String(layer.content?.text ?? layer.content ?? '');
      ta.addEventListener('change', () => { layer.content = { ...(typeof layer.content === 'object' ? layer.content : {}), text: ta.value }; commit('Edit text'); });
      contentFields.push(
        h('div', { class: 'me-prop-field full' }, [h('label', { text: 'Text' }), ta]),
        textField('Font family', layer.typography.family || 'Segoe UI', v => { layer.typography.family = v; commit('Font family'); }),
        numField('Font size (px)', layer.typography.sizePx || 48, v => { layer.typography.sizePx = Math.max(10, v); commit('Font size'); }),
        textField('Text color', layer.style.color || '#ffffff', v => { layer.style.color = v; commit('Text color'); })
      );
    } else if (layer.kind === 'shape') {
      contentFields.push(
        textField('Fill color', layer.style.backgroundColor || '#38bdf8', v => { layer.style.backgroundColor = v; commit('Shape fill'); }),
        numField('Radius (px)', layer.style.borderRadius || 0, v => { layer.style.borderRadius = Math.max(0, v); commit('Border radius'); })
      );
    } else {
      contentFields.push(textField('Asset ID', layer.assetId || '', v => { layer.assetId = v || undefined; commit('Asset ID'); }, true));
    }

    const easeSel = h('select', {}, Object.keys(EASINGS).map(name => {
      const o = h('option', { value: name, text: name });
      if ((layer.motion?.easing || 'power3.out') === name) o.selected = true;
      return o;
    }));
    easeSel.addEventListener('change', () => { layer.motion = { ...(layer.motion || {}), easing: easeSel.value }; commit('Easing'); });

    rightPanel.replaceChildren(
      h('div', { class: 'me-panel-head' }, [
        h('span', { text: layer.id }),
        h('div', { style: 'display:flex;gap:4px;' }, [
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Duplicate layer', text: 'D', onclick: () => {
            const copy = structuredClone(layer); copy.id = makeLayerId(s, layer.kind);
            copy.transform.x = (copy.transform.x || 0) + 32; copy.transform.y = (copy.transform.y || 0) + 32;
            s.layers.push(copy); selectedIds = new Set([copy.id]); commit('Duplicate layer');
          } }),
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Delete layer', text: '×', onclick: () => {
            s.layers = s.layers.filter(l => l.id !== layer.id); selectedIds.clear(); commit('Delete layer');
          } })
        ])
      ]),
      h('div', { class: 'me-panel-scroll' }, [
        h('div', { class: 'me-prop-grid' }, [
          numField('X', layer.transform.x ?? 0, v => { layer.transform.x = Math.round(v); commit('Set X'); }),
          numField('Y', layer.transform.y ?? 0, v => { layer.transform.y = Math.round(v); commit('Set Y'); }),
          numField('Width', layer.transform.width ?? 320, v => { layer.transform.width = Math.max(10, Math.round(v)); commit('Set width'); }),
          numField('Height', layer.transform.height ?? 160, v => { layer.transform.height = Math.max(10, Math.round(v)); commit('Set height'); }),
          numField('Rotation°', layer.transform.rotation ?? 0, v => { layer.transform.rotation = v; commit('Set rotation'); }),
          numField('Scale', layer.transform.scale ?? 1, v => { layer.transform.scale = Math.max(0.05, v); commit('Set scale'); }, { step: 0.1 }),
          numField('Opacity', layer.style.opacity ?? 1, v => { layer.style.opacity = Math.max(0, Math.min(1, v)); commit('Set opacity'); }, { step: 0.05, min: 0, max: 1 }),
          numField('Start (f)', layer.startFrame ?? 0, v => { layer.startFrame = Math.max(0, Math.round(v)); commit('Set start'); }, { min: 0 }),
          numField('Duration (f)', layer.durationFrames ?? s.durationFrames, v => { layer.durationFrames = Math.max(1, Math.round(v)); commit('Set duration'); }, { min: 1 }),
          ...contentFields
        ]),
        h('div', { class: 'me-prop-section' }, [
          h('h3', { text: 'Motion & Keyframes' }),
          h('div', { class: 'me-prop-field' }, [h('label', { text: 'Easing curve' }), easeSel]),
          h('button', { type: 'button', class: 'btn small btn-primary', text: `+ Keyframe at f${curLocalFrame}`, onclick: () => {
            layer.motion = layer.motion || {};
            const list = Array.isArray(layer.motion.keyframes) ? [...layer.motion.keyframes] : [];
            const snap = {
              frame: Math.min(layer.durationFrames ?? s.durationFrames, curLocalFrame),
              x: Number(layer.transform.x ?? 0),
              y: Number(layer.transform.y ?? 0),
              scale: Number(layer.transform.scale ?? 1),
              rotation: Number(layer.transform.rotation ?? 0),
              opacity: Number(layer.style.opacity ?? 1),
              easing: layer.motion.easing || 'power3.out'
            };
            const existing = list.findIndex(k => k.frame === snap.frame);
            if (existing >= 0) list[existing] = snap; else list.push(snap);
            list.sort((a, b) => a.frame - b.frame);
            layer.motion.keyframes = list;
            commit('Add keyframe');
          } }),
          ...kfs.map((kf, idx) => h('div', { class: 'me-kf-row' }, [
            h('button', { type: 'button', class: 'me-mini-btn', style: 'width:auto;padding:0 5px;', text: `f${kf.frame}`, onclick: () => { playFrame = (layer.startFrame || 0) + kf.frame; drawCanvas(); } }),
            h('span', { class: 'dim', text: `${kf.x ?? '-'},${kf.y ?? '-'} α${kf.opacity ?? '-'}` }),
            h('button', { type: 'button', class: 'me-mini-btn', text: '×', onclick: () => { layer.motion.keyframes.splice(idx, 1); commit('Remove keyframe'); } })
          ]))
        ])
      ])
    );
  };

  // ---- Multi-track Timeline ----
  const renderTimeline = () => {
    const s = activeScene();
    const totalF = Math.max(1, s.durationFrames || 120);
    const widthPx = Math.max(600, totalF * pxPerFrame + 40);
    const ruler = h('div', { class: 'me-tl-ruler', style: `width:${widthPx}px;` });
    const tickEvery = pxPerFrame >= 8 ? 10 : pxPerFrame >= 4 ? 15 : 30;
    for (let f = 0; f <= totalF; f += tickEvery) {
      ruler.appendChild(h('div', { class: 'me-tl-tick', style: `left:${f * pxPerFrame}px;`, text: `${f}f` }));
    }
    for (const m of s.markers || []) {
      ruler.appendChild(h('div', { class: 'me-tl-marker', style: `left:${m.frame * pxPerFrame}px;`, title: `f${m.frame}: ${m.label}`, onclick: e => { e.stopPropagation(); playFrame = m.frame; drawCanvas(); } }));
    }
    const scrub = e => {
      const r = ruler.getBoundingClientRect();
      playFrame = Math.max(0, Math.min(totalF - 1, Math.round((e.clientX - r.left) / pxPerFrame)));
      drawCanvas();
    };
    ruler.addEventListener('pointerdown', e => {
      scrub(e);
      const onMove = ev => scrub(ev);
      const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    const grid = h('div', { class: 'me-tl-grid' }, [
      h('div', { class: 'me-tl-corner', text: `${totalF}f @ ${fpsVal().toFixed(2)}` }),
      ruler
    ]);

    for (const layer of [...(s.layers || [])].reverse()) {
      const hdr = h('div', {
        class: 'me-tl-hdr' + (selectedIds.has(layer.id) ? ' selected' : ''),
        onclick: () => { selectedIds = new Set([layer.id]); renderAll(); }
      }, [h('span', { class: 'me-layer-kind', text: layer.kind }), h('span', { class: 'me-layer-name', text: layer.id })]);

      const start = layer.startFrame || 0;
      const dur = layer.durationFrames ?? Math.max(1, totalF - start);
      const clip = h('div', {
        class: 'me-tl-clip' + (layer.locked ? ' locked' : ''),
        style: `left:${start * pxPerFrame}px;width:${Math.max(12, dur * pxPerFrame)}px;`,
        text: layer.kind === 'text' ? (layer.content?.text || layer.id) : layer.id
      });
      if (!layer.locked) {
        const startClipDrag = (mode, e) => {
          e.stopPropagation();
          const sx = e.clientX, oStart = start, oDur = dur;
          const onMove = ev => {
            const df = Math.round((ev.clientX - sx) / pxPerFrame);
            if (mode === 'move') layer.startFrame = Math.max(0, Math.min(totalF - 1, oStart + df));
            else if (mode === 'l') {
              const nextStart = Math.max(0, Math.min(oStart + oDur - 1, oStart + df));
              layer.startFrame = nextStart;
              layer.durationFrames = Math.max(1, oDur - (nextStart - oStart));
            } else {
              layer.durationFrames = Math.max(1, Math.min(totalF - oStart, oDur + df));
            }
            clip.style.left = `${(layer.startFrame || 0) * pxPerFrame}px`;
            clip.style.width = `${Math.max(12, (layer.durationFrames || 1) * pxPerFrame)}px`;
            drawCanvas();
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            commit('Trim/move clip');
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        };
        clip.addEventListener('pointerdown', e => startClipDrag('move', e));
        const trimL = h('div', { class: 'me-tl-trim me-tl-trim-l' });
        trimL.addEventListener('pointerdown', e => startClipDrag('l', e));
        const trimR = h('div', { class: 'me-tl-trim me-tl-trim-r' });
        trimR.addEventListener('pointerdown', e => startClipDrag('r', e));
        clip.append(trimL, trimR);
      }

      const lane = h('div', { class: 'me-tl-lane', style: `width:${widthPx}px;` }, [clip]);
      for (const kf of layer.motion?.keyframes || []) {
        lane.appendChild(h('div', {
          class: 'me-tl-kf',
          style: `left:${(start + kf.frame) * pxPerFrame}px;`,
          title: `Keyframe f${kf.frame}`,
          onclick: e => { e.stopPropagation(); playFrame = start + kf.frame; drawCanvas(); }
        }));
      }
      grid.append(hdr, lane);
    }

    const body = h('div', { class: 'me-tl-body' }, [grid, playheadEl]);
    const tlZoom = h('input', { type: 'range', min: '2', max: '20', value: String(pxPerFrame), 'aria-label': 'Timeline zoom' });
    tlZoom.addEventListener('input', () => { pxPerFrame = Number(tlZoom.value); renderTimeline(); syncMeta(); });
    timeline.replaceChildren(
      h('div', { class: 'me-tl-toolbar' }, [
        h('span', { class: 'dim', text: 'Timeline' }),
        h('div', { class: 'me-tb-group' }, [h('span', { class: 'dim', text: 'Zoom' }), tlZoom])
      ]),
      body
    );
  };

  // ---- Keyboard shortcuts ----
  shell.addEventListener('keydown', e => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.code === 'Space') { e.preventDefault(); togglePlayback(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); playFrame = Math.max(0, playFrame - (e.shiftKey ? 10 : 1)); drawCanvas(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); playFrame = Math.min(activeScene().durationFrames - 1, playFrame + (e.shiftKey ? 10 : 1)); drawCanvas(); }
    else if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (mod && ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y')) { e.preventDefault(); redo(); }
    else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.size) {
      const s = activeScene();
      s.layers = (s.layers || []).filter(l => !selectedIds.has(l.id) || l.locked);
      selectedIds.clear();
      commit('Delete selected');
    }
  });

  const renderAll = () => {
    renderToolbar();
    renderLayersPanel();
    renderInspector();
    renderTimeline();
    drawCanvas();
  };

  renderAll();
  return shell;
}
