// Phase 6: Direct-manipulation Motion Studio Visual Editor.
// Operates DIRECTLY on the Canonical Video IR (zero private document format).
// Shares deterministic math and IR mutations with Node unit tests via editor-model.js.
// Saves via PUT /api/projects/:id with expectedRevision compare-and-swap.

import {
  CLONER_MODES,
  EFFECT_PRESETS,
  FINISHING_PRESET_IDS,
  NAMED_EASINGS,
  TEXT_SPLIT_MODES,
  TRANSITION_TYPES,
  alignLayers,
  buildCanvasFilterFromEffects,
  deleteScene,
  distributeLayers,
  duplicateLayers,
  duplicateScene,
  evalLayer,
  formatCubicBezier,
  groupSelectedLayers,
  makeUniqueLayerId,
  moveKeyframe,
  parseCubicBezier,
  recalcProjectDuration,
  reorderLayer,
  ungroupLayer
} from './editor-model.js';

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

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  return node;
}

export function buildVisualEditor({ project: initialProject, projectId, api, toast, onProjectSaved }) {
  if (!initialProject) {
    return h('div', { class: 'me-shell', style: 'align-items:center;justify-content:center;padding:32px;' }, [
      h('p', { class: 'dim', text: 'Select or create a project first to open the Visual Editor.' })
    ]);
  }

  const draftKey = projectId ? `ms_editor_draft_${projectId}` : null;
  const selKey = projectId ? `ms_editor_sel_${projectId}` : null;

  let history = [structuredClone(initialProject)];
  let histIdx = 0;
  let savedIdx = 0;
  let doc = structuredClone(initialProject);
  let activeSceneIdx = 0;
  let selectedIds = new Set();
  let leftTab = 'layers'; // 'layers' | 'assets' | 'effects'
  let layerClipboard = [];
  let keyframeClipboard = [];
  let autosaveEnabled = false;
  let inspectorOpen = true;
  let autosaveTimer = null;
  let saving = false;
  let artifactsCache = null;
  let artifactsLoaded = false;
  let playFrame = 0;
  let playing = false;
  let rafId = null;
  let playStartTime = 0;
  let playStartFrame = 0;
  let zoom = 0.45;
  let panX = 0;
  let panY = 0;
  let snapGrid = true;
  let showSafeArea = true;
  let pxPerFrame = 6;
  let timelineHeight = 225;
  let lastError = null;
  const SNAP = 16;
  const imageCache = new Map();

  // Restore prior selection for this project if still valid
  if (selKey) {
    try {
      const savedSel = JSON.parse(sessionStorage.getItem(selKey) || 'null');
      if (savedSel && Number.isInteger(savedSel.sceneIdx) && savedSel.sceneIdx < (doc.scenes || []).length) {
        activeSceneIdx = savedSel.sceneIdx;
      }
      if (Array.isArray(savedSel?.ids)) {
        const sc = doc.scenes?.[activeSceneIdx];
        const validIds = new Set((sc?.layers || []).map(l => l.id));
        selectedIds = new Set(savedSel.ids.filter(id => validIds.has(id)));
      }
    } catch { /* ignore storage errors */ }
  }

  let pendingDraft = null;
  if (draftKey) {
    try {
      const raw = JSON.parse(localStorage.getItem(draftKey) || 'null');
      if (raw?.project && JSON.stringify(raw.project) !== JSON.stringify(initialProject)) {
        pendingDraft = raw;
      }
    } catch { /* ignore corrupt draft */ }
  }

  const persistSelection = () => {
    if (!selKey) return;
    try { sessionStorage.setItem(selKey, JSON.stringify({ sceneIdx: activeSceneIdx, ids: [...selectedIds] })); } catch {}
  };

  const activeScene = () => {
    if (!Array.isArray(doc.scenes) || !doc.scenes.length) {
      doc.scenes = [{ id: 'scene-1', name: 'Scene 1', intent: 'Opening', durationFrames: 120, layers: [] }];
    }
    if (activeSceneIdx < 0 || activeSceneIdx >= doc.scenes.length) activeSceneIdx = 0;
    return doc.scenes[activeSceneIdx];
  };
  const fpsVal = () => {
    const fr = doc.project?.frameRate;
    return fr?.numerator && fr?.denominator ? fr.numerator / fr.denominator : 30;
  };
  const canvasW = () => Number(doc.project?.canvas?.width) || 1920;
  const canvasH = () => Number(doc.project?.canvas?.height) || 1080;
  const isDirty = () => histIdx !== savedIdx;

  const scheduleAutosave = () => {
    if (draftKey) {
      try {
        if (isDirty()) localStorage.setItem(draftKey, JSON.stringify({ project: doc, savedAt: new Date().toISOString() }));
        else localStorage.removeItem(draftKey);
      } catch {}
    }
    if (!autosaveEnabled || !projectId) return;
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => { if (isDirty() && !saving) saveProject({ silent: true }); }, 1500);
  };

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
    lastError = null;
    persistSelection();
    scheduleAutosave();
    if (rerender) renderAll();
    else { drawCanvas(); syncMeta(); }
  };

  const undo = () => {
    if (histIdx <= 0) return;
    histIdx -= 1;
    doc = structuredClone(history[histIdx]);
    selectedIds = new Set([...selectedIds].filter(id => (activeScene().layers || []).some(l => l.id === id)));
    persistSelection();
    scheduleAutosave();
    renderAll();
  };
  const redo = () => {
    if (histIdx >= history.length - 1) return;
    histIdx += 1;
    doc = structuredClone(history[histIdx]);
    persistSelection();
    scheduleAutosave();
    renderAll();
  };

  const saveProject = async ({ silent = false } = {}) => {
    if (!projectId) { if (!silent) toast('No active project folder selected.', 'err'); return; }
    if (saving) return;
    saving = true;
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
      pendingDraft = null;
      if (draftKey) { try { localStorage.removeItem(draftKey); } catch {} }
      if (typeof onProjectSaved === 'function') onProjectSaved(structuredClone(doc));
      if (!silent) toast(`Saved revision ${doc.project?.revision ?? '?'}.`, 'ok');
      syncMeta();
      renderBanner();
    } catch (err) {
      lastError = 'Save failed: ' + (err?.message || String(err));
      renderBanner();
      if (!silent) toast(lastError, 'err');
    } finally {
      saving = false;
    }
  };

  const openPreExportCheck = async () => {
    try {
      const [valRes, routeRes, qaRes] = await Promise.all([
        api('POST', '/api/validate', { project: doc }),
        api('POST', '/api/route', { project: doc }).catch(err => ({ error: err.message })),
        api('POST', '/api/qa', { project: doc }).catch(err => ({ error: err.message }))
      ]);
      const dlg = h('dialog', { class: 'me-check-dialog' });
      const summary = {
        valid: valRes.valid,
        validationSummary: valRes.summary,
        routingSummary: routeRes?.summary || routeRes?.error || null,
        qaPassed: qaRes?.qa?.passed ?? null,
        qaDefectCount: qaRes?.qa?.defects?.length ?? null
      };
      dlg.append(
        h('div', { class: 'dlg-head' }, [
          h('h1', { class: 'dlg-title', text: 'Pre-Export Verification' }),
          h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: () => { dlg.close(); dlg.remove(); } })
        ]),
        h('p', { class: 'dim', text: 'Live validate, route, and QA output for this Canonical Video IR. Use the CLI/MCP render command or Studio agent to export verified media.' }),
        h('pre', { class: 'me-check-pre', text: JSON.stringify(summary, null, 2) })
      );
      shell.appendChild(dlg);
      dlg.showModal();
    } catch (err) {
      toast('Pre-export check failed: ' + err.message, 'err');
    }
  };

  // DOM Containers
  const shell = h('div', { class: 'me-shell', tabindex: '0' });
  const bannerHost = h('div');
  const toolbar = h('div', { class: 'me-toolbar' });
  const main = h('div', { class: 'me-main' });
  const leftPanel = h('div', { class: 'me-panel me-panel-left' });
  const viewport = h('div', { class: 'me-viewport' });
  const canvas = h('canvas', { class: 'me-canvas' });
  const ctx = canvas.getContext('2d');
  viewport.appendChild(canvas);
  const rightPanel = h('div', { class: 'me-panel me-panel-right' });
  const tlResizer = h('div', { class: 'me-tl-resizer', title: 'Drag to resize timeline' });
  const timeline = h('div', { class: 'me-timeline', style: `flex:0 0 ${timelineHeight}px;` });
  main.append(leftPanel, viewport, rightPanel);
  shell.append(bannerHost, toolbar, main, tlResizer, timeline);

  // Timeline height resizer
  tlResizer.addEventListener('pointerdown', e => {
    const sy = e.clientY, startH = timelineHeight;
    const onMove = ev => {
      timelineHeight = Math.max(140, Math.min(440, startH + (sy - ev.clientY)));
      timeline.style.flex = `0 0 ${timelineHeight}px`;
    };
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  const metaBadge = h('span', { class: 'dim mono', style: 'font-size:11.5px;' });
  const frameReadout = h('span', { class: 'mono', style: 'font-size:11.5px;min-width:104px;text-align:center;' });
  const playheadEl = h('div', { class: 'me-tl-playhead' });

  const renderBanner = () => {
    if (lastError) {
      bannerHost.replaceChildren(h('div', { class: 'me-banner err' }, [
        h('span', { text: lastError }),
        h('button', { type: 'button', class: 'btn small', text: 'Dismiss', onclick: () => { lastError = null; renderBanner(); } })
      ]));
    } else if (pendingDraft) {
      bannerHost.replaceChildren(h('div', { class: 'me-banner' }, [
        h('span', { text: `Unsaved local draft found from ${pendingDraft.savedAt || 'previous session'}.` }),
        h('div', { class: 'row-actions' }, [
          h('button', { type: 'button', class: 'btn small btn-primary', text: 'Restore draft', onclick: () => {
            doc = structuredClone(pendingDraft.project);
            pendingDraft = null;
            commit('Restore draft');
          } }),
          h('button', { type: 'button', class: 'btn small', text: 'Discard', onclick: () => {
            pendingDraft = null;
            if (draftKey) { try { localStorage.removeItem(draftKey); } catch {} }
            renderBanner();
          } })
        ])
      ]));
    } else {
      bannerHost.replaceChildren();
    }
  };

  const syncMeta = () => {
    const s = activeScene();
    metaBadge.textContent = `${projectId || 'local'} · r${doc.project?.revision ?? 1}${isDirty() ? ' • unsaved' : ''}`;
    frameReadout.textContent = `f${playFrame} / ${s.durationFrames} (${(playFrame / fpsVal()).toFixed(2)}s)`;
    playheadEl.style.left = `${190 + playFrame * pxPerFrame}px`;
  };

  // Resolve real media preview images with caching
  const resolveImageForLayer = layer => {
    if (!projectId || !layer?.assetId) return null;
    const asset = (doc.assets || []).find(a => a?.id === layer.assetId);
    if (!asset?.uri || /^https?:\/\//i.test(asset.uri)) return null;
    const url = `/api/projects/${encodeURIComponent(projectId)}/media/${asset.uri.split('/').map(encodeURIComponent).join('/')}`;
    if (imageCache.has(url)) {
      const entry = imageCache.get(url);
      return entry.loaded ? entry.img : null;
    }
    const img = new Image();
    const entry = { img, loaded: false };
    img.onload = () => { entry.loaded = true; drawCanvas(); };
    img.onerror = () => { entry.loaded = false; };
    img.src = url;
    imageCache.set(url, entry);
    return null;
  };

  const drawLayerItem = (layer, localFrame, offsetX = 0, offsetY = 0) => {
    const ev = evalLayer(layer, localFrame);
    if (!ev.active) return null;
    const drawX = ev.x + offsetX;
    const drawY = ev.y + offsetY;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, ev.opacity));
    const filter = buildCanvasFilterFromEffects(layer.effects);
    if (filter !== 'none' && 'filter' in ctx) ctx.filter = filter;
    const cx = drawX + ev.width / 2, cy = drawY + ev.height / 2;
    ctx.translate(cx, cy);
    if (ev.rotation) ctx.rotate((ev.rotation * Math.PI) / 180);
    if (ev.scale !== 1) ctx.scale(ev.scale, ev.scale);
    const x = -ev.width / 2, y = -ev.height / 2;

    if (layer.kind === 'composite' && Array.isArray(layer.children)) {
      ctx.restore();
      for (const ch of layer.children) drawLayerItem(ch, ev.layerFrame, drawX, drawY);
      return { ...ev, x: drawX, y: drawY };
    }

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
    } else if (layer.kind === 'image') {
      const img = resolveImageForLayer(layer);
      if (img) ctx.drawImage(img, x, y, ev.width, ev.height);
      else {
        ctx.fillStyle = 'rgba(56,189,248,0.14)';
        ctx.fillRect(x, y, ev.width, ev.height);
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 2 / zoom;
        ctx.strokeRect(x, y, ev.width, ev.height);
        ctx.fillStyle = '#e4e4e7';
        ctx.font = `600 ${Math.max(18, Math.round(22 / Math.max(0.4, zoom)))}px monospace`;
        ctx.textBaseline = 'middle';
        ctx.fillText(`[IMAGE] ${layer.assetId || layer.id}`, x + 16, 0);
      }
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
    return { ...ev, x: drawX, y: drawY };
  };

  // ---- Isolated Canvas Rendering Loop (Error-Bounded) ----
  const layerBoxes = new Map();

  const drawCanvas = () => {
    try {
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
        const box = drawLayerItem(layer, playFrame);
        if (box) layerBoxes.set(layer.id, box);
      }

      // Selection boxes + corner resize + top rotation handles
      for (const id of selectedIds) {
        const box = layerBoxes.get(id);
        if (!box) continue;
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2 / zoom;
        ctx.strokeRect(box.x, box.y, box.width, box.height);
        const hs = 10 / zoom;
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(box.x + box.width - hs / 2, box.y + box.height - hs / 2, hs, hs);
        // Rotation handle above top-center
        const rx = box.x + box.width / 2, ry = box.y - 26 / zoom;
        ctx.beginPath(); ctx.moveTo(rx, box.y); ctx.lineTo(rx, ry); ctx.stroke();
        ctx.beginPath(); ctx.arc(rx, ry, 6 / zoom, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      syncMeta();
    } catch (err) {
      lastError = 'Viewport render error: ' + (err?.message || String(err));
      renderBanner();
    }
  };

  // ---- Playback ----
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
      playFrame = (playStartFrame + Math.floor(((now - playStartTime) / 1000) * fpsVal())) % Math.max(1, s.durationFrames);
      drawCanvas();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    renderToolbar();
  };

  // ---- Canvas Pointer Manipulation (select, move, resize, rotate, pan) ----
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

    for (const l of layers) {
      if (!selectedIds.has(l.id) || l.locked) continue;
      const box = layerBoxes.get(l.id);
      if (!box) continue;
      const tol = 14 / zoom;
      const rx = box.x + box.width / 2, ry = box.y - 26 / zoom;
      if (Math.hypot(pt.x - rx, pt.y - ry) <= tol) {
        dragState = { mode: 'rotate', id: l.id, cx: box.x + box.width / 2, cy: box.y + box.height / 2, moved: false };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      if (Math.abs(pt.x - (box.x + box.width)) <= tol && Math.abs(pt.y - (box.y + box.height)) <= tol) {
        dragState = { mode: 'resize', id: l.id, sx: pt.x, sy: pt.y, ow: box.width, oh: box.height, moved: false };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }

    const hit = layers.find(l => {
      const box = layerBoxes.get(l.id);
      return box && pt.x >= box.x && pt.x <= box.x + box.width && pt.y >= box.y && pt.y <= box.y + box.height;
    });
    if (!hit) { selectedIds.clear(); persistSelection(); renderAll(); return; }
    if (e.shiftKey) {
      if (selectedIds.has(hit.id)) selectedIds.delete(hit.id); else selectedIds.add(hit.id);
    } else if (!selectedIds.has(hit.id)) {
      selectedIds = new Set([hit.id]);
    }
    persistSelection();
    if (!hit.locked) {
      const origins = {};
      for (const id of selectedIds) {
        const ly = (s.layers || []).find(item => item.id === id);
        if (ly && !ly.locked) origins[id] = { x: Number(ly.transform?.x ?? ly.layout?.x ?? 0), y: Number(ly.transform?.y ?? ly.layout?.y ?? 0) };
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
    const s = activeScene();
    if (dragState.mode === 'move') {
      const dx = pt.x - dragState.sx, dy = pt.y - dragState.sy;
      for (const [id, origin] of Object.entries(dragState.origins)) {
        const ly = (s.layers || []).find(item => item.id === id);
        if (ly) ly.transform = { ...(ly.transform || {}), x: snapVal(origin.x + dx), y: snapVal(origin.y + dy) };
      }
      dragState.moved = true;
      drawCanvas();
    } else if (dragState.mode === 'resize') {
      const ly = (s.layers || []).find(item => item.id === dragState.id);
      if (ly) {
        ly.transform = { ...(ly.transform || {}), width: Math.max(24, snapVal(dragState.ow + (pt.x - dragState.sx))), height: Math.max(24, snapVal(dragState.oh + (pt.y - dragState.sy))) };
        dragState.moved = true;
        drawCanvas();
      }
    } else if (dragState.mode === 'rotate') {
      const ly = (s.layers || []).find(item => item.id === dragState.id);
      if (ly) {
        const angleDeg = Math.round((Math.atan2(pt.y - dragState.cy, pt.x - dragState.cx) * 180) / Math.PI + 90);
        ly.transform = { ...(ly.transform || {}), rotation: angleDeg };
        dragState.moved = true;
        drawCanvas();
      }
    }
  });

  canvas.addEventListener('pointerup', () => {
    if (dragState?.moved) commit(dragState.mode === 'rotate' ? 'Rotate layer' : dragState.mode === 'resize' ? 'Resize layer' : 'Move layer');
    dragState = null;
  });

  viewport.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoom = Math.max(0.2, Math.min(2, zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
    drawCanvas();
    renderToolbar();
  }, { passive: false });

  // ---- Interactive Bezier Easing Curve Graph Editor ----
  const buildBezierCurveEditor = (layer) => {
    const curEase = layer.motion?.easing || 'power3.out';
    const bz = parseCubicBezier(curEase) || { x1: 0.25, y1: 0.1, x2: 0.25, y2: 1.0 };
    const W = 220, H = 100, PAD = 14;
    const toPx = (x, y) => ({ px: PAD + x * (W - PAD * 2), py: H - PAD - y * (H - PAD * 2) });
    const fromPx = (px, py) => ({
      x: Math.max(0, Math.min(1, (px - PAD) / (W - PAD * 2))),
      y: Math.max(-0.3, Math.min(1.3, (H - PAD - py) / (H - PAD * 2)))
    });

    const svg = svgEl('svg', { class: 'me-curve-svg', viewBox: `0 0 ${W} ${H}` });
    const bg = svgEl('rect', { x: PAD, y: PAD, width: W - PAD * 2, height: H - PAD * 2, fill: 'none', stroke: 'rgba(255,255,255,0.12)' });
    const diag = svgEl('line', { x1: PAD, y1: H - PAD, x2: W - PAD, y2: PAD, stroke: 'rgba(255,255,255,0.12)', 'stroke-dasharray': '3 3' });
    const line1 = svgEl('line', { stroke: '#38bdf8', 'stroke-width': 1 });
    const line2 = svgEl('line', { stroke: '#34d399', 'stroke-width': 1 });
    const curve = svgEl('path', { fill: 'none', stroke: '#f4f4f5', 'stroke-width': 2 });
    const h1 = svgEl('circle', { r: 6, fill: '#38bdf8', cursor: 'grab' });
    const h2 = svgEl('circle', { r: 6, fill: '#34d399', cursor: 'grab' });
    svg.append(bg, diag, line1, line2, curve, h1, h2);
    const label = h('span', { class: 'dim mono', style: 'font-size:10.5px;' });

    const redraw = () => {
      const p0 = toPx(0, 0), p1 = toPx(bz.x1, bz.y1), p2 = toPx(bz.x2, bz.y2), p3 = toPx(1, 1);
      line1.setAttribute('x1', p0.px); line1.setAttribute('y1', p0.py); line1.setAttribute('x2', p1.px); line1.setAttribute('y2', p1.py);
      line2.setAttribute('x1', p3.px); line2.setAttribute('y1', p3.py); line2.setAttribute('x2', p2.px); line2.setAttribute('y2', p2.py);
      curve.setAttribute('d', `M ${p0.px} ${p0.py} C ${p1.px} ${p1.py}, ${p2.px} ${p2.py}, ${p3.px} ${p3.py}`);
      h1.setAttribute('cx', p1.px); h1.setAttribute('cy', p1.py);
      h2.setAttribute('cx', p2.px); h2.setAttribute('cy', p2.py);
      label.textContent = formatCubicBezier(bz);
    };

    const dragHandle = (which, e) => {
      e.preventDefault();
      const move = ev => {
        const r = svg.getBoundingClientRect();
        const pt = fromPx(((ev.clientX - r.left) / r.width) * W, ((ev.clientY - r.top) / r.height) * H);
        if (which === 1) { bz.x1 = pt.x; bz.y1 = pt.y; } else { bz.x2 = pt.x; bz.y2 = pt.y; }
        redraw();
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        layer.motion = { ...(layer.motion || {}), easing: formatCubicBezier(bz) };
        commit('Edit bezier easing');
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    h1.addEventListener('pointerdown', e => dragHandle(1, e));
    h2.addEventListener('pointerdown', e => dragHandle(2, e));
    redraw();
    return h('div', { class: 'me-curve-box' }, [svg, label]);
  };

  // ---- Toolbar ----
  const renderToolbar = () => {
    const sceneSel = h('select', {
      'aria-label': 'Active scene',
      onchange: e => { activeSceneIdx = Number(e.target.value); playFrame = 0; selectedIds.clear(); persistSelection(); renderAll(); }
    }, (doc.scenes || []).map((s, idx) => {
      const opt = h('option', { value: String(idx), text: `${idx + 1}. ${s.name} (${s.durationFrames}f)` });
      if (idx === activeSceneIdx) opt.selected = true;
      return opt;
    }));
    const zoomSel = h('select', {
      'aria-label': 'Zoom level',
      onchange: e => { zoom = Number(e.target.value); drawCanvas(); }
    }, [0.2, 0.25, 0.35, 0.45, 0.6, 0.75, 1, 1.5].map(z => {
      const opt = h('option', { value: String(z), text: `${Math.round(z * 100)}%` });
      if (Math.abs(zoom - z) < 0.04) opt.selected = true;
      return opt;
    }));
    const fitCanvas = () => {
      const vw = Math.max(200, viewport.clientWidth - 28);
      const vh = Math.max(140, viewport.clientHeight - 48);
      zoom = Math.max(0.15, Math.min(1.5, Number(Math.min(vw / canvasW(), vh / canvasH()).toFixed(2))));
      panX = 0; panY = 0;
      drawCanvas();
      renderToolbar();
    };
    const autoChk = h('input', { type: 'checkbox', ...(autosaveEnabled ? { checked: true } : {}) });
    autoChk.addEventListener('change', () => { autosaveEnabled = autoChk.checked; if (autosaveEnabled) scheduleAutosave(); });

    toolbar.replaceChildren(
      h('div', { class: 'me-tb-group' }, [
        sceneSel,
        h('button', { type: 'button', class: 'btn small', text: '+ Scene', onclick: () => {
          doc.scenes.push({ id: `scene-${Date.now().toString(36)}`, name: `Scene ${doc.scenes.length + 1}`, intent: 'New scene', durationFrames: 90, layers: [] });
          recalcProjectDuration(doc); activeSceneIdx = doc.scenes.length - 1; selectedIds.clear(); commit('Add scene');
        } }),
        h('button', { type: 'button', class: 'btn small', title: 'Duplicate scene', text: 'Dup', onclick: () => {
          const nextIdx = duplicateScene(doc, activeSceneIdx);
          if (nextIdx >= 0) { activeSceneIdx = nextIdx; selectedIds.clear(); commit('Duplicate scene'); }
        } }),
        h('button', { type: 'button', class: 'btn small', title: 'Delete scene', disabled: (doc.scenes || []).length <= 1, text: 'Del', onclick: () => {
          const nextIdx = deleteScene(doc, activeSceneIdx);
          if (nextIdx >= 0) { activeSceneIdx = nextIdx; selectedIds.clear(); commit('Delete scene'); }
        } }),
        h('button', { type: 'button', class: 'btn small', text: playing ? 'Pause' : 'Play', onclick: togglePlayback }),
        frameReadout
      ]),
      h('div', { class: 'me-tb-group' }, [
        zoomSel,
        h('button', { type: 'button', class: 'btn small', text: 'Fit', onclick: fitCanvas }),
        h('button', { type: 'button', class: 'btn small', 'aria-pressed': String(snapGrid), text: 'Snap', onclick: () => { snapGrid = !snapGrid; drawCanvas(); renderToolbar(); } }),
        h('button', { type: 'button', class: 'btn small', 'aria-pressed': String(showSafeArea), text: 'Guides', onclick: () => { showSafeArea = !showSafeArea; drawCanvas(); renderToolbar(); } }),
        h('button', { type: 'button', class: 'btn small', 'aria-pressed': String(inspectorOpen), title: 'Toggle properties inspector', text: 'Inspector', onclick: () => { inspectorOpen = !inspectorOpen; main.classList.toggle('inspector-collapsed', !inspectorOpen); drawCanvas(); renderToolbar(); } }),
        h('button', { type: 'button', class: 'btn small', disabled: histIdx <= 0, text: 'Undo', onclick: undo }),
        h('button', { type: 'button', class: 'btn small', disabled: histIdx >= history.length - 1, text: 'Redo', onclick: redo }),
        h('label', { class: 'me-toggle-label' }, [autoChk, 'Autosave']),
        metaBadge,
        h('button', { type: 'button', class: 'btn small', text: 'Export Check', onclick: openPreExportCheck }),
        h('button', { type: 'button', class: 'btn small btn-primary', text: 'Save IR', onclick: () => saveProject({ silent: false }) })
      ])
    );
  };

  // ---- Left Panel (Layers | Assets | Effects) ----
  const addLayer = (kind, extra = {}) => {
    const s = activeScene();
    s.layers = Array.isArray(s.layers) ? s.layers : [];
    const id = makeUniqueLayerId(s, kind);
    const base = {
      id, kind, startFrame: 0, durationFrames: s.durationFrames, visible: true, locked: false,
      transform: { x: 160, y: 160, width: kind === 'text' ? 760 : 320, height: kind === 'text' ? 140 : 200, rotation: 0, scale: 1 },
      style: kind === 'text' ? { color: '#ffffff', opacity: 1 } : { backgroundColor: '#38bdf8', borderRadius: 16, opacity: 1 },
      ...extra
    };
    if (kind === 'text' && !base.content) { base.content = { text: 'New headline' }; base.typography = { family: 'Segoe UI', sizePx: 64, weight: 700, lineHeight: 1.1, alignment: 'left' }; }
    s.layers.push(base);
    selectedIds = new Set([id]);
    commit(`Add ${kind} layer`);
  };

  const renderLeftPanel = () => {
    const tabBar = h('div', { class: 'me-left-tabs', role: 'tablist' }, [
      ['layers', 'Layers'], ['assets', 'Assets'], ['effects', 'Effects']
    ].map(([id, label]) => h('button', {
      type: 'button', class: 'me-left-tab', role: 'tab', 'aria-selected': String(leftTab === id), text: label,
      onclick: () => { leftTab = id; renderLeftPanel(); }
    })));

    const content = [];
    if (leftTab === 'layers') {
      const s = activeScene();
      const selArr = [...selectedIds];
      const layers = [...(s.layers || [])].reverse();
      content.push(
        h('div', { class: 'me-add-bar' }, ['text', 'shape', 'svg', 'image', 'lottie'].map(k =>
          h('button', { type: 'button', class: 'btn small', text: `+${k}`, onclick: () => addLayer(k) })
        )),
        h('div', { class: 'me-tool-row' }, [
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Bring forward', disabled: selArr.length !== 1, text: '↑', onclick: () => { if (reorderLayer(s, selArr[0], +1)) commit('Bring forward'); } }),
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Send backward', disabled: selArr.length !== 1, text: '↓', onclick: () => { if (reorderLayer(s, selArr[0], -1)) commit('Send backward'); } }),
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Group selected', disabled: selArr.length < 2, text: 'G', onclick: () => { const gid = groupSelectedLayers(s, selArr); if (gid) { selectedIds = new Set([gid]); commit('Group layers'); } } }),
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Ungroup selected', disabled: selArr.length !== 1, text: 'U', onclick: () => { const ids = ungroupLayer(s, selArr[0]); if (ids.length) { selectedIds = new Set(ids); commit('Ungroup layer'); } } }),
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Align left', disabled: !selArr.length, text: '◧', onclick: () => { alignLayers(s, selArr, 'left', canvasW(), canvasH()); commit('Align left'); } }),
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Align center', disabled: !selArr.length, text: '◫', onclick: () => { alignLayers(s, selArr, 'center', canvasW(), canvasH()); commit('Align center'); } }),
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Align middle', disabled: !selArr.length, text: '⊟', onclick: () => { alignLayers(s, selArr, 'middle', canvasW(), canvasH()); commit('Align middle'); } }),
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Distribute H (3+)', disabled: selArr.length < 3, text: '⋯', onclick: () => { if (distributeLayers(s, selArr, 'x')) commit('Distribute H'); } })
        ]),
        h('div', { class: 'me-panel-scroll' }, layers.length ? layers.map(layer =>
          h('div', {
            class: 'me-layer-row' + (selectedIds.has(layer.id) ? ' selected' : ''),
            onclick: e => {
              if (e.shiftKey) { if (selectedIds.has(layer.id)) selectedIds.delete(layer.id); else selectedIds.add(layer.id); }
              else selectedIds = new Set([layer.id]);
              persistSelection(); renderAll();
            }
          }, [
            h('span', { class: 'me-layer-kind', text: layer.kind }),
            h('span', { class: 'me-layer-name', text: layer.kind === 'text' ? (layer.content?.text || layer.id) : layer.id }),
            h('button', { type: 'button', class: 'me-mini-btn', title: 'Visibility', 'aria-pressed': String(layer.visible !== false), text: layer.visible !== false ? '◉' : '○', onclick: e => { e.stopPropagation(); layer.visible = layer.visible === false; commit('Toggle visibility'); } }),
            h('button', { type: 'button', class: 'me-mini-btn', title: 'Lock', 'aria-pressed': String(Boolean(layer.locked)), text: layer.locked ? 'L' : '·', onclick: e => { e.stopPropagation(); layer.locked = !layer.locked; commit('Toggle lock'); } })
          ])
        ) : [h('p', { class: 'dim', style: 'font-size:12px;', text: 'No layers yet.' })])
      );
    } else if (leftTab === 'assets') {
      const assets = Array.isArray(doc.assets) ? doc.assets : [];
      if (projectId && !artifactsLoaded) {
        artifactsLoaded = true;
        api('GET', `/api/projects/${encodeURIComponent(projectId)}/artifacts`).then(res => { artifactsCache = res; if (leftTab === 'assets') renderLeftPanel(); }).catch(() => {});
      }
      const artCount = (artifactsCache?.renders?.length || 0) + (artifactsCache?.deliverables?.length || 0);
      content.push(h('div', { class: 'me-panel-scroll' }, [
        h('p', { class: 'dim', style: 'font-size:11px;margin:0;', text: `${assets.length} IR assets · ${artCount} project artifacts` }),
        ...(assets.length ? assets.map(asset => h('div', { class: 'me-asset-card' }, [
          h('div', { style: 'display:flex;justify-content:space-between;gap:4px;align-items:center;' }, [
            h('strong', { text: asset.id }),
            h('span', { class: 'me-layer-kind', text: asset.kind || 'asset' })
          ]),
          h('span', { class: 'dim mono', style: 'font-size:10px;word-break:break-all;', text: asset.uri || '(no uri)' }),
          h('button', { type: 'button', class: 'btn small', text: '+ Insert into scene', onclick: () => {
            const k = ['image', 'video', 'audio', 'lottie', 'rive', 'svg'].includes(asset.kind) ? asset.kind : 'image';
            addLayer(k, { assetId: asset.id });
          } })
        ])) : [h('p', { class: 'dim', style: 'font-size:12px;', text: 'No assets attached to this IR yet.' })])
      ]));
    } else {
      const s = activeScene();
      const targetLayer = (s.layers || []).find(l => selectedIds.has(l.id));
      content.push(h('div', { class: 'me-panel-scroll' }, [
        h('p', { class: 'dim', style: 'font-size:11.5px;margin:0;', text: targetLayer ? `Apply to: ${targetLayer.id}` : 'Select a layer first to apply an effect.' }),
        ...EFFECT_PRESETS.map(fx => h('div', { class: 'me-asset-card' }, [
          h('div', { style: 'display:flex;justify-content:space-between;align-items:center;' }, [
            h('strong', { text: fx.name }),
            h('button', {
              type: 'button', class: 'btn small', disabled: !targetLayer, text: 'Apply',
              onclick: () => {
                targetLayer.effects = Array.isArray(targetLayer.effects) ? targetLayer.effects : [];
                targetLayer.effects.push({ id: fx.id, name: fx.name, enabled: true, params: structuredClone(fx.defaultParams) });
                commit(`Apply ${fx.name}`);
              }
            })
          ])
        ]))
      ]));
    }
    leftPanel.replaceChildren(tabBar, ...content);
  };

  // ---- Properties Inspector ----
  const numField = (label, value, onChange, { step = 1, min, max } = {}) => {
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
      const trSel = edge => {
        const cur = s.transition?.[edge]?.type || 'none';
        const sel = h('select', {}, TRANSITION_TYPES.map(t => {
          const o = h('option', { value: t, text: t }); if (cur === t) o.selected = true; return o;
        }));
        sel.addEventListener('change', () => {
          s.transition = s.transition || {};
          if (sel.value === 'none') delete s.transition[edge];
          else s.transition[edge] = { type: sel.value, durationFrames: Math.min(s.durationFrames, Number(s.transition?.[edge]?.durationFrames) || 15) };
          commit(`Transition ${edge}`);
        });
        return sel;
      };
      rightPanel.replaceChildren(
        h('div', { class: 'me-panel-head' }, [h('span', { text: selList.length > 1 ? `${selList.length} Layers Selected` : 'Scene Properties' })]),
        h('div', { class: 'me-panel-scroll' }, [
          h('div', { class: 'me-prop-grid' }, [
            textField('Scene name', s.name, v => { s.name = v; commit('Rename scene'); }, true),
            numField('Duration (f)', s.durationFrames, v => { s.durationFrames = Math.max(1, Math.round(v)); recalcProjectDuration(doc); commit('Scene duration'); }, { min: 1 }),
            (() => {
              const sel = h('select', {}, ['static', 'push-in', 'pull-out', 'pan-left', 'pan-right', 'zoom', 'orbit'].map(m => {
                const o = h('option', { value: m, text: m }); if ((s.camera?.movement || 'static') === m) o.selected = true; return o;
              }));
              sel.addEventListener('change', () => { s.camera = { ...(s.camera || {}), movement: sel.value }; commit('Camera movement'); });
              return h('div', { class: 'me-prop-field' }, [h('label', { text: 'Camera' }), sel]);
            })()
          ]),
          h('div', { class: 'me-prop-section' }, [
            h('h3', { text: '3D Depth of Field' }),
            h('div', { class: 'me-prop-grid' }, [
              h('label', { class: 'me-toggle-label full' }, [
                (() => {
                  const c = h('input', { type: 'checkbox', ...(s.camera?.depthOfField?.enabled ? { checked: true } : {}) });
                  c.addEventListener('change', () => {
                    s.camera = { ...(s.camera || {}), depthOfField: { focusDistance: 6, aperture: 0.025, maxBlur: 0.012, ...(s.camera?.depthOfField || {}), enabled: c.checked } };
                    commit('Toggle DoF');
                  });
                  return c;
                })(),
                'Enable DoF'
              ]),
              numField('Focus dist', s.camera?.depthOfField?.focusDistance ?? 6, v => {
                s.camera = { ...(s.camera || {}), depthOfField: { enabled: true, aperture: 0.025, maxBlur: 0.012, ...(s.camera?.depthOfField || {}), focusDistance: Math.max(0.1, v) } };
                commit('DoF focus');
              }, { step: 0.5, min: 0.1 }),
              numField('Aperture', s.camera?.depthOfField?.aperture ?? 0.025, v => {
                s.camera = { ...(s.camera || {}), depthOfField: { enabled: true, focusDistance: 6, maxBlur: 0.012, ...(s.camera?.depthOfField || {}), aperture: Math.max(0, Math.min(1, v)) } };
                commit('DoF aperture');
              }, { step: 0.005, min: 0, max: 1 })
            ])
          ]),
          h('div', { class: 'me-prop-section' }, [
            h('h3', { text: 'Transitions' }),
            h('div', { class: 'me-prop-grid' }, [
              h('div', { class: 'me-prop-field' }, [h('label', { text: 'In' }), trSel('in')]),
              numField('In (f)', s.transition?.in?.durationFrames ?? 15, v => { if (s.transition?.in) { s.transition.in.durationFrames = Math.max(1, Math.min(s.durationFrames, Math.round(v))); commit('Transition in dur'); } }, { min: 1 }),
              h('div', { class: 'me-prop-field' }, [h('label', { text: 'Out' }), trSel('out')]),
              numField('Out (f)', s.transition?.out?.durationFrames ?? 15, v => { if (s.transition?.out) { s.transition.out.durationFrames = Math.max(1, Math.min(s.durationFrames, Math.round(v))); commit('Transition out dur'); } }, { min: 1 })
            ])
          ]),
          h('div', { class: 'me-prop-section' }, [
            h('h3', { text: `Markers (${markers.length})` }),
            h('button', { type: 'button', class: 'btn small', text: `+ Marker at f${playFrame}`, onclick: () => {
              s.markers = [...markers, { id: `m-${Date.now().toString(36)}`, frame: playFrame, label: `Mark f${playFrame}`, color: '#fbbf24' }];
              commit('Add marker');
            } }),
            ...markers.map((m, idx) => h('div', { class: 'me-kf-row' }, [
              h('button', { type: 'button', class: 'me-mini-btn', style: 'width:auto;padding:0 5px;', text: `f${m.frame}`, onclick: () => { playFrame = m.frame; drawCanvas(); } }),
              h('span', { text: m.label }),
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
    const effects = Array.isArray(layer.effects) ? layer.effects : [];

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
        textField('Text color', layer.style.color || '#ffffff', v => { layer.style.color = v; commit('Text color'); }),
        (() => {
          const sel = h('select', {}, TEXT_SPLIT_MODES.map(m => {
            const o = h('option', { value: m, text: m }); if ((layer.typography.splitText?.mode || 'none') === m) o.selected = true; return o;
          }));
          sel.addEventListener('change', () => {
            if (sel.value === 'none') delete layer.typography.splitText;
            else layer.typography.splitText = { ...(layer.typography.splitText || {}), mode: sel.value, staggerFrames: Number(layer.typography.splitText?.staggerFrames ?? 2) };
            commit('Text split mode');
          });
          return h('div', { class: 'me-prop-field' }, [h('label', { text: 'Split text' }), sel]);
        })(),
        numField('Split stagger (f)', layer.typography.splitText?.staggerFrames ?? 2, v => {
          if (layer.typography.splitText) { layer.typography.splitText.staggerFrames = Math.max(0, Math.min(120, Math.round(v))); commit('Split stagger'); }
        }, { min: 0, max: 120 }),
        numField('Var wght', layer.typography.variationSettings?.wght ?? 700, v => {
          layer.typography.variationSettings = { ...(layer.typography.variationSettings || {}), wght: Math.max(100, Math.min(900, Math.round(v))) };
          commit('Variable font weight');
        }, { step: 50, min: 100, max: 900 })
      );
    } else if (layer.kind === '3d') {
      layer.content = layer.content && typeof layer.content === 'object' ? layer.content : {};
      layer.content.material = layer.content.material && typeof layer.content.material === 'object' ? layer.content.material : {};
      contentFields.push(
        numField('Metalness', layer.content.material.metalness ?? 0.15, v => { layer.content.material.metalness = Math.max(0, Math.min(1, v)); commit('Metalness'); }, { step: 0.05, min: 0, max: 1 }),
        numField('Roughness', layer.content.material.roughness ?? 0.55, v => { layer.content.material.roughness = Math.max(0, Math.min(1, v)); commit('Roughness'); }, { step: 0.05, min: 0, max: 1 }),
        (() => {
          const sel = h('select', {}, ['none', ...FINISHING_PRESET_IDS].map(m => {
            const o = h('option', { value: m, text: m }); if ((layer.content.shaderPreset || 'none') === m) o.selected = true; return o;
          }));
          sel.addEventListener('change', () => {
            if (sel.value === 'none') delete layer.content.shaderPreset;
            else layer.content.shaderPreset = sel.value;
            commit('Shader preset');
          });
          return h('div', { class: 'me-prop-field full' }, [h('label', { text: 'GLSL shader preset' }), sel]);
        })()
      );
    } else if (layer.kind === 'shape') {
      contentFields.push(
        textField('Fill color', layer.style.backgroundColor || '#38bdf8', v => { layer.style.backgroundColor = v; commit('Shape fill'); }),
        numField('Radius (px)', layer.style.borderRadius || 0, v => { layer.style.borderRadius = Math.max(0, v); commit('Border radius'); })
      );
    } else if (layer.kind === 'composite') {
      contentFields.push(h('div', { class: 'me-prop-field full' }, [
        h('span', { class: 'dim', text: `Group with ${(layer.children || []).length} children.` }),
        h('button', { type: 'button', class: 'btn small', text: 'Ungroup', onclick: () => { const ids = ungroupLayer(s, layer.id); selectedIds = new Set(ids); commit('Ungroup'); } })
      ]));
    } else {
      contentFields.push(textField('Asset ID', layer.assetId || '', v => { layer.assetId = v || undefined; commit('Asset ID'); }, true));
    }

    const easeOptions = [...Object.keys(NAMED_EASINGS), ...(parseCubicBezier(layer.motion?.easing) ? [layer.motion.easing] : [])];
    const easeSel = h('select', {}, easeOptions.map(name => {
      const o = h('option', { value: name, text: name });
      if ((layer.motion?.easing || 'power3.out') === name) o.selected = true;
      return o;
    }));
    easeSel.addEventListener('change', () => { layer.motion = { ...(layer.motion || {}), easing: easeSel.value }; commit('Easing'); });

    rightPanel.replaceChildren(
      h('div', { class: 'me-panel-head' }, [
        h('span', { text: layer.id }),
        h('div', { style: 'display:flex;gap:4px;' }, [
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Duplicate', text: 'D', onclick: () => { const ids = duplicateLayers(s, [layer.id]); if (ids.length) { selectedIds = new Set(ids); commit('Duplicate layer'); } } }),
          h('button', { type: 'button', class: 'me-mini-btn', title: 'Delete', text: '×', onclick: () => { s.layers = s.layers.filter(l => l.id !== layer.id); selectedIds.clear(); commit('Delete layer'); } })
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
          h('h3', { text: 'Procedural Cloner' }),
          h('div', { class: 'me-prop-grid' }, [
            (() => {
              const sel = h('select', {}, CLONER_MODES.map(m => {
                const o = h('option', { value: m, text: m }); if ((layer.cloner?.mode || 'none') === m) o.selected = true; return o;
              }));
              sel.addEventListener('change', () => {
                if (sel.value === 'none') delete layer.cloner;
                else layer.cloner = { count: 4, spacingX: 60, spacingY: 0, ...(layer.cloner || {}), mode: sel.value };
                commit('Cloner mode');
              });
              return h('div', { class: 'me-prop-field' }, [h('label', { text: 'Mode' }), sel]);
            })(),
            numField('Count', layer.cloner?.count ?? 4, v => {
              if (layer.cloner) { layer.cloner.count = Math.max(1, Math.min(200, Math.round(v))); commit('Cloner count'); }
            }, { min: 1, max: 200 })
          ])
        ]),
        h('div', { class: 'me-prop-section' }, [
          h('h3', { text: `Effects (${effects.length})` }),
          ...effects.map((fx, idx) => h('div', { class: 'me-fx-row' }, [
            h('label', { class: 'me-toggle-label' }, [
              (() => {
                const c = h('input', { type: 'checkbox', ...(fx.enabled !== false ? { checked: true } : {}) });
                c.addEventListener('change', () => { fx.enabled = c.checked; commit('Toggle effect'); });
                return c;
              })(),
              fx.name || fx.id
            ]),
            h('button', { type: 'button', class: 'me-mini-btn', text: '×', onclick: () => { layer.effects.splice(idx, 1); commit('Remove effect'); } })
          ]))
        ]),
        h('div', { class: 'me-prop-section' }, [
          h('h3', { text: 'Motion, Easing & Keyframes' }),
          h('div', { class: 'me-prop-field' }, [h('label', { text: 'Easing curve' }), easeSel]),
          buildBezierCurveEditor(layer),
          h('div', { class: 'row-actions' }, [
            h('button', { type: 'button', class: 'btn small btn-primary', text: `+ KF f${curLocalFrame}`, onclick: () => {
              layer.motion = layer.motion || {};
              const list = Array.isArray(layer.motion.keyframes) ? [...layer.motion.keyframes] : [];
              const snap = {
                frame: Math.min(layer.durationFrames ?? s.durationFrames, curLocalFrame),
                x: Number(layer.transform.x ?? 0), y: Number(layer.transform.y ?? 0),
                scale: Number(layer.transform.scale ?? 1), rotation: Number(layer.transform.rotation ?? 0),
                opacity: Number(layer.style.opacity ?? 1), easing: layer.motion.easing || 'power3.out'
              };
              const idx = list.findIndex(k => k.frame === snap.frame);
              if (idx >= 0) list[idx] = snap; else list.push(snap);
              list.sort((a, b) => a.frame - b.frame);
              layer.motion.keyframes = list;
              commit('Add keyframe');
            } }),
            h('button', { type: 'button', class: 'btn small', disabled: !kfs.length, text: 'Copy', onclick: () => { keyframeClipboard = structuredClone(kfs); toast(`Copied ${kfs.length} keyframes.`, 'ok'); } }),
            h('button', { type: 'button', class: 'btn small', disabled: !keyframeClipboard.length, text: 'Paste', onclick: () => {
              layer.motion = { ...(layer.motion || {}), keyframes: structuredClone(keyframeClipboard) };
              commit('Paste keyframes');
            } })
          ]),
          ...kfs.map((kf, idx) => h('div', { class: 'me-kf-row' }, [
            h('button', { type: 'button', class: 'me-mini-btn', style: 'width:auto;padding:0 5px;', text: `f${kf.frame}`, onclick: () => { playFrame = (layer.startFrame || 0) + kf.frame; drawCanvas(); } }),
            h('span', { class: 'dim', text: `${kf.x ?? '-'},${kf.y ?? '-'} α${kf.opacity ?? '-'}` }),
            h('button', { type: 'button', class: 'me-mini-btn', text: '×', onclick: () => { layer.motion.keyframes.splice(idx, 1); commit('Remove keyframe'); } })
          ]))
        ])
      ])
    );
  };

  // ---- Multi-track Timeline (Draggable Clips, Trims, Draggable Keyframes, Audio Lane) ----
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
      const move = ev => scrub(ev);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });

    const grid = h('div', { class: 'me-tl-grid' }, [
      h('div', { class: 'me-tl-corner', text: `${totalF}f @ ${fpsVal().toFixed(2)}` }),
      ruler
    ]);

    for (const layer of [...(s.layers || [])].reverse()) {
      const hdr = h('div', {
        class: 'me-tl-hdr' + (selectedIds.has(layer.id) ? ' selected' : ''),
        onclick: () => { selectedIds = new Set([layer.id]); persistSelection(); renderAll(); }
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
          const move = ev => {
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
          const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); commit('Trim/move clip'); };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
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
        const kfEl = h('div', {
          class: 'me-tl-kf',
          style: `left:${(start + kf.frame) * pxPerFrame}px;`,
          title: `Drag to move keyframe f${kf.frame}`
        });
        kfEl.addEventListener('pointerdown', e => {
          e.stopPropagation();
          const sx = e.clientX, origF = kf.frame;
          let moved = false;
          const move = ev => {
            const df = Math.round((ev.clientX - sx) / pxPerFrame);
            if (df !== 0) {
              moved = true;
              const previewF = Math.max(0, Math.min(dur, origF + df));
              kfEl.style.left = `${(start + previewF) * pxPerFrame}px`;
            }
          };
          const up = ev => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            const df = Math.round((ev.clientX - sx) / pxPerFrame);
            if (moved && df !== 0 && moveKeyframe(layer, origF, origF + df, dur)) commit('Move keyframe');
            else { playFrame = start + origF; drawCanvas(); }
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
        });
        lane.appendChild(kfEl);
      }
      grid.append(hdr, lane);
    }

    // Read-only Audio Cues visual lane
    const audioCues = [...(s.audioCues || [])];
    if (audioCues.length) {
      const aLane = h('div', { class: 'me-tl-lane', style: `width:${widthPx}px;` }, audioCues.map(cue =>
        h('div', {
          class: 'me-tl-audio-clip',
          style: `left:${(cue.offsetFrames ?? cue.startFrame ?? 0) * pxPerFrame}px;width:${Math.max(24, (cue.durationFrames ?? totalF) * pxPerFrame)}px;`,
          text: `♪ ${cue.assetId}`
        })
      ));
      grid.append(h('div', { class: 'me-tl-hdr' }, [h('span', { class: 'me-layer-kind', text: 'audio' }), h('span', { class: 'me-layer-name', text: `${audioCues.length} cues` })]), aLane);
    }

    const body = h('div', { class: 'me-tl-body' }, [grid, playheadEl]);
    const tlZoom = h('input', { type: 'range', min: '2', max: '20', value: String(pxPerFrame), 'aria-label': 'Timeline zoom' });
    tlZoom.addEventListener('input', () => { pxPerFrame = Number(tlZoom.value); renderTimeline(); syncMeta(); });
    timeline.replaceChildren(
      h('div', { class: 'me-tl-toolbar' }, [
        h('div', { class: 'me-tb-group' }, [
          h('span', { class: 'dim', text: 'Timeline' }),
          h('button', { type: 'button', class: 'btn small', disabled: !selectedIds.size, text: 'Duplicate Clip', onclick: () => {
            const ids = duplicateLayers(s, [...selectedIds], { offset: 24 });
            if (ids.length) { selectedIds = new Set(ids); commit('Duplicate clip'); }
          } })
        ]),
        h('div', { class: 'me-tb-group' }, [h('span', { class: 'dim', text: 'Zoom' }), tlZoom])
      ]),
      body
    );
  };

  // ---- Keyboard shortcuts ----
  shell.addEventListener('keydown', e => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    const mod = e.ctrlKey || e.metaKey;
    const s = activeScene();
    if (e.code === 'Space') { e.preventDefault(); togglePlayback(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); playFrame = Math.max(0, playFrame - (e.shiftKey ? 10 : 1)); drawCanvas(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); playFrame = Math.min(s.durationFrames - 1, playFrame + (e.shiftKey ? 10 : 1)); drawCanvas(); }
    else if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (mod && ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y')) { e.preventDefault(); redo(); }
    else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); }
    else if (mod && e.key.toLowerCase() === 'd' && selectedIds.size) { e.preventDefault(); const ids = duplicateLayers(s, [...selectedIds]); if (ids.length) { selectedIds = new Set(ids); commit('Duplicate'); } }
    else if (mod && e.key.toLowerCase() === 'c' && selectedIds.size) { e.preventDefault(); layerClipboard = structuredClone((s.layers || []).filter(l => selectedIds.has(l.id))); toast(`Copied ${layerClipboard.length} layer(s).`, 'ok'); }
    else if (mod && e.key.toLowerCase() === 'v' && layerClipboard.length) {
      e.preventDefault();
      const added = [];
      for (const raw of layerClipboard) {
        const copy = structuredClone(raw);
        copy.id = makeUniqueLayerId(s, copy.kind || 'layer');
        copy.transform = { ...(copy.transform || {}), x: Number(copy.transform?.x ?? 0) + 24, y: Number(copy.transform?.y ?? 0) + 24 };
        s.layers.push(copy); added.push(copy.id);
      }
      selectedIds = new Set(added); commit('Paste layers');
    }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.size) {
      s.layers = (s.layers || []).filter(l => !selectedIds.has(l.id) || l.locked);
      selectedIds.clear(); commit('Delete selected');
    }
  });

  const renderAll = () => {
    renderBanner();
    renderToolbar();
    renderLeftPanel();
    renderInspector();
    renderTimeline();
    drawCanvas();
  };

  renderAll();
  // Auto-fit canvas cleanly once layout dimensions are available
  requestAnimationFrame(() => {
    if (viewport.clientWidth > 100 && viewport.clientHeight > 100) {
      const vw = Math.max(200, viewport.clientWidth - 28);
      const vh = Math.max(140, viewport.clientHeight - 48);
      zoom = Math.max(0.15, Math.min(1.0, Number(Math.min(vw / canvasW(), vh / canvasH()).toFixed(2))));
      drawCanvas();
      renderToolbar();
    }
  });
  return shell;
}
