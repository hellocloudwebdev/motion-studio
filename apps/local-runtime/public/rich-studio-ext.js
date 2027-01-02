// Rich Studio UI extensions:
//   1. Inline <video>, <audio>, and <img> media preview cards inside chat bubbles.
//   2. "Point-at-a-Frame" box annotation tool on the Stage preview (press N or click Point).
//   3. Live Waveform / RGB Parade / Vectorscope panel wired to /api/projects/:id/scopes
//      (and instantaneous pixel sampling when viewing live canvas).
//   4. Live Terminal-font telemetry meter (tok/s & context fill %) in the composer bar.
// Pure DOM (zero innerHTML), zero external dependencies.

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

// ---------------------------------------------------------------------------
// 1. Inline Media Players inside Assistant Chat Bubbles
// ---------------------------------------------------------------------------
export function buildInlineMediaGallery(matchedArtifacts = [], { onOpenPreview } = {}) {
  if (!matchedArtifacts.length) return null;
  const cards = matchedArtifacts.map(a => {
    const baseName = String(a.relPath || a.name || '').split('/').pop();
    let mediaEl = null;
    if (a.kind === 'video') {
      mediaEl = h('video', { src: a.url, controls: true, preload: 'metadata', playsinline: true, 'aria-label': `Video preview: ${baseName}` });
    } else if (a.kind === 'image') {
      mediaEl = h('img', { src: a.url, alt: baseName, loading: 'lazy', onclick: () => onOpenPreview?.(a) });
    } else if (a.kind === 'audio') {
      mediaEl = h('audio', { src: a.url, controls: true, preload: 'metadata', 'aria-label': `Audio preview: ${baseName}` });
    }
    return h('div', { class: 'ai-media-card' }, [
      mediaEl,
      h('div', { class: 'ai-media-card-foot' }, [
        h('span', { class: 'ai-media-name mono', title: a.relPath, text: baseName }),
        a.kind !== 'audio' ? h('button', {
          type: 'button', class: 'btn-ghost', style: 'font-size:11px;padding:2px 6px;border-radius:4px',
          text: 'Stage', onclick: () => onOpenPreview?.(a)
        }) : null
      ])
    ]);
  });
  return h('div', { class: 'ai-media-grid' }, cards);
}

// ---------------------------------------------------------------------------
// 2. Point-at-a-Frame Annotation Overlay (drag a box on the Stage preview)
// ---------------------------------------------------------------------------
function overlappingLayersForBox(scene, boxNorm, canvasW, canvasH) {
  if (!scene || !Array.isArray(scene.layers)) return [];
  const bx1 = boxNorm.x * canvasW;
  const by1 = boxNorm.y * canvasH;
  const bx2 = (boxNorm.x + boxNorm.w) * canvasW;
  const by2 = (boxNorm.y + boxNorm.h) * canvasH;
  const hits = [];
  for (const l of scene.layers) {
    const tr = l.transform || {};
    const x = Number.isFinite(tr.x) ? tr.x : 0;
    const y = Number.isFinite(tr.y) ? tr.y : 0;
    const w = Number.isFinite(tr.width) && tr.width > 0 ? tr.width : canvasW;
    const hgt = Number.isFinite(tr.height) && tr.height > 0 ? tr.height : Math.max(80, canvasH * 0.2);
    const lx1 = x, ly1 = y, lx2 = x + w, ly2 = y + hgt;
    if (lx1 <= bx2 && lx2 >= bx1 && ly1 <= by2 && ly2 >= by1) {
      hits.push({ id: l.id, kind: l.kind || l.type || 'layer' });
    }
  }
  return hits;
}

export function attachFrameAnnotator({
  stageBox,
  popoverHost,
  scene,
  canvasW,
  canvasH,
  frame,
  fps,
  mediaRel,
  onSendAnnotation,
  onClose
}) {
  const overlay = h('div', { class: 'annot-overlay', role: 'application', 'aria-label': 'Drag a box on the preview to annotate a region' });
  const rectEl = h('div', { class: 'annot-rect', hidden: true });
  overlay.appendChild(rectEl);
  stageBox.appendChild(overlay);

  let startPt = null;
  let currentBox = null;

  const toNorm = e => {
    const r = overlay.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)))
    };
  };

  const renderPopover = () => {
    if (!currentBox) return;
    const hits = overlappingLayersForBox(scene, currentBox, canvasW, canvasH);
    const pxBox = {
      x: Math.round(currentBox.x * canvasW),
      y: Math.round(currentBox.y * canvasH),
      w: Math.round(currentBox.w * canvasW),
      h: Math.round(currentBox.h * canvasH)
    };
    const tSec = Number((frame / Math.max(0.001, fps)).toFixed(2));
    const ta = h('textarea', { placeholder: 'Describe what to change inside the yellow box…', 'aria-label': 'Annotation note' });

    const sendBtn = h('button', {
      type: 'button', class: 'btn small btn-primary', text: 'Send to Chat',
      onclick: async () => {
        const note = ta.value.trim() || 'Review and improve this marked region.';
        const hitIds = hits.map(x => `${x.id} (${x.kind})`).join(', ') || 'none matched';
        const srcLabel = mediaRel && mediaRel !== '__engine_frame__' ? mediaRel : 'live canvas';
        const prompt = [
          `[Point-at-Frame @ ${tSec}s / frame ${Math.round(frame)} on ${srcLabel}]`,
          `Region (px): x=${pxBox.x}, y=${pxBox.y}, w=${pxBox.w}, h=${pxBox.h} (canvas ${canvasW}×${canvasH})`,
          scene ? `Active scene: ${scene.id}` : null,
          `Layers under box: ${hitIds}`,
          `Request: ${note}`
        ].filter(Boolean).join('\n');
        // Best-effort annotated snapshot attachment from #stage-canvas.
        let snapshotDataUrl = null;
        try {
          const srcCanvas = stageBox.querySelector('canvas');
          if (srcCanvas && srcCanvas.width && srcCanvas.height) {
            const tmp = document.createElement('canvas');
            const scale = Math.min(1, 640 / srcCanvas.width);
            tmp.width = Math.round(srcCanvas.width * scale);
            tmp.height = Math.round(srcCanvas.height * scale);
            const tctx = tmp.getContext('2d');
            tctx.drawImage(srcCanvas, 0, 0, tmp.width, tmp.height);
            tctx.strokeStyle = '#ffe600';
            tctx.lineWidth = 4;
            tctx.strokeRect(currentBox.x * tmp.width, currentBox.y * tmp.height, currentBox.w * tmp.width, currentBox.h * tmp.height);
            snapshotDataUrl = tmp.toDataURL('image/png');
          }
        } catch {}
        await onSendAnnotation?.({ prompt, box: pxBox, frame: Math.round(frame), timeSeconds: tSec, layers: hits, snapshotDataUrl });
        onClose?.();
      }
    });

    popoverHost.replaceChildren(
      h('div', { class: 'annot-popover' }, [
        h('div', { class: 'scopes-head' }, [
          h('strong', { text: `Marked region @ ${tSec}s (${pxBox.w}×${pxBox.h}px)` }),
          h('button', { type: 'button', class: 'btn small', text: 'Cancel', onclick: () => onClose?.() })
        ]),
        h('div', { class: 'annot-layers' }, hits.length
          ? hits.map(l => h('span', { class: 'tag', text: `${l.id}` }))
          : [h('span', { class: 'dim', text: 'No IR layer bounds matched — annotation coordinates will still be sent.' })]),
        ta,
        h('div', { class: 'row-actions' }, [sendBtn])
      ])
    );
    requestAnimationFrame(() => ta.focus());
  };

  overlay.addEventListener('pointerdown', e => {
    e.preventDefault();
    startPt = toNorm(e);
    currentBox = { x: startPt.x, y: startPt.y, w: 0, h: 0 };
    rectEl.hidden = false;
    try { overlay.setPointerCapture(e.pointerId); } catch {}
  });
  overlay.addEventListener('pointermove', e => {
    if (!startPt) return;
    const p = toNorm(e);
    currentBox = {
      x: Math.min(startPt.x, p.x),
      y: Math.min(startPt.y, p.y),
      w: Math.abs(p.x - startPt.x),
      h: Math.abs(p.y - startPt.y)
    };
    rectEl.style.left = (currentBox.x * 100).toFixed(2) + '%';
    rectEl.style.top = (currentBox.y * 100).toFixed(2) + '%';
    rectEl.style.width = (currentBox.w * 100).toFixed(2) + '%';
    rectEl.style.height = (currentBox.h * 100).toFixed(2) + '%';
  });
  overlay.addEventListener('pointerup', () => {
    if (!startPt) return;
    startPt = null;
    if (!currentBox || currentBox.w < 0.02 || currentBox.h < 0.02) {
      rectEl.hidden = true;
      currentBox = null;
      return;
    }
    renderPopover();
  });

  popoverHost.replaceChildren(
    h('div', { class: 'annot-popover' }, [
      h('div', { class: 'scopes-head' }, [
        h('span', { class: 'dim', text: 'Drag a rectangle over the preview frame to point at an issue (Esc to cancel).' }),
        h('button', { type: 'button', class: 'btn small', text: 'Done', onclick: () => onClose?.() })
      ])
    ])
  );
  return () => { overlay.remove(); popoverHost.replaceChildren(); };
}

// ---------------------------------------------------------------------------
// 3. Live Waveform / RGB Parade / Vectorscope Panel
// ---------------------------------------------------------------------------
function drawWave(canvas, waveCols, channelIdx, color) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.fillStyle = '#0c0d10';
  ctx.fillRect(0, 0, W, H);
  // Subtle grid lines at 25/50/75%
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for (const frac of [0.25, 0.5, 0.75]) {
    ctx.beginPath(); ctx.moveTo(0, H * frac); ctx.lineTo(W, H * frac); ctx.stroke();
  }
  if (!waveCols?.length) return;
  const colW = W / waveCols.length;
  ctx.fillStyle = color;
  for (let i = 0; i < waveCols.length; i += 1) {
    const [mn, avg, mx] = waveCols[i][channelIdx] || [0, 0, 0];
    const yTop = H - (mx / 255) * H;
    const yBot = H - (mn / 255) * H;
    const yAvg = H - (avg / 255) * H;
    ctx.globalAlpha = 0.28;
    ctx.fillRect(i * colW, yTop, Math.max(1, colW - 0.5), Math.max(1.5, yBot - yTop));
    ctx.globalAlpha = 0.95;
    ctx.fillRect(i * colW, yAvg - 1, Math.max(1, colW - 0.5), 2);
  }
  ctx.globalAlpha = 1;
}

function drawParade(canvas, waveCols) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.fillStyle = '#0c0d10';
  ctx.fillRect(0, 0, W, H);
  if (!waveCols?.length) return;
  const seg = W / 3;
  const colors = ['#ef4444', '#22c55e', '#3b82f6'];
  for (let ch = 0; ch < 3; ch += 1) {
    const x0 = ch * seg;
    const colW = seg / waveCols.length;
    ctx.fillStyle = colors[ch];
    for (let i = 0; i < waveCols.length; i += 1) {
      const [mn, avg, mx] = waveCols[i][ch + 1] || [0, 0, 0];
      const yTop = H - (mx / 255) * H;
      const yBot = H - (mn / 255) * H;
      const yAvg = H - (avg / 255) * H;
      ctx.globalAlpha = 0.28;
      ctx.fillRect(x0 + i * colW, yTop, Math.max(1, colW), Math.max(1.5, yBot - yTop));
      ctx.globalAlpha = 0.92;
      ctx.fillRect(x0 + i * colW, yAvg - 1, Math.max(1, colW), 2);
    }
  }
  ctx.globalAlpha = 1;
}

function drawVectorscope(canvas, vectorPts) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const cx = W / 2, cy = H / 2;
  const rad = Math.min(cx, cy) - 6;
  ctx.fillStyle = '#0c0d10';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, rad * 0.5, 0, Math.PI * 2); ctx.stroke();
  // Rec.709 skin-tone line (~123° in Cb/Cr space)
  const skinRad = (123 * Math.PI) / 180;
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
  ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(skinRad) * rad, cy - Math.sin(skinRad) * rad); ctx.stroke();
  if (!vectorPts?.length) return;
  ctx.fillStyle = '#38bdf8';
  for (const [vx, vy, cnt] of vectorPts) {
    ctx.globalAlpha = Math.min(0.95, 0.25 + cnt / 18);
    const px = ((vx - 128) / 128) * rad + cx;
    const py = ((vy - 128) / 128) * rad + cy;
    ctx.fillRect(px - 1, py - 1, 2, 2);
  }
  ctx.globalAlpha = 1;
}

function computeClientCanvasScopes(srcCanvas) {
  const sw = 128, sh = Math.max(2, Math.round((srcCanvas.height / Math.max(1, srcCanvas.width)) * 128));
  const tmp = document.createElement('canvas'); tmp.width = sw; tmp.height = sh;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(srcCanvas, 0, 0, sw, sh);
  const data = tctx.getImageData(0, 0, sw, sh).data;
  const cols = 64;
  const waveCols = [];
  const stepX = sw / cols;
  let black = 0, white = 0, total = 0;
  const vecMap = new Map();
  for (let c = 0; c < cols; c += 1) {
    const xStart = Math.floor(c * stepX);
    const xEnd = Math.max(xStart + 1, Math.floor((c + 1) * stepX));
    const stats = [[255, 0, 0, 0], [255, 0, 0, 0], [255, 0, 0, 0], [255, 0, 0, 0]];
    for (let y = 0; y < sh; y += 1) {
      for (let x = xStart; x < Math.min(sw, xEnd); x += 1) {
        const i = (y * sw + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const lum = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
        const vals = [lum, r, g, b];
        for (let ch = 0; ch < 4; ch += 1) {
          const s = stats[ch];
          if (vals[ch] < s[0]) s[0] = vals[ch];
          if (vals[ch] > s[2]) s[2] = vals[ch];
          s[1] += vals[ch]; s[3] += 1;
        }
        if (r <= 1 && g <= 1 && b <= 1) black += 1;
        if (r >= 254 && g >= 254 && b >= 254) white += 1;
        const rn = r / 255, gn = g / 255, bn = b / 255;
        const yy = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
        const vx = Math.max(0, Math.min(255, Math.round(128 + ((bn - yy) / 1.8556) * 255))) & ~1;
        const vy = Math.max(0, Math.min(255, Math.round(128 - ((rn - yy) / 1.5748) * 255))) & ~1;
        const key = (vy << 8) | vx;
        vecMap.set(key, (vecMap.get(key) || 0) + 1);
        total += 1;
      }
    }
    waveCols.push(stats.map(([mn, sum, mx, n]) => n ? [mn, Math.round(sum / n), mx] : [0, 0, 0]));
  }
  const vectorPts = [];
  for (const [k, cnt] of vecMap) {
    if (vectorPts.length >= 1600) break;
    vectorPts.push([k & 255, k >> 8, cnt]);
  }
  return {
    waveCols,
    vectorPts,
    levels: {
      black: total ? Number(((black / total) * 100).toFixed(2)) : 0,
      white: total ? Number(((white / total) * 100).toFixed(2)) : 0
    }
  };
}

export function buildScopesPanel({ api, projectId, mediaRel, playTimeSec, stageBox }) {
  const waveC = h('canvas', { width: '240', height: '110', 'aria-label': 'Luma waveform scope' });
  const parC = h('canvas', { width: '240', height: '110', 'aria-label': 'RGB parade scope' });
  const vecC = h('canvas', { width: '160', height: '110', 'aria-label': 'Vectorscope with Rec.709 skin-tone line' });
  const statsEl = h('div', { class: 'scopes-stats', text: 'Sampling frame…' });

  const renderData = data => {
    drawWave(waveC, data.waveCols, 0, '#e5e7eb');
    drawParade(parC, data.waveCols);
    drawVectorscope(vecC, data.vectorPts);
    const lv = data.levels || {};
    const parts = [`BLK ${lv.black ?? 0}%`, `WHT ${lv.white ?? 0}%`];
    if (lv.skin !== undefined) parts.push(`SKIN ${lv.skin}% (${lv.off >= 0 ? '+' : ''}${lv.off}°)`);
    if (lv.strength !== undefined) parts.push(`SAT ${lv.strength}`);
    statsEl.textContent = parts.join('   ');
  };

  const refresh = async () => {
    const srcCanvas = stageBox?.querySelector('canvas');
    if (srcCanvas && (!mediaRel || mediaRel === '__engine_frame__')) {
      try { renderData(computeClientCanvasScopes(srcCanvas)); return; } catch {}
    }
    if (!projectId || !mediaRel || mediaRel === '__engine_frame__') {
      statsEl.textContent = 'Select a rendered video/image or live canvas.';
      return;
    }
    statsEl.textContent = 'Computing scopes…';
    try {
      const qs = `media=${encodeURIComponent(mediaRel)}&t=${encodeURIComponent(Number(playTimeSec || 0).toFixed(2))}`;
      const data = await api('GET', `/api/projects/${encodeURIComponent(projectId)}/scopes?${qs}`);
      renderData(data);
    } catch (err) {
      statsEl.textContent = 'Scopes error: ' + err.message;
    }
  };

  const panel = h('section', { class: 'scopes-panel', 'aria-label': 'Live video scopes' }, [
    h('div', { class: 'scopes-head' }, [
      h('strong', { text: 'Video Scopes' }),
      h('button', { type: 'button', class: 'btn small', text: 'Refresh', onclick: refresh })
    ]),
    h('div', { class: 'scopes-grid' }, [
      h('div', { class: 'scope-card' }, [h('span', { class: 'scope-label', text: 'Waveform' }), waveC]),
      h('div', { class: 'scope-card' }, [h('span', { class: 'scope-label', text: 'RGB Parade' }), parC]),
      h('div', { class: 'scope-card' }, [h('span', { class: 'scope-label', text: 'Vectorscope' }), vecC])
    ]),
    statsEl
  ]);
  requestAnimationFrame(refresh);
  return { panel, refresh };
}

// ---------------------------------------------------------------------------
// 4. Live Terminal-Font Telemetry Meter (tok/s & context fill %)
// ---------------------------------------------------------------------------
export function formatContextTokens(tokens) {
  const n = Number(tokens);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

export function estimateContextPercent(session, budgetOrOpts = 180_000) {
  const msgs = Array.isArray(session?.messages) ? session.messages : [];
  if (!msgs.length) return 0;
  let chars = 0;
  for (const m of msgs) {
    chars += String(m?.content || '').length;
    if (Array.isArray(m?.toolCalls)) chars += JSON.stringify(m.toolCalls).length;
  }
  const opts = typeof budgetOrOpts === 'object' && budgetOrOpts !== null ? budgetOrOpts : { budgetChars: budgetOrOpts };
  const ctxTokens = Number(opts.contextWindowTokens);
  if (Number.isFinite(ctxTokens) && ctxTokens > 0) {
    const estTokens = Math.ceil(chars / 4);
    return Math.min(100, Math.round((estTokens / ctxTokens) * 100));
  }
  const budgetChars = Number(opts.budgetChars) || 180_000;
  return Math.min(100, Math.round((chars / Math.max(1000, budgetChars)) * 100));
}

export function buildComposerTelemetry({ streaming, tokPerSec, ctxPct, contextWindowTokens = null }) {
  const tokLabel = tokPerSec !== null && Number.isFinite(tokPerSec) && tokPerSec > 0
    ? `${tokPerSec.toFixed(tokPerSec >= 100 ? 0 : 1)} tok/s`
    : (streaming ? '… tok/s' : '— tok/s');
  const ctxCls = ctxPct >= 85 ? 't-err' : (ctxPct >= 65 ? 't-warn' : '');
  const ctxSuffix = contextWindowTokens > 0 ? ` / ${formatContextTokens(contextWindowTokens)}` : '';
  const title = contextWindowTokens > 0
    ? `Live velocity & estimated session fill (${ctxPct}% of ${Number(contextWindowTokens).toLocaleString()} tokens, auto-fetched)`
    : 'Live generation velocity & estimated session context fill (default 180k-char budget)';
  return h('div', { class: 'composer-telemetry', id: 'composer-telemetry', 'aria-live': 'off', title }, [
    h('span', { id: 'ct-tok', text: `⏱ ${tokLabel}` }),
    h('span', { class: ctxCls, id: 'ct-ctx', text: `○ ${ctxPct}%${ctxSuffix}` })
  ]);
}
