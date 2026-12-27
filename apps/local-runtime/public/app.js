// Motion Studio — Unified Desktop Studio UI
// Calibrated neutral carbon grading suite with live HTML5/Canvas film preview,
// interactive multi-track timeline, drag-resizable panes, first-party Agent
// Copilot, gallery Projects view, IR Workbench, and master-detail Settings.
// Zero external dependencies, zero innerHTML on untrusted data, IME-safe Enter.

(() => {
  const TOKEN_KEY = 'ms_runtime_token';
  const desktop = window.motionStudioDesktop || null;
  if (desktop) {
    document.body.classList.add('desktop', desktop.platform === 'darwin' ? 'desktop-mac' : 'desktop-win');
  }

  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, d) => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const d of document.querySelectorAll('dialog[closedby="any"]')) {
      let down = false;
      d.addEventListener('pointerdown', e => { down = outside(e, d); });
      d.addEventListener('pointerup', e => { if (down && outside(e, d)) d.close(); });
    }
  }

  const initialRaw = document.body.dataset.initialView || 'studio';
  const state = {
    token: desktop ? '' : (sessionStorage.getItem(TOKEN_KEY) || ''),
    view: initialRaw === 'models' || initialRaw === 'providers' ? 'settings' : initialRaw,
    settingsTab: initialRaw === 'models' ? 'models' : 'llm',
    railOpen: true,
    copilotOpen: true,
    railQuery: '',
    projectQuery: '',
    projectLayout: 'grid',
    dockTab: 'timeline',
    safeGuides: false,
    playFrame: 0,
    playing: false,
    rafId: null,
    lastTick: 0,
    selectedSceneIdx: 0,
    selectedMediaRel: null,
    overview: null,
    doctor: null,
    templates: [],
    providers: null,
    models: null,
    modelCategory: 'all',
    llmModels: [],
    commands: [],
    sessions: [],
    activeSessionId: null,
    activeSession: null,
    activeProjectId: null,
    activeProject: null,
    activeArtifacts: [],
    activeQa: null,
    irTab: 'qa',
    workbenchText: '',
    workbenchOut: null,
    streaming: false,
    streamText: '',
    streamReasoning: '',
    streamTools: [],
    copilotW: 390,
    timelineH: 204
  };

  const root = document.getElementById('workspace-root');
  const toastHost = document.getElementById('toast-host');
  const projectSelect = document.getElementById('active-project-select');
  const connDot = document.getElementById('conn-dot');
  const connLabel = document.getElementById('conn-label');
  const vaultStatus = document.getElementById('vault-status');
  const engineStatus = document.getElementById('engine-status');
  const modelStatus = document.getElementById('model-status');
  const usageStatus = document.getElementById('usage-status');
  const versionStatus = document.getElementById('version-status');
  const authStatusBtn = document.getElementById('auth-status-btn');
  const cmdDialog = document.getElementById('cmd-dialog');
  const cmdSearch = document.getElementById('cmd-search');
  const cmdList = document.getElementById('cmd-list');
  const npDialog = document.getElementById('new-project-dialog');
  const npForm = document.getElementById('new-project-form');
  const npTemplate = document.getElementById('np-template');
  const unlockDialog = document.getElementById('unlock-dialog');
  const unlockForm = document.getElementById('unlock-form');
  const unlockInput = document.getElementById('unlock-token-input');

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'value') node.value = v;
      else if (['checked', 'disabled', 'hidden', 'selected', 'open', 'required'].includes(k)) node[k] = Boolean(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child !== null && child !== undefined && child !== false) {
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      }
    }
    return node;
  }

  function icon(paths, size = 14) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  const I = {
    plus: ['M12 5v14', 'M5 12h14'],
    trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6'],
    fork: ['M6 3v12', 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M18 9a9 9 0 0 1-9 9'],
    play: ['M7 4l13 8-13 8V4z'],
    pause: ['M7 5h3v14H7z', 'M14 5h3v14h-3z'],
    prev: ['M19 20L9 12l10-8v16z', 'M5 19V5'],
    next: ['M5 4l10 8-10 8V4z', 'M19 5v14'],
    arrowUp: ['M12 19V5', 'M5 12l7-7 7 7'],
    stop: ['M7 7h10v10H7z'],
    grid: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M3 14h7v7H3z', 'M14 14h7v7h-7z'],
    list: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3 6h.01', 'M3 12h.01', 'M3 18h.01'],
    arrowRight: ['M5 12h14', 'M13 6l6 6-6 6'],
    shield: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z']
  };

  let toastTimer = null;
  function toast(msg, kind = '') {
    clearTimeout(toastTimer);
    toastHost.hidden = false;
    toastHost.className = 'toast-host' + (kind ? ' ' + kind : '');
    toastHost.replaceChildren(
      el('span', { class: 'dot ' + (kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : 'muted') }),
      el('span', { text: msg }),
      el('button', { type: 'button', class: 'btn-ghost', style: 'font-size:11px;padding:2px 6px;border-radius:4px', text: 'Close', onclick: () => { toastHost.hidden = true; } })
    );
    toastTimer = setTimeout(() => { toastHost.hidden = true; }, kind === 'err' ? 6500 : 3500);
  }

  function formatBytes(n) {
    if (!Number.isFinite(n)) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  function fmtTc(frame, fpsNum = 30, fpsDen = 1) {
    const f = Math.max(0, Math.round(Number(frame) || 0));
    const fps = Math.max(1, Math.round((fpsNum || 30) / (fpsDen || 1)));
    const totalSec = Math.floor(f / fps);
    const mm = Math.floor(totalSec / 60);
    const ss = totalSec % 60;
    const ff = f % fps;
    return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(ff).padStart(2, '0')}`;
  }

  function projectMeta(proj) {
    const w = proj?.project?.canvas?.width || 1920;
    const h = proj?.project?.canvas?.height || 1080;
    const fpsNum = proj?.project?.frameRate?.numerator || 30;
    const fpsDen = proj?.project?.frameRate?.denominator || 1;
    const scenes = Array.isArray(proj?.scenes) ? proj.scenes : [];
    const totalFrames = Number(proj?.project?.totalDurationFrames) || scenes.reduce((s, sc) => s + (Number(sc.durationFrames) || 0), 0) || 120;
    return { w, h, fpsNum, fpsDen, fps: fpsNum / fpsDen, scenes, totalFrames };
  }

  function engineShort(hint) {
    if (!hint) return '';
    const map = { hyperframes: 'HF', effectcraft: 'EC', blender: 'BL', threejs: '3JS', ffmpeg: 'FF', filmcraft: 'FC' };
    return map[String(hint).toLowerCase()] || String(hint).slice(0, 3).toUpperCase();
  }

  function appendInlineMd(parent, line) {
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0, m;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(line.slice(last, m.index)));
      const tok = m[0];
      parent.appendChild(tok.startsWith('**') ? el('strong', { text: tok.slice(2, -2) }) : el('code', { text: tok.slice(1, -1) }));
      last = re.lastIndex;
    }
    if (last < line.length) parent.appendChild(document.createTextNode(line.slice(last)));
  }

  function renderMd(text) {
    const frag = document.createDocumentFragment();
    const lines = String(text || '').split(/\r?\n/);
    let fence = false, fBuf = [], list = null;
    const flush = () => { if (list) { frag.appendChild(list); list = null; } };
    for (const line of lines) {
      if (line.trim().startsWith('```')) {
        flush();
        if (fence) { frag.appendChild(el('pre', {}, el('code', { text: fBuf.join('\n') }))); fBuf = []; fence = false; }
        else fence = true;
        continue;
      }
      if (fence) { fBuf.push(line); continue; }
      const b = /^\s*[-*]\s+(.+)$/.exec(line);
      if (b) { if (!list) list = el('ul'); const li = el('li'); appendInlineMd(li, b[1]); list.appendChild(li); continue; }
      flush();
      if (!line.trim()) continue;
      const p = el('p'); appendInlineMd(p, line); frag.appendChild(p);
    }
    if (fence && fBuf.length) frag.appendChild(el('pre', {}, el('code', { text: fBuf.join('\n') })));
    flush();
    return frag;
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + state.token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ---- Real-time IR Canvas Renderer (live frame preview before MP4 render!) ----
  function drawSceneFrame(canvas, proj, frame) {
    const { w, h, scenes, totalFrames } = projectMeta(proj);
    const scale = Math.min(820 / w, 460 / h);
    const cw = Math.max(240, Math.round(w * scale));
    const ch = Math.max(135, Math.round(h * scale));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = cw * dpr;
    canvas.height = ch * dpr;
    canvas.style.width = cw + 'px';
    canvas.style.height = ch + 'px';
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    const colors = proj?.brand?.colors || {};
    const bgHex = colors.background || '#101013';
    const accentHex = colors.accent || colors.primary || '#38bdf8';
    const textHex = colors.text || '#f4f4f5';

    // Find active scene at playhead frame
    let cursor = 0;
    let activeScene = scenes[0] || null;
    let localFrame = 0;
    for (const sc of scenes) {
      const start = Number.isFinite(sc.startFrame) ? sc.startFrame : cursor;
      const dur = Number(sc.durationFrames) || 30;
      if (frame >= start && frame < start + dur) { activeScene = sc; localFrame = frame - start; break; }
      cursor = Math.max(cursor, start + dur);
    }

    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, cw, ch);

    // Subtle cinema studio grid texture
    ctx.strokeStyle = 'rgba(255,255,255,0.03)';
    ctx.lineWidth = 1;
    const step = Math.round(cw / 16);
    for (let x = step; x < cw; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ch); ctx.stroke(); }

    const sx = cw / w;
    const sy = ch / h;
    const layers = Array.isArray(activeScene?.layers) ? activeScene.layers : [];
    const progress = totalFrames > 0 ? (frame % Math.max(1, totalFrames)) / totalFrames : 0;
    let drewText = false;

    for (const layer of layers) {
      const kind = layer?.kind || layer?.type || '';
      const tr = layer?.transform || {};
      const lx = Number.isFinite(tr.x) ? tr.x * sx : cw * 0.08;
      const ly = Number.isFinite(tr.y) ? tr.y * sy : ch * 0.14;
      const lw = Number.isFinite(tr.width) ? tr.width * sx : cw * 0.84;
      const lh = Number.isFinite(tr.height) ? tr.height * sy : ch * 0.25;

      if (kind === 'shape') {
        ctx.fillStyle = layer?.style?.backgroundColor || 'rgba(255,255,255,0.06)';
        ctx.fillRect(lx, ly, lw, lh);
      } else if (kind === 'chart' || kind === 'audio') {
        // Animated deterministic bar motif representing chart / audio-reactive layer
        const barCount = kind === 'chart' ? 32 : 44;
        const gap = Math.max(2, lw / (barCount * 3.5));
        const bw = Math.max(2, (lw - gap * barCount) / barCount);
        const byBase = kind === 'audio' ? ch * 0.84 : (ly + lh * 0.88);
        const maxH = kind === 'audio' ? ch * 0.14 : Math.max(36, lh * 0.72);
        ctx.fillStyle = accentHex;
        ctx.globalAlpha = kind === 'audio' ? 0.42 : 0.88;
        for (let i = 0; i < barCount; i++) {
          const phase = (i / barCount) * Math.PI * 3.2 + (localFrame * 0.14) + progress * 6.28;
          const amp = 0.22 + 0.78 * Math.abs(Math.sin(phase) * Math.cos(phase * 0.47 + i * 0.2));
          const bh = Math.max(4, maxH * amp);
          ctx.fillRect(lx + i * (bw + gap), byBase - bh, bw, bh);
        }
        ctx.globalAlpha = 1;
      } else if (kind === '3d' || kind === 'model' || kind === 'particle') {
        // Clean wireframe cube motif for 3D layers
        ctx.save();
        ctx.translate(cw * 0.5, ch * 0.52);
        const r = Math.min(cw, ch) * 0.17;
        const angle = localFrame * 0.04;
        const dx = Math.sin(angle) * r * 0.45;
        ctx.strokeStyle = accentHex;
        ctx.lineWidth = 1.6;
        ctx.strokeRect(-r + dx * 0.4, -r * 0.65, r * 2, r * 1.3);
        ctx.globalAlpha = 0.5;
        ctx.strokeRect(-r - dx * 0.4, -r * 0.5, r * 2, r * 1.3);
        ctx.globalAlpha = 1;
        ctx.restore();
      } else if (kind === 'text') {
        drewText = true;
        const txt = typeof layer?.content === 'string' ? layer.content : (layer?.content?.text || activeScene?.name || '');
        if (txt) {
          ctx.fillStyle = layer?.style?.color || textHex;
          const fz = Math.max(14, Math.min(44, Math.round((Number(layer?.typography?.sizePx) || 52) * sy)));
          ctx.font = `600 ${fz}px "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif`;
          ctx.textBaseline = 'top';
          ctx.textAlign = 'center';
          ctx.fillText(String(txt).slice(0, 64), cw / 2, Math.max(ch * 0.14, Math.min(ch * 0.65, ly + lh * 0.15)), cw * 0.84);
        }
      }
    }

    if (!drewText) {
      ctx.fillStyle = textHex;
      ctx.font = `600 ${Math.round(Math.min(34, ch * 0.085))}px "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(activeScene?.name || proj?.project?.name || 'Untitled scene').slice(0, 52), cw / 2, ch * 0.46, cw * 0.82);
      if (activeScene?.intent) {
        ctx.fillStyle = 'rgba(244,244,245,0.58)';
        ctx.font = `400 ${Math.round(Math.min(14, ch * 0.036))}px "Segoe UI Variable Text", system-ui, sans-serif`;
        ctx.fillText(String(activeScene.intent).slice(0, 80), cw / 2, ch * 0.56, cw * 0.76);
      }
    }

    // Subtle accent edge mark + scene frame footer
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, ch - 3, Math.max(4, cw * (frame / Math.max(1, totalFrames))), 3);
  }

  function stopPlayback() {
    state.playing = false;
    if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
  }

  function togglePlayback() {
    const video = document.getElementById('stage-video');
    if (video) {
      if (video.paused) { video.play().catch(() => {}); state.playing = true; }
      else { video.pause(); state.playing = false; }
      syncPlayBtn();
      return;
    }
    if (!state.activeProject) return;
    if (state.playing) {
      stopPlayback();
      syncPlayBtn();
      return;
    }
    state.playing = true;
    state.lastTick = performance.now();
    syncPlayBtn();
    const step = now => {
      if (!state.playing || !state.activeProject) return;
      const meta = projectMeta(state.activeProject);
      const dt = (now - state.lastTick) / 1000;
      state.lastTick = now;
      state.playFrame = (state.playFrame + dt * meta.fps) % Math.max(1, meta.totalFrames);
      syncPlayheadUi();
      state.rafId = requestAnimationFrame(step);
    };
    state.rafId = requestAnimationFrame(step);
  }

  function syncPlayBtn() {
    const btn = document.getElementById('tr-play-btn');
    if (btn) btn.replaceChildren(icon(state.playing ? I.pause : I.play, 13));
  }

  function syncPlayheadUi() {
    if (!state.activeProject) return;
    const meta = projectMeta(state.activeProject);
    const tc = document.getElementById('tr-tc-now');
    if (tc) tc.textContent = fmtTc(state.playFrame, meta.fpsNum, meta.fpsDen);
    const needle = document.getElementById('tl-playhead-needle');
    if (needle) needle.style.left = `${Math.min(100, Math.max(0, (state.playFrame / Math.max(1, meta.totalFrames)) * 100))}%`;
    const scrub = document.getElementById('tr-scrub');
    if (scrub) {
      scrub.value = String(Math.round(state.playFrame));
      scrub.style.setProperty('--attr-min', '0');
      scrub.style.setProperty('--attr-max', String(Math.max(1, meta.totalFrames)));
      scrub.style.setProperty('--control-value', String(Math.round(state.playFrame)));
    }
    const canvas = document.getElementById('stage-canvas');
    if (canvas) drawSceneFrame(canvas, state.activeProject, state.playFrame);
  }

  function syncChrome() {
    document.documentElement.style.setProperty('--copilot-w', state.copilotW + 'px');
    document.documentElement.style.setProperty('--timeline-h', state.timelineH + 'px');
    for (const tab of document.querySelectorAll('.tb-tab')) {
      tab.setAttribute('aria-current', tab.dataset.view === state.view ? 'page' : 'false');
    }
    const projects = state.overview?.projects || [];
    projectSelect.replaceChildren(
      el('option', { value: '', text: 'Select project…' }),
      ...projects.map(p => el('option', { value: p.id, text: p.name || p.id, selected: p.id === state.activeProjectId }))
    );
    const llm = state.providers?.slots?.find(s => s.id === 'llm');
    vaultStatus.textContent = 'Vault: ' + (state.providers?.secretBackend || '—');
    modelStatus.textContent = llm ? `${llm.provider} · ${state.activeSession?.model || llm.model || 'unset'}` : '—';
    const usage = state.activeSession?.usage;
    usageStatus.textContent = `${((usage?.inputTokens || 0) + (usage?.outputTokens || 0)).toLocaleString()} tok`;
    versionStatus.textContent = 'v' + (state.overview?.version || '1.0.0-alpha.1');
    if (state.doctor) {
      const ok = (state.doctor.checks || []).filter(c => c.available).length;
      const miss = (state.doctor.missing || []).length;
      engineStatus.textContent = miss ? `${ok} engines · ${miss} missing` : `${ok} engines ready`;
    }
  }

  async function bootstrap() {
    try {
      if (desktop?.getRuntimeConnection) {
        const info = await desktop.getRuntimeConnection();
        state.token = info.token;
      }
      if (!state.token) {
        connDot.className = 'dot';
        connLabel.textContent = 'Locked';
        authStatusBtn.hidden = false;
        if (!unlockDialog.open) unlockDialog.showModal();
        render();
        return;
      }
      await api('POST', '/api/auth/media-cookie').catch(() => {});
      const [overview, providers, models, templates, commands, sessionsRes] = await Promise.all([
        api('GET', '/api/overview'),
        api('GET', '/api/providers'),
        api('GET', '/api/models'),
        api('GET', '/api/templates'),
        api('GET', '/api/chat/commands'),
        api('GET', '/api/chat/sessions')
      ]);
      state.overview = overview;
      state.providers = providers;
      state.models = models;
      state.templates = templates.templates || [];
      state.commands = commands.commands || [];
      state.sessions = sessionsRes.sessions || [];
      connDot.className = 'dot ok';
      connLabel.textContent = 'Ready';
      authStatusBtn.hidden = true;

      npTemplate.replaceChildren(
        el('option', { value: 'blank', text: 'Blank 16:9 Canvas (1920×1080)' }),
        ...state.templates.map(t => el('option', { value: t.id, text: `${t.name} (${t.width}×${t.height})` }))
      );

      if (!state.activeSessionId && state.sessions.length) await selectSession(state.sessions[0].id, false);
      if (!state.activeProjectId && overview.projects?.length) await selectProject(overview.projects[0].id, false);

      syncChrome();
      render();
      api('GET', '/api/doctor').then(d => { state.doctor = d; syncChrome(); if (state.view === 'settings' && state.settingsTab === 'engines') render(); }).catch(() => {});
      api('GET', '/api/chat/models').then(r => { state.llmModels = r.models || []; }).catch(() => {});
    } catch (err) {
      connDot.className = 'dot err';
      connLabel.textContent = 'Error';
      if (!desktop) { sessionStorage.removeItem(TOKEN_KEY); state.token = ''; authStatusBtn.hidden = false; if (!unlockDialog.open) unlockDialog.showModal(); }
      toast(err.message, 'err');
      render();
    }
  }

  async function selectProject(projectId, rerender = true) {
    stopPlayback();
    state.playFrame = 0;
    if (!projectId) {
      state.activeProjectId = null; state.activeProject = null; state.activeArtifacts = [];
      state.activeQa = null; state.selectedMediaRel = null; state.selectedSceneIdx = 0;
      syncChrome(); if (rerender) render(); return;
    }
    const [full, arts] = await Promise.all([
      api('GET', '/api/projects/' + encodeURIComponent(projectId)),
      api('GET', '/api/projects/' + encodeURIComponent(projectId) + '/artifacts')
    ]);
    state.activeProjectId = projectId;
    state.activeProject = full.project;
    state.workbenchText = JSON.stringify(full.project, null, 2);
    state.workbenchOut = null;
    state.activeArtifacts = arts.artifacts || [];
    state.selectedSceneIdx = 0;
    const vid = state.activeArtifacts.find(a => a.kind === 'video');
    state.selectedMediaRel = vid ? vid.relPath : null;
    state.activeQa = null;
    syncChrome();
    if (rerender) render();
  }

  async function selectSession(sessionId, rerender = true) {
    if (!sessionId) { state.activeSessionId = null; state.activeSession = null; if (rerender) render(); return; }
    const data = await api('GET', '/api/chat/sessions/' + encodeURIComponent(sessionId));
    state.activeSessionId = sessionId;
    state.activeSession = data.session;
    if (data.session?.projectId && data.session.projectId !== state.activeProjectId) {
      await selectProject(data.session.projectId, false).catch(() => {});
    }
    syncChrome();
    if (rerender) render();
  }

  async function ensureSession() {
    if (state.activeSession) return state.activeSession;
    const res = await api('POST', '/api/chat/sessions', { projectId: state.activeProjectId || null, mode: 'build', permissionMode: 'ask' });
    state.activeSession = res.session;
    state.activeSessionId = res.session.id;
    state.sessions = (await api('GET', '/api/chat/sessions')).sessions || [];
    return res.session;
  }

  async function refreshSessions() {
    state.sessions = (await api('GET', '/api/chat/sessions')).sessions || [];
  }

  async function createNewChat() {
    const res = await api('POST', '/api/chat/sessions', {
      projectId: state.activeProjectId || null,
      mode: state.activeSession?.mode || 'build',
      permissionMode: state.activeSession?.permissionMode || 'ask'
    });
    state.activeSession = res.session;
    state.activeSessionId = res.session.id;
    state.view = 'studio';
    state.copilotOpen = true;
    await refreshSessions();
    syncChrome();
    render();
    document.getElementById('composer-input')?.focus();
  }

  async function handleSlash(raw) {
    const m = /^\/([a-z][a-z0-9-]{0,31})(?:\s+([\s\S]*))?$/.exec(raw.trim());
    if (!m) return false;
    const cmd = state.commands.find(c => c.name === m[1].toLowerCase());
    if (!cmd) return false;
    const arg = (m[2] || '').trim();
    if (cmd.kind === 'mode') {
      const s = await ensureSession();
      state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { mode: cmd.value })).session;
      toast(`Switched to ${cmd.value} mode.`, 'ok'); render(); return true;
    }
    if (cmd.kind === 'permission') {
      const s = await ensureSession();
      state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { permissionMode: cmd.value })).session;
      toast(`Permission set to ${cmd.value}.`, 'ok'); render(); return true;
    }
    if (cmd.kind === 'view') {
      state.view = 'settings';
      state.settingsTab = cmd.view === 'models' ? 'models' : 'llm';
      syncChrome(); render(); return true;
    }
    if (cmd.kind === 'action') {
      if (cmd.action === 'compact' && state.activeSession) {
        const res = await api('POST', '/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/compact');
        state.activeSession = res.session;
        toast(`Compacted (${res.before} → ${res.after} messages).`, 'ok'); render(); return true;
      }
      if (cmd.action === 'fork' && state.activeSession) {
        const res = await api('POST', '/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/fork', {});
        await refreshSessions(); state.activeSession = res.session; state.activeSessionId = res.session.id;
        toast('Session forked.', 'ok'); render(); return true;
      }
      if (cmd.action === 'doctor') {
        state.doctor = await api('GET', '/api/doctor');
        syncChrome();
        toast(`Engines ready: ${(state.doctor.checks || []).filter(c => c.available).map(c => c.name).join(', ')}`, state.doctor.missing?.length ? '' : 'ok');
        return true;
      }
      if (cmd.action === 'help') {
        toast(state.commands.map(c => '/' + c.name).join(' · '));
        return true;
      }
    }
    if (cmd.kind === 'prompt') { await sendMessage(cmd.template + arg); return true; }
    return false;
  }

  async function runStream(url, payload) {
    state.streaming = true; state.streamText = ''; state.streamReasoning = ''; state.streamTools = [];
    render(); scrollChatEnd();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || `HTTP ${res.status}`); }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let evt; try { evt = JSON.parse(line); } catch { continue; }
          if (evt.type === 'assistant_delta') { state.streamText += evt.delta || ''; updateStreamSlot(); }
          else if (evt.type === 'reasoning_delta') { state.streamReasoning += evt.delta || ''; updateStreamSlot(); }
          else if (evt.type === 'tool_running') { state.streamTools.push({ id: evt.toolCallId, name: evt.name, risk: evt.risk, status: 'running' }); updateStreamSlot(); }
          else if (evt.type === 'tool_result') {
            const t = state.streamTools.find(x => x.id === evt.toolCallId);
            if (t) { t.status = evt.denied ? 'denied' : (evt.ok ? 'ok' : 'error'); t.durationMs = evt.durationMs; }
            updateStreamSlot();
          } else if (evt.type === 'retry_scheduled') toast(`Retrying (${evt.attempt}/${evt.maxRetries}): ${evt.reason}`);
          else if (evt.type === 'error') toast(evt.error || 'Agent turn failed.', 'err');
          else if (evt.type === 'snapshot' && evt.session) { state.activeSession = evt.session; state.activeSessionId = evt.session.id; }
        }
      }
      await refreshSessions();
      if (state.activeProjectId) {
        const arts = await api('GET', '/api/projects/' + encodeURIComponent(state.activeProjectId) + '/artifacts').catch(() => null);
        if (arts) state.activeArtifacts = arts.artifacts || [];
      }
    } catch (err) { toast(err.message, 'err'); }
    finally {
      state.streaming = false; state.streamText = ''; state.streamReasoning = ''; state.streamTools = [];
      syncChrome(); render(); scrollChatEnd();
    }
  }

  async function sendMessage(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return;
    if (trimmed.startsWith('/') && !state.streaming && await handleSlash(trimmed)) return;
    const s = await ensureSession();
    if (state.streaming) {
      await api('POST', '/api/chat/sessions/' + encodeURIComponent(s.id) + '/steer', { text: trimmed, delivery: 'steer' });
      toast('Steering note queued for next step.', 'ok'); return;
    }
    const llm = state.providers?.slots?.find(x => x.id === 'llm');
    await runStream('/api/chat/sessions/' + encodeURIComponent(s.id) + '/message', {
      message: trimmed, mode: s.mode, permissionMode: s.permissionMode,
      projectId: state.activeProjectId || null, model: s.model || llm?.model || undefined
    });
  }

  async function approve(decision, allowScope = 'once', feedback = '') {
    const p = state.activeSession?.pendingApproval;
    if (!p) return;
    await runStream('/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/approve', {
      approvalId: p.approvalId, decision, allowScope, feedback, args: p.args
    });
  }

  function scrollChatEnd() {
    requestAnimationFrame(() => {
      const box = document.getElementById('copilot-scroll');
      if (box) box.scrollTop = box.scrollHeight;
    });
  }

  function updateStreamSlot() {
    const slot = document.getElementById('live-slot');
    if (slot) { slot.replaceChildren(buildLiveNode()); scrollChatEnd(); }
  }

  function buildLiveNode() {
    const kids = [el('div', { class: 'msg-ai-meta' }, [el('span', { class: 'dot ok' }), el('span', { text: 'Working…' })])];
    if (state.streamReasoning) kids.push(el('details', { class: 'reason-row', open: true }, [el('summary', { text: 'Thinking' }), el('div', { class: 'reason-body', text: state.streamReasoning })]));
    for (const t of state.streamTools) {
      kids.push(el('div', { class: 'tool-row' }, el('summary', {}, [
        el('div', { class: 'tool-row-left' }, [el('span', { class: 'dot ' + (t.status === 'ok' ? 'ok' : t.status === 'running' ? '' : 'err') }), el('span', { class: 'mono', text: t.name })]),
        el('span', { class: 'mono dim', text: t.status === 'running' ? 'running' : `${t.status}${t.durationMs ? ' · ' + t.durationMs + 'ms' : ''}` })
      ])));
    }
    if (state.streamText) { const p = el('div', { class: 'ai-prose' }); p.appendChild(renderMd(state.streamText)); kids.push(p); }
    return el('div', { class: 'msg-ai' }, kids);
  }

  function render() {
    if (!state.token) {
      root.replaceChildren(el('div', { class: 'page-scroll' }, el('div', { class: 'empty-state', text: 'Connect your local Motion Studio runtime to begin.' })));
      return;
    }
    if (state.view === 'studio') return renderStudio();
    if (state.view === 'projects') return renderProjects();
    if (state.view === 'workbench') return renderWorkbench();
    if (state.view === 'settings') return renderSettings();
  }

  // ---- Drag Resizers ----
  function attachColResizer(handle) {
    handle.addEventListener('pointerdown', e => {
      e.preventDefault();
      handle.classList.add('dragging');
      handle.setPointerCapture(e.pointerId);
      const startX = e.clientX, startW = state.copilotW;
      const move = ev => {
        state.copilotW = Math.max(300, Math.min(580, startW + (startX - ev.clientX)));
        document.documentElement.style.setProperty('--copilot-w', state.copilotW + 'px');
      };
      const up = () => {
        handle.classList.remove('dragging');
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  function attachRowResizer(handle) {
    handle.addEventListener('pointerdown', e => {
      e.preventDefault();
      handle.classList.add('dragging');
      handle.setPointerCapture(e.pointerId);
      const startY = e.clientY, startH = state.timelineH;
      const move = ev => {
        state.timelineH = Math.max(126, Math.min(400, startH + (startY - ev.clientY)));
        document.documentElement.style.setProperty('--timeline-h', state.timelineH + 'px');
        syncPlayheadUi();
      };
      const up = () => {
        handle.classList.remove('dragging');
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  // ---- VIEW 1: STUDIO (Left Rail + Hero Stage/Timeline + Right Copilot) ----
  function renderStudio() {
    const gridCls = 'studio-grid' + (state.railOpen ? '' : ' no-rail') + (state.copilotOpen ? '' : ' no-copilot');
    const grid = el('div', { class: gridCls });

    if (state.railOpen) grid.appendChild(buildRail());
    grid.appendChild(buildStageColumn());
    if (state.copilotOpen) {
      const colHandle = el('div', { class: 'resizer-v', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize Agent panel' });
      attachColResizer(colHandle);
      grid.append(colHandle, buildCopilot());
    }
    root.replaceChildren(grid);
    if (state.activeProject && !state.selectedMediaRel) {
      requestAnimationFrame(() => syncPlayheadUi());
    }
    scrollChatEnd();
  }

  function buildRail() {
    const q = state.railQuery.trim().toLowerCase();
    const sessions = state.sessions.filter(s => !q || (s.title || s.id).toLowerCase().includes(q));
    const projects = (state.overview?.projects || []).filter(p => !q || (p.name || p.id).toLowerCase().includes(q) || p.id.toLowerCase().includes(q));

    const searchIn = el('input', { type: 'search', class: 'rail-search', value: state.railQuery, placeholder: 'Filter chats & projects…', 'aria-label': 'Filter chats and projects' });
    searchIn.addEventListener('input', () => { state.railQuery = searchIn.value; renderStudio(); const elS = document.querySelector('.rail-search'); if (elS) { elS.focus(); elS.setSelectionRange(state.railQuery.length, state.railQuery.length); } });

    return el('aside', { class: 'rail', 'aria-label': 'Workspace explorer' }, [
      el('div', { class: 'rail-top' }, [
        searchIn,
        el('div', { class: 'rail-cta-row' }, [
          el('button', { type: 'button', class: 'btn small btn-new-chat', onclick: createNewChat }, [icon(I.plus, 12), 'New chat']),
          el('button', { type: 'button', class: 'btn small', title: 'New project', 'aria-label': 'New project', onclick: () => npDialog.showModal() }, [icon(I.plus, 12)])
        ])
      ]),
      el('div', { class: 'rail-scroll' }, [
        el('div', {}, [
          el('div', { class: 'rail-label' }, [el('span', { text: 'Chats' }), el('span', { class: 'num', text: String(sessions.length) })]),
          el('div', { class: 'rail-list' }, sessions.length ? sessions.map(s =>
            el('div', { class: 'rail-row', role: 'button', tabindex: '0', 'aria-current': String(s.id === state.activeSessionId), onclick: () => selectSession(s.id), onkeydown: e => { if (e.key === 'Enter') selectSession(s.id); } }, [
              el('span', { class: 'dot ' + (s.hasPendingApproval ? '' : 'muted') }),
              el('div', { class: 'rail-row-body' }, [
                el('div', { class: 'rail-row-title', text: s.title || s.id }),
                el('div', { class: 'rail-row-sub mono', text: `${s.mode} · ${s.messageCount}m` })
              ]),
              el('div', { class: 'rail-row-ops' }, [
                el('button', { type: 'button', class: 'mini-icon', title: 'Fork chat', onclick: async e => {
                  e.stopPropagation();
                  const f = await api('POST', '/api/chat/sessions/' + encodeURIComponent(s.id) + '/fork', {});
                  await refreshSessions(); await selectSession(f.session.id);
                } }, icon(I.fork, 11)),
                el('button', { type: 'button', class: 'mini-icon', title: 'Delete chat', onclick: async e => {
                  e.stopPropagation();
                  await api('DELETE', '/api/chat/sessions/' + encodeURIComponent(s.id));
                  await refreshSessions();
                  if (state.activeSessionId === s.id) {
                    state.activeSessionId = state.sessions[0]?.id || null;
                    state.activeSession = state.activeSessionId ? (await api('GET', '/api/chat/sessions/' + encodeURIComponent(state.activeSessionId))).session : null;
                  }
                  render();
                } }, icon(I.trash, 11))
              ])
            ])
          ) : el('div', { class: 'dim', style: 'padding:4px 8px;font-size:11.5px', text: 'Start a chat to direct scenes or run QA.' }))
        ]),
        el('div', {}, [
          el('div', { class: 'rail-label' }, [el('span', { text: 'Projects' }), el('span', { class: 'num', text: String(projects.length) })]),
          el('div', { class: 'rail-list' }, projects.map(p => {
            const bg = p.brandColors?.background || '#16161a';
            const acc = p.brandColors?.accent || p.brandColors?.primary || '#38bdf8';
            return el('button', { type: 'button', class: 'rail-row', 'aria-current': String(p.id === state.activeProjectId), onclick: () => selectProject(p.id) }, [
              el('span', { class: 'proj-swatch', style: `background:${bg}` }, el('span', { class: 'proj-swatch-bar', style: `background:${acc}` })),
              el('div', { class: 'rail-row-body' }, [
                el('div', { class: 'rail-row-title', text: p.name || p.id }),
                el('div', { class: 'rail-row-sub mono num', text: `${p.sceneCount} ${p.sceneCount === 1 ? 'scene' : 'scenes'} · ${p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—'}` })
              ]),
              p.deliveryStatus === 'accepted' ? el('span', { class: 'dot ok', title: 'Delivery accepted' }) : null
            ]);
          }))
        ])
      ])
    ]);
  }

  function buildStageColumn() {
    const col = el('section', { class: 'stage-col', 'aria-label': 'Preview stage and timeline' });
    const proj = state.activeProject;
    const viewport = el('div', { class: 'stage-viewport' });

    if (!proj) {
      viewport.appendChild(el('div', { class: 'stage-empty' }, [
        el('h2', { text: 'Open or create a project' }),
        el('p', { text: 'Select a project from the sidebar or start from a validated starter template to preview frames and direct your agent.' }),
        el('button', { type: 'button', class: 'btn btn-primary', onclick: () => npDialog.showModal() }, [icon(I.plus, 13), 'Create project'])
      ]));
      col.appendChild(viewport);
      return col;
    }

    const meta = projectMeta(proj);
    const media = state.activeArtifacts.find(a => a.relPath === state.selectedMediaRel);
    const monitor = el('div', { class: 'stage-monitor' });

    if (media?.kind === 'video') {
      const video = el('video', { id: 'stage-video', src: media.url, controls: true, preload: 'metadata' });
      video.addEventListener('play', () => { state.playing = true; syncPlayBtn(); });
      video.addEventListener('pause', () => { state.playing = false; syncPlayBtn(); });
      video.addEventListener('timeupdate', () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          state.playFrame = (video.currentTime / video.duration) * meta.totalFrames;
          const tc = document.getElementById('tr-tc-now');
          if (tc) tc.textContent = fmtTc(state.playFrame, meta.fpsNum, meta.fpsDen);
          const needle = document.getElementById('tl-playhead-needle');
          if (needle) needle.style.left = `${(video.currentTime / video.duration) * 100}%`;
        }
      });
      monitor.appendChild(video);
      monitor.style.aspectRatio = `${meta.w} / ${meta.h}`;
      monitor.style.width = 'min(100%, 820px)';
    } else if (media?.kind === 'image') {
      monitor.appendChild(el('img', { src: media.url, alt: media.name }));
      monitor.style.aspectRatio = `${meta.w} / ${meta.h}`;
    } else {
      const canvas = el('canvas', { id: 'stage-canvas', 'aria-label': `Live preview of ${proj.project?.name || state.activeProjectId}` });
      monitor.appendChild(canvas);
      monitor.appendChild(el('span', { class: 'stage-chip-top', text: `IR PREVIEW · ${meta.w}×${meta.h}` }));
    }

    if (state.safeGuides) {
      monitor.appendChild(el('div', { class: 'stage-safe-overlay' }, [
        el('div', { class: 'safe-action' }),
        el('div', { class: 'safe-title' })
      ]));
    }
    viewport.appendChild(monitor);

    // Transport bar
    const scrub = el('input', { id: 'tr-scrub', type: 'range', class: 'scrub-slider', min: 0, max: Math.max(1, meta.totalFrames), value: Math.round(state.playFrame), 'aria-label': 'Frame scrubber', style: 'flex:1;max-width:340px' });
    scrub.addEventListener('input', () => {
      state.playFrame = Number(scrub.value);
      const vid = document.getElementById('stage-video');
      if (vid && Number.isFinite(vid.duration) && vid.duration > 0) vid.currentTime = (state.playFrame / Math.max(1, meta.totalFrames)) * vid.duration;
      syncPlayheadUi();
    });

    const transport = el('div', { class: 'transport-bar' }, [
      el('div', { class: 'tr-left' }, [
        el('button', { type: 'button', class: 'tb-icon-btn', title: 'Jump to start', onclick: () => { state.playFrame = 0; syncPlayheadUi(); } }, icon(I.prev, 13)),
        el('button', { type: 'button', id: 'tr-play-btn', class: 'tr-play', title: 'Play / Pause (Space)', onclick: togglePlayback }, icon(state.playing ? I.pause : I.play, 13)),
        el('button', { type: 'button', class: 'tb-icon-btn', title: 'Jump to end', onclick: () => { state.playFrame = Math.max(0, meta.totalFrames - 1); syncPlayheadUi(); } }, icon(I.next, 13)),
        el('div', { class: 'tr-tc' }, [el('strong', { id: 'tr-tc-now', text: fmtTc(state.playFrame, meta.fpsNum, meta.fpsDen) }), el('span', { text: ' / ' + fmtTc(meta.totalFrames, meta.fpsNum, meta.fpsDen) })])
      ]),
      scrub,
      el('div', { class: 'tr-right' }, [
        el('span', { class: 'mono dim', text: `${meta.w}×${meta.h} · ${Math.round(meta.fps)}fps` }),
        el('button', { type: 'button', class: 'toggle-chip', 'aria-pressed': String(state.safeGuides), text: 'Guides', onclick: () => { state.safeGuides = !state.safeGuides; render(); } }),
        media ? el('button', { type: 'button', class: 'toggle-chip', text: 'IR Preview', onclick: () => { state.selectedMediaRel = null; render(); } }) : null
      ])
    ]);

    const rowHandle = el('div', { class: 'resizer-h', role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize timeline' });
    attachRowResizer(rowHandle);

    col.append(viewport, transport, rowHandle, buildTimelineDock(proj, meta));
    return col;
  }

  function buildTimelineDock(proj, meta) {
    const dock = el('div', { class: 'timeline-dock' });
    const tabs = el('div', { class: 'dock-tabs' }, [
      el('div', { class: 'dock-tab-list', role: 'tablist', 'aria-label': 'Project dock' }, [
        ['timeline', 'Timeline'],
        ['scene', 'Scene Details'],
        ['files', `Files (${state.activeArtifacts.length})`],
        ['qa', state.activeQa ? `QA (${(state.activeQa.qa?.defects || []).length})` : 'QA']
      ].map(([id, label]) => el('button', { type: 'button', role: 'tab', class: 'dock-tab', 'aria-selected': String(state.dockTab === id), text: label, onclick: () => { state.dockTab = id; render(); } }))),
      el('button', { type: 'button', class: 'btn-ghost', style: 'font-size:11.5px;padding:3px 8px;border-radius:4px', text: 'Edit IR', onclick: () => { state.view = 'workbench'; syncChrome(); render(); } })
    ]);

    const body = el('div', { class: 'dock-body' });
    const scenes = meta.scenes;
    const activeScene = scenes[state.selectedSceneIdx] || scenes[0];

    if (state.dockTab === 'timeline') {
      const totalSec = meta.totalFrames / Math.max(1, meta.fps);
      const ticks = [];
      for (let i = 0; i <= 4; i++) ticks.push(el('span', { text: `${((totalSec * i) / 4).toFixed(1)}s` }));

      const sceneRow = el('div', { class: 'tl-track-row' }, [
        el('span', { class: 'tl-track-name', text: 'V1 Scenes' }),
        el('div', { class: 'tl-lane' }, [
          el('div', { class: 'tl-playhead', id: 'tl-playhead-needle', style: `left:${(state.playFrame / Math.max(1, meta.totalFrames)) * 100}%` }),
          ...scenes.map((sc, idx) => {
            const flex = Math.max(1, Number(sc.durationFrames) || 30);
            const hint = (sc.layers || []).find(l => l?.engineHint)?.engineHint;
            return el('button', {
              type: 'button', class: 'tl-clip', style: `flex:${flex}`,
              'aria-pressed': String(idx === state.selectedSceneIdx),
              onclick: () => {
                state.selectedSceneIdx = idx;
                let start = 0;
                for (let k = 0; k < idx; k++) start += Number(scenes[k].durationFrames) || 0;
                state.playFrame = Number.isFinite(sc.startFrame) ? sc.startFrame : start;
                render();
              }
            }, [el('span', { style: 'overflow:hidden;text-overflow:ellipsis', text: sc.name || sc.id }), hint ? el('span', { class: 'tl-clip-tag', text: engineShort(hint) }) : null]);
          })
        ])
      ]);

      const layerRow = el('div', { class: 'tl-track-row' }, [
        el('span', { class: 'tl-track-name', text: activeScene ? `Layers (${(activeScene.layers || []).length})` : 'Layers' }),
        el('div', { class: 'tl-lane mini' }, (activeScene?.layers || []).map(l => {
          const kind = l?.kind || l?.type || 'layer';
          return el('span', { class: 'tl-layer-bar kind-' + kind, title: `${l?.id || kind} · ${l?.engineHint || 'auto'}`, text: `${kind}${l?.engineHint ? ' · ' + engineShort(l.engineHint) : ''}` });
        }))
      ]);

      body.appendChild(el('div', { class: 'tl-wrap' }, [el('div', { class: 'tl-ruler' }, ticks), sceneRow, layerRow]));
    } else if (state.dockTab === 'scene') {
      if (!activeScene) body.appendChild(el('div', { class: 'empty-state', text: 'No scenes defined.' }));
      else {
        body.appendChild(el('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap' }, [
          el('div', {}, [
            el('div', { style: 'font-weight:600;font-size:13.5px', text: activeScene.name || activeScene.id }),
            el('div', { class: 'muted', style: 'margin-top:2px;max-width:60ch', text: activeScene.intent || 'No intent specified.' }),
            el('div', { class: 'dim mono', style: 'margin-top:6px', text: `id: ${activeScene.id} · ${activeScene.durationFrames || 0} frames · ${(activeScene.layers || []).length} layers` })
          ]),
          el('button', { type: 'button', class: 'btn small', text: 'Ask Agent to refine scene', onclick: () => { state.copilotOpen = true; sendMessage(`Inspect scene "${activeScene.id}" in project "${state.activeProjectId}" and propose concrete motion/layout improvements.`); } })
        ]));
      }
    } else if (state.dockTab === 'files') {
      if (!state.activeArtifacts.length) body.appendChild(el('div', { class: 'empty-state', text: 'No rendered files or deliverables yet. Ask the agent to render or run produce.' }));
      else {
        body.appendChild(el('div', { class: 'inspector-grid' }, state.activeArtifacts.map(a =>
          el('div', { class: 'flat-row' }, [
            el('div', { style: 'min-inline-size:0;flex:1' }, [
              el('div', { class: 'rail-row-title mono', text: a.name }),
              el('div', { class: 'rail-row-sub mono', text: `${a.kind} · ${formatBytes(a.sizeBytes)}` })
            ]),
            (a.kind === 'video' || a.kind === 'image')
              ? el('button', { type: 'button', class: 'btn small', text: 'Preview', onclick: () => { state.selectedMediaRel = a.relPath; render(); } })
              : el('a', { href: a.url, target: '_blank', rel: 'noreferrer', class: 'mono', style: 'font-size:11px', text: 'Open' })
          ])
        )));
      }
    } else if (state.dockTab === 'qa') {
      const topRow = el('div', { style: 'display:flex;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap' }, [
        el('button', { type: 'button', class: 'btn small btn-primary', text: 'Run QA check', onclick: async () => {
          try { state.activeQa = await api('POST', '/api/qa', { project: proj }); render(); }
          catch (err) { toast(err.message, 'err'); }
        } }),
        state.activeQa ? el('span', { class: 'tag ' + (state.activeQa.validation?.valid ? 'ok' : 'err'), text: state.activeQa.validation?.valid ? 'IR valid' : 'IR invalid' }) : null
      ]);
      body.appendChild(topRow);
      if (state.activeQa) {
        const defects = state.activeQa.qa?.defects || [];
        if (!defects.length) body.appendChild(el('div', { class: 'dim', text: 'Zero defects reported by deterministic QA.' }));
        else {
          body.appendChild(el('div', { style: 'display:flex;flex-direction:column;gap:6px' }, defects.slice(0, 12).map(d =>
            el('div', { class: 'flat-row' }, [
              el('div', {}, [el('strong', { style: 'font-size:12px', text: d.code || d.type || 'Defect' }), el('div', { class: 'dim', style: 'font-size:11.5px', text: d.message || '' })]),
              el('span', { class: 'tag ' + (d.severity === 'high' ? 'err' : 'warn'), text: d.severity || 'warn' })
            ])
          )));
        }
      }
    }
    dock.append(tabs, body);
    return dock;
  }

  function buildCopilot() {
    const s = state.activeSession;
    const head = el('div', { class: 'copilot-head' }, [
      el('h2', { class: 'copilot-title', text: s ? s.title : 'Agent' }),
      el('div', { class: 'copilot-actions' }, [
        s?.sessionPermissions?.length ? el('span', { class: 'tag ok', text: `${s.sessionPermissions.length} grants` }) : null,
        s ? el('button', { type: 'button', class: 'mini-icon', title: 'Fork session', onclick: () => handleSlash('/fork') }, icon(I.fork, 12)) : null,
        el('button', { type: 'button', class: 'mini-icon', title: 'New chat', onclick: createNewChat }, icon(I.plus, 13))
      ])
    ]);

    const stream = el('div', { class: 'copilot-stream', id: 'copilot-scroll' });
    const msgs = s?.messages || [];
    if (!msgs.length && !state.streaming) {
      stream.appendChild(el('div', { class: 'chat-empty' }, [
        el('h2', { text: 'What are we making?' }),
        el('p', { text: 'Direct Motion Studio using your own harness — inspect IR, route Craft engines, generate narration, and approve edits with SHA-256 checks.' }),
        el('div', { class: 'starter-list' }, [
          ['Audit active project QA & defects', '/qa'],
          ['Explain engine routing per scene', '/route'],
          ['Search EffectCraft glow & blur effects', '/effects glow'],
          ['Check installed engines & readiness', '/doctor']
        ].map(([label, cmd]) => el('button', { type: 'button', class: 'starter-row', onclick: () => sendMessage(cmd) }, [el('span', { text: label }), icon(I.arrowRight, 13)])))
      ]));
    } else {
      const toolMap = new Map();
      for (const m of msgs) if (m.role === 'tool' && m.toolCallId) toolMap.set(m.toolCallId, m);
      for (const m of msgs) {
        if (m.role === 'user') stream.appendChild(el('div', { class: 'msg-user', text: m.content || '' }));
        else if (m.role === 'assistant') {
          const kids = [el('div', { class: 'msg-ai-meta' }, [el('span', { style: 'font-weight:500;color:var(--text-2)', text: 'Motion Studio' }), m.createdAt ? el('span', { class: 'mono', text: new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }) : null])];
          if (m.reasoning) kids.push(el('details', { class: 'reason-row' }, [el('summary', { text: 'Reasoning' }), el('div', { class: 'reason-body', text: m.reasoning })]));
          if (m.content) { const p = el('div', { class: 'ai-prose' }); p.appendChild(renderMd(m.content)); kids.push(p); }
          for (const tc of m.toolCalls || []) {
            const tr = toolMap.get(tc.id);
            const meta = tr?.meta || {};
            const st = !tr ? 'pending' : (meta.denied ? 'denied' : meta.ok === false ? 'error' : 'ok');
            kids.push(el('details', { class: 'tool-row' }, [
              el('summary', {}, [
                el('div', { class: 'tool-row-left' }, [el('span', { class: 'dot ' + (st === 'ok' ? 'ok' : st === 'pending' ? '' : 'err') }), el('span', { class: 'mono', text: tc.name })]),
                el('span', { class: 'mono dim', text: meta.durationMs ? `${meta.durationMs}ms` : st })
              ]),
              el('div', { class: 'tool-row-body', text: 'ARGS\n' + JSON.stringify(tc.args ?? {}, null, 2) + (tr ? '\n\nRESULT\n' + tr.content : '') })
            ]));
          }
          stream.appendChild(el('div', { class: 'msg-ai' }, kids));
        }
      }
    }

    if (s?.pendingApproval && !state.streaming) {
      const p = s.pendingApproval;
      const fb = el('input', { type: 'text', placeholder: 'Guidance if denying…', 'aria-label': 'Denial guidance' });
      stream.appendChild(el('div', { class: 'approval-card', role: 'region', 'aria-label': 'Tool approval' }, [
        el('div', { class: 'approval-head' }, [el('span', { style: 'display:flex;align-items:center;gap:6px' }, [icon(I.shield, 13), p.toolName]), el('span', { class: 'tag warn', text: p.risk })]),
        el('pre', { class: 'approval-pre', text: JSON.stringify(p.args ?? {}, null, 2) }),
        el('div', { class: 'approval-hash', text: 'sha256: ' + (p.argumentsSha256 || '') }),
        el('div', { class: 'approval-btns' }, [
          el('button', { type: 'button', class: 'btn small btn-primary', text: 'Allow', onclick: () => approve('allow', 'once') }),
          p.canAllowSession ? el('button', { type: 'button', class: 'btn small btn-ok', text: 'Allow session', onclick: () => approve('allow', 'session') }) : null,
          fb,
          el('button', { type: 'button', class: 'btn small btn-danger', text: 'Deny', onclick: () => approve('deny', 'once', fb.value) })
        ])
      ]));
    }
    if (state.streaming) stream.appendChild(el('div', { id: 'live-slot' }, buildLiveNode()));

    // Floating Composer
    const slashPop = el('div', { class: 'slash-pop', role: 'listbox', hidden: true });
    const ta = el('textarea', { id: 'composer-input', rows: 2, placeholder: state.streaming ? 'Steer the next step…' : 'Ask Motion Studio or type /…', 'aria-label': 'Message to Motion Studio Agent' });
    const form = el('form', { class: 'composer' });

    ta.addEventListener('input', () => {
      const v = ta.value;
      if (v.startsWith('/') && !v.includes(' ')) {
        const q = v.slice(1).toLowerCase();
        const matches = state.commands.filter(c => c.name.startsWith(q));
        if (matches.length) {
          slashPop.hidden = false;
          slashPop.replaceChildren(...matches.map((c, idx) =>
            el('button', { type: 'button', class: 'slash-opt', 'aria-selected': String(idx === 0), onclick: () => { ta.value = '/' + c.name + (c.name === 'effects' ? ' ' : ''); slashPop.hidden = true; ta.focus(); } }, [
              el('span', { class: 'mono', style: 'color:var(--text)', text: '/' + c.name }),
              el('span', { class: 'dim', text: c.description })
            ])
          ));
          return;
        }
      }
      slashPop.hidden = true;
    });
    ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (e.isComposing || e.keyCode === 229) return;
        form.requestSubmit();
      }
    });
    form.addEventListener('submit', e => {
      e.preventDefault();
      const v = ta.value;
      if (!v.trim()) return;
      ta.value = ''; slashPop.hidden = true;
      sendMessage(v);
    });

    const curMode = s?.mode || 'build';
    const curPerm = s?.permissionMode || 'ask';
    const llmSlot = state.providers?.slots?.find(x => x.id === 'llm');
    const modelOpts = state.llmModels.length ? state.llmModels : (llmSlot?.model ? [{ id: llmSlot.model, label: llmSlot.model }] : []);
    const activeMod = s?.model || llmSlot?.model || '';

    form.append(
      el('label', { for: 'composer-input', class: 'visually-hidden', text: 'Message' }),
      ta,
      el('div', { class: 'composer-bar' }, [
        el('div', { class: 'composer-chips' }, [
          el('div', { class: 'pill-toggle', role: 'group', 'aria-label': 'Agent mode' }, ['build', 'plan'].map(m =>
            el('button', { type: 'button', 'aria-pressed': String(curMode === m), text: m === 'build' ? 'Build' : 'Plan', onclick: async () => {
              const ss = await ensureSession();
              state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { mode: m })).session;
              render();
            } })
          )),
          el('div', { class: 'pill-toggle', role: 'group', 'aria-label': 'Approval mode' }, [['ask', 'Ask'], ['allow-workspace', 'Auto']].map(([v, lbl]) =>
            el('button', { type: 'button', 'aria-pressed': String(curPerm === v), text: lbl, onclick: async () => {
              const ss = await ensureSession();
              state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { permissionMode: v })).session;
              render();
            } })
          )),
          modelOpts.length ? el('select', { class: 'composer-model', 'aria-label': 'Model', onchange: async e => {
            const ss = await ensureSession();
            state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { model: e.target.value })).session;
            syncChrome();
          } }, modelOpts.map(m => el('option', { value: m.id, text: m.label || m.id, selected: m.id === activeMod }))) : null
        ]),
        state.streaming
          ? el('button', { type: 'button', class: 'send-circle stop', title: 'Stop', onclick: () => state.activeSessionId && api('POST', '/api/chat/sessions/' + encodeURIComponent(state.activeSessionId) + '/cancel').catch(() => {}) }, icon(I.stop, 12))
          : el('button', { type: 'submit', class: 'send-circle', title: 'Send message' }, icon(I.arrowUp, 14))
      ])
    );

    const area = el('div', { class: 'composer-area' }, [
      slashPop, form,
      el('div', { class: 'composer-foot' }, [
        el('span', { text: '/ commands · Shift+Enter newline' }),
        el('span', { class: 'mono', text: state.activeProjectId ? '@' + state.activeProjectId : '' })
      ])
    ]);

    return el('aside', { class: 'copilot', 'aria-label': 'Motion Studio Agent' }, [head, stream, area]);
  }

  // ---- VIEW 2: PROJECTS GALLERY / LIST ----
  function renderProjects() {
    const q = state.projectQuery.trim().toLowerCase();
    const list = (state.overview?.projects || []).filter(p => !q || (p.name || p.id).toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
    const searchIn = el('input', { type: 'search', value: state.projectQuery, placeholder: 'Search projects…', 'aria-label': 'Search projects', style: 'width:220px;height:30px' });
    searchIn.addEventListener('input', () => { state.projectQuery = searchIn.value; renderProjects(); const x = document.querySelector('.page-head input[type="search"]'); if (x) { x.focus(); x.setSelectionRange(state.projectQuery.length, state.projectQuery.length); } });

    const wrap = el('div', { class: 'page-wrap' }, [
      el('div', { class: 'page-head' }, [
        el('div', {}, [el('h1', { class: 'page-title', text: 'Projects' }), el('p', { class: 'page-sub', text: `${(state.overview?.projects || []).length} local productions under projects/` })]),
        el('div', { class: 'toolbar-row' }, [
          searchIn,
          el('div', { class: 'pill-toggle', role: 'group', 'aria-label': 'Layout' }, [
            el('button', { type: 'button', 'aria-pressed': String(state.projectLayout === 'grid'), title: 'Grid view', onclick: () => { state.projectLayout = 'grid'; renderProjects(); } }, icon(I.grid, 13)),
            el('button', { type: 'button', 'aria-pressed': String(state.projectLayout === 'table'), title: 'List view', onclick: () => { state.projectLayout = 'table'; renderProjects(); } }, icon(I.list, 13))
          ]),
          el('button', { type: 'button', class: 'btn btn-primary', onclick: () => npDialog.showModal() }, [icon(I.plus, 13), 'New project'])
        ])
      ])
    ]);

    if (!list.length) {
      wrap.appendChild(el('div', { class: 'empty-state', text: 'No matching projects found.' }));
    } else if (state.projectLayout === 'grid') {
      wrap.appendChild(el('div', { class: 'proj-grid' }, list.map(p => {
        const bg = p.brandColors?.background || '#121216';
        const fg = p.brandColors?.text || '#f4f4f5';
        const acc = p.brandColors?.accent || p.brandColors?.primary || '#38bdf8';
        return el('article', { class: 'proj-card' }, [
          el('div', { class: 'proj-thumb', style: `background:radial-gradient(circle at 50% 40%, ${acc}22, transparent 70%), ${bg}`, onclick: async () => { await selectProject(p.id, false); state.view = 'studio'; syncChrome(); render(); } }, [
            el('span', { class: 'proj-thumb-pill', text: `${p.width || 1920}×${p.height || 1080}` }),
            el('div', { class: 'proj-thumb-title', style: `color:${fg}`, text: p.previewTitle || p.name || p.id }),
            el('div', { class: 'proj-thumb-accent', style: `background:${acc}` })
          ]),
          el('div', { class: 'proj-card-body' }, [
            el('div', { class: 'proj-card-title', text: p.name || p.id }),
            el('div', { class: 'proj-card-meta' }, [
              el('span', { class: 'mono num', text: `${p.sceneCount} ${p.sceneCount === 1 ? 'scene' : 'scenes'} · ${p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—'}` }),
              p.deliveryStatus === 'accepted' ? el('span', { class: 'tag ok', text: 'accepted' }) : el('span', { class: 'tag', text: 'draft' })
            ]),
            el('div', { class: 'proj-card-ops' }, [
              el('button', { type: 'button', class: 'btn small', style: 'flex:1', text: 'Open', onclick: async () => { await selectProject(p.id, false); state.view = 'studio'; syncChrome(); render(); } }),
              el('button', { type: 'button', class: 'btn small btn-ghost', text: 'IR', onclick: async () => { await selectProject(p.id, false); state.view = 'workbench'; syncChrome(); render(); } })
            ])
          ])
        ]);
      })));
    } else {
      wrap.appendChild(el('div', { class: 'data-table-wrap' }, el('table', {}, [
        el('thead', {}, el('tr', {}, ['Project', 'Canvas', 'Scenes', 'Duration', 'Status', ''].map(h => el('th', { text: h })))),
        el('tbody', {}, list.map(p => el('tr', {}, [
          el('td', {}, [el('div', { style: 'font-weight:500', text: p.name || p.id }), el('div', { class: 'mono dim', text: p.id })]),
          el('td', { class: 'mono num', text: `${p.width || 1920}×${p.height || 1080}` }),
          el('td', { class: 'num', text: String(p.sceneCount ?? 0) }),
          el('td', { class: 'num mono', text: p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—' }),
          el('td', {}, el('span', { class: 'tag ' + (p.deliveryStatus === 'accepted' ? 'ok' : ''), text: p.deliveryStatus || 'draft' })),
          el('td', { style: 'text-align:right' }, el('button', { type: 'button', class: 'btn small', text: 'Open', onclick: async () => { await selectProject(p.id, false); state.view = 'studio'; syncChrome(); render(); } }))
        ])))
      ])));
    }
    root.replaceChildren(el('div', { class: 'page-scroll' }, wrap));
  }

  // ---- VIEW 3: IR WORKBENCH ----
  function renderWorkbench() {
    const editor = el('textarea', { class: 'ir-editor', 'aria-label': 'Canonical Video IR JSON' });
    editor.value = state.workbenchText || '{\n  "schemaVersion": "1.0.0"\n}';
    editor.addEventListener('input', () => { state.workbenchText = editor.value; });

    const runAction = async (endpoint, tab, label) => {
      try {
        const project = JSON.parse(editor.value);
        state.workbenchOut = await api('POST', endpoint, { project });
        state.irTab = tab; toast(`${label} complete.`, 'ok'); renderWorkbench();
      } catch (err) { toast(err.message, 'err'); }
    };

    const left = el('div', { class: 'ir-pane' }, [
      el('div', { class: 'ir-bar' }, [
        el('span', { class: 'mono', text: state.activeProjectId ? `${state.activeProjectId}/project.json` : 'Unlinked IR document' }),
        el('button', { type: 'button', class: 'btn small btn-primary', text: 'Save IR', onclick: async () => {
          if (!state.activeProjectId) return toast('Select an active project first.', 'err');
          try {
            const project = JSON.parse(editor.value);
            state.workbenchOut = await api('PUT', '/api/projects/' + encodeURIComponent(state.activeProjectId), { project });
            state.activeProject = project; toast('Saved project.json.', 'ok'); renderWorkbench();
          } catch (err) { toast(err.message, 'err'); }
        } })
      ]),
      editor
    ]);

    const right = el('div', { class: 'ir-pane' }, [
      el('div', { class: 'ir-bar' }, [
        el('div', { class: 'dock-tab-list' }, [
          el('button', { type: 'button', class: 'btn small btn-ghost', text: 'Validate', onclick: () => runAction('/api/validate', 'validate', 'Validation') }),
          el('button', { type: 'button', class: 'btn small btn-ghost', text: 'Route scenes', onclick: () => runAction('/api/route', 'route', 'Routing') }),
          el('button', { type: 'button', class: 'btn small btn-ghost', text: 'Run QA', onclick: () => runAction('/api/qa', 'qa', 'QA') })
        ]),
        state.workbenchOut?.valid === true || state.workbenchOut?.validation?.valid === true ? el('span', { class: 'tag ok', text: 'Valid' }) : null
      ]),
      el('pre', { class: 'ir-output', text: state.workbenchOut ? JSON.stringify(state.workbenchOut, null, 2) : 'Run Validate, Route scenes, or Run QA to inspect structured results here.' })
    ]);

    root.replaceChildren(el('div', { class: 'ir-layout' }, [left, right]));
  }

  // ---- VIEW 4: UNIFIED MASTER-DETAIL SETTINGS ----
  function renderSettings() {
    const slots = state.providers?.slots || [];
    const nav = el('nav', { class: 'settings-nav', 'aria-label': 'Settings categories' }, [
      el('div', {}, [
        el('div', { class: 'settings-group-label', text: 'Providers & APIs' }),
        ...slots.map(s => el('button', { type: 'button', class: 'settings-nav-item', 'aria-current': String(state.settingsTab === s.id), onclick: () => { state.settingsTab = s.id; renderSettings(); } }, [
          el('span', { text: s.label.replace(' / Stock', '').replace(', Chat & Agent Harness', ' & Chat') }),
          el('span', { class: 'dot ' + ((s.hasApiKey || s.hasAuthToken) ? 'ok' : 'muted') })
        ]))
      ]),
      el('div', {}, [
        el('div', { class: 'settings-group-label', text: 'System' }),
        el('button', { type: 'button', class: 'settings-nav-item', 'aria-current': String(state.settingsTab === 'models'), onclick: () => { state.settingsTab = 'models'; renderSettings(); } }, [el('span', { text: 'Audio & Music Models' }), el('span', { class: 'dim mono', text: String((state.models?.models || []).length) })]),
        el('button', { type: 'button', class: 'settings-nav-item', 'aria-current': String(state.settingsTab === 'engines'), onclick: () => { state.settingsTab = 'engines'; renderSettings(); } }, [el('span', { text: 'Engines & Diagnostics' }), el('span', { class: 'dot ' + (state.doctor?.missing?.length ? '' : 'ok') })])
      ])
    ]);

    const detail = el('div', { class: 'settings-detail' });
    if (state.settingsTab === 'models') detail.appendChild(buildModelsPane());
    else if (state.settingsTab === 'engines') detail.appendChild(buildEnginesPane());
    else {
      const slot = slots.find(s => s.id === state.settingsTab) || slots[0];
      if (slot) detail.appendChild(buildSlotPane(slot));
    }
    root.replaceChildren(el('div', { class: 'settings-layout' }, [nav, detail]));
  }

  function buildSlotPane(slot) {
    const providerSel = el('select', {}, slot.providers.map(p => el('option', { value: p, text: p, selected: p === slot.provider })));
    const authSel = el('select', {}, ['auto', 'api-key', 'bearer', 'none'].map(m => el('option', { value: m, text: m, selected: m === slot.authMode })));
    const baseIn = el('input', { type: 'url', class: 'mono', value: slot.baseUrl || '', placeholder: 'https://...' });
    const modelIn = el('input', { type: 'text', class: 'mono', value: slot.model || '', placeholder: 'Model ID' });
    const keyIn = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasApiKey ? 'Stored — enter to replace' : 'Paste API key' });
    const tokIn = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasAuthToken ? 'Stored — enter to replace' : 'Paste bearer token' });
    const grid = el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Provider' }), providerSel]),
      el('div', { class: 'field' }, [el('label', { text: 'Auth mode' }), authSel]),
      el('div', { class: 'field full' }, [el('label', { text: 'Base URL (HTTPS or loopback)' }), baseIn]),
      el('div', { class: 'field full' }, [el('label', { text: 'Default model' }), modelIn]),
      el('div', { class: 'field' }, [el('label', {}, ['API Key', el('span', { class: 'mono dim', text: slot.apiKeySecretName })]), keyIn]),
      el('div', { class: 'field' }, [el('label', {}, ['Bearer Token', el('span', { class: 'mono dim', text: slot.authTokenSecretName })]), tokIn])
    ]);
    let trSel, mcpUrl, mcpTool, voiceIn, optIn;
    if (slot.supportsTransport) {
      trSel = el('select', {}, ['api', 'mcp'].map(t => el('option', { value: t, text: t, selected: t === slot.transport })));
      mcpUrl = el('input', { type: 'url', class: 'mono', value: slot.mcpUrl || '', placeholder: 'https://mcp.example.com/mcp' });
      mcpTool = el('input', { type: 'text', class: 'mono', value: slot.mcpTool || 'text_to_speech' });
      grid.append(
        el('div', { class: 'field' }, [el('label', { text: 'Transport' }), trSel]),
        el('div', { class: 'field' }, [el('label', { text: 'MCP Tool Name' }), mcpTool]),
        el('div', { class: 'field full' }, [el('label', { text: 'MCP Server URL' }), mcpUrl])
      );
    }
    if (slot.supportsVoice) {
      voiceIn = el('input', { type: 'text', class: 'mono', value: slot.voiceId || '', placeholder: 'Default voice ID (optional)' });
      grid.appendChild(el('div', { class: 'field full' }, [el('label', { text: 'Voice ID' }), voiceIn]));
    }
    if (slot.supportsOptIn) optIn = el('input', { type: 'checkbox', checked: Boolean(slot.enabled) });
    const hasVault = (slot.apiKeySource && slot.apiKeySource !== 'env') || (slot.authTokenSource && slot.authTokenSource !== 'env');

    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: slot.label }), el('p', { text: slot.description })]),
        el('div', { style: 'display:flex;gap:6px' }, [
          el('span', { class: 'tag ' + (slot.hasApiKey ? 'ok' : ''), text: 'Key: ' + (slot.hasApiKey ? slot.apiKeySource : 'unset') }),
          el('span', { class: 'tag ' + (slot.hasAuthToken ? 'ok' : ''), text: 'Bearer: ' + (slot.hasAuthToken ? slot.authTokenSource : 'unset') })
        ])
      ]),
      grid,
      el('div', { class: 'settings-foot' }, [
        slot.supportsOptIn ? el('label', { class: 'check-row' }, [optIn, 'Enable external calls (opt-in)']) : el('span', { class: 'dim mono', text: 'Stored in ' + (state.providers?.secretBackend || 'local vault') }),
        el('div', { class: 'toolbar-row' }, [
          el('button', { type: 'button', class: 'btn', text: 'Test', onclick: async () => {
            try { const r = await api('POST', '/api/providers/' + encodeURIComponent(slot.id) + '/test', {}); toast(`OK${r.modelCount !== undefined ? ` (${r.modelCount} models)` : ''}.`, 'ok'); }
            catch (err) { toast(err.message, 'err'); }
          } }),
          el('button', { type: 'button', class: 'btn btn-danger', text: 'Clear secrets', disabled: !hasVault, onclick: async () => {
            state.providers = await api('DELETE', '/api/providers/' + encodeURIComponent(slot.id) + '/secret?kind=all');
            renderSettings(); toast('Stored secrets cleared.', 'ok');
          } }),
          el('button', { type: 'button', class: 'btn btn-primary', text: 'Save changes', onclick: async () => {
            try {
              const patch = { provider: providerSel.value, authMode: authSel.value, baseUrl: baseIn.value.trim(), model: modelIn.value.trim() };
              if (slot.supportsOptIn) patch.enabled = optIn.checked;
              if (slot.supportsTransport) { patch.transport = trSel.value; patch.mcpUrl = mcpUrl.value.trim(); patch.mcpTool = mcpTool.value.trim(); }
              if (slot.supportsVoice) patch.voiceId = voiceIn.value.trim();
              if (keyIn.value.trim()) patch.apiKey = keyIn.value.trim();
              if (tokIn.value.trim()) patch.authToken = tokIn.value.trim();
              state.providers = await api('PUT', '/api/providers', { slots: { [slot.id]: patch } });
              if (slot.id === 'llm') api('GET', '/api/chat/models').then(r => { state.llmModels = r.models || []; }).catch(() => {});
              syncChrome(); renderSettings(); toast(`Saved ${slot.label}.`, 'ok');
            } catch (err) { toast(err.message, 'err'); }
          } })
        ])
      ])
    ]);
  }

  function buildModelsPane() {
    const models = state.models?.models || [];
    const vis = state.modelCategory === 'all' ? models : models.filter(m => m.category === state.modelCategory);
    const idIn = el('input', { type: 'text', class: 'mono', placeholder: 'my-music-model' });
    const nameIn = el('input', { type: 'text', placeholder: 'My Music Model' });
    const catIn = el('select', {}, ['music', 'sfx', 'voice'].map(c => el('option', { value: c, text: c })));
    const urlIn = el('input', { type: 'url', class: 'mono', placeholder: 'https://.../model.safetensors' });
    const usageIn = el('input', { type: 'text', placeholder: 'Instrumental beds' });
    const licIn = el('input', { type: 'text', placeholder: 'Apache-2.0' });
    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: 'Audio & Music Models' }), el('p', { text: 'Large voice and music weights (including Kokoro) stay uninstalled by default. Install only what your projects need.' })]),
        el('div', { class: 'pill-toggle' }, [['all', 'All'], ['music', 'Music'], ['sfx', 'SFX'], ['voice', 'Voice']].map(([id, lbl]) =>
          el('button', { type: 'button', 'aria-pressed': String(state.modelCategory === id), text: lbl, onclick: () => { state.modelCategory = id; renderSettings(); } })
        ))
      ]),
      el('div', { class: 'model-list' }, vis.map(m => {
        const directIn = m.downloadKind === 'external-repo' ? el('input', { type: 'url', class: 'mono', placeholder: 'Direct HTTPS model file URL (optional)' }) : null;
        return el('div', { class: 'model-row' }, [
          el('div', { class: 'model-row-top' }, [
            el('div', {}, [el('div', { style: 'font-weight:600;font-size:13.5px', text: m.name }), el('div', { class: 'muted', style: 'font-size:12px', text: m.usage })]),
            el('div', { style: 'display:flex;gap:6px' }, [el('span', { class: 'tag', text: m.sizeLabel }), el('span', { class: 'tag ' + (m.installed ? 'ok' : ''), text: m.installed ? 'Installed' : 'Not installed' })])
          ]),
          el('div', { class: 'dim', style: 'font-size:11.5px', text: `${m.vramHint} · ${m.license}` }),
          m.downloadKind !== 'builtin' ? el('div', { class: 'model-row-actions' }, [
            directIn || el('span', { class: 'dim mono', style: 'flex:1', text: m.downloadKind === 'filmcraft-tts' ? 'Optional FilmCraft package' : 'Opt-in download' }),
            (m.installed || !m.builtin) ? el('button', { type: 'button', class: 'btn small btn-danger', text: m.installed ? 'Remove' : 'Delete', onclick: async () => {
              state.models = await api('DELETE', '/api/models/' + encodeURIComponent(m.id) + (!m.builtin ? '?entry=true' : ''));
              renderSettings(); toast(`Removed ${m.name}.`, 'ok');
            } }) : null,
            !m.installed ? el('button', { type: 'button', class: 'btn small btn-primary', text: 'Download', onclick: async () => {
              try {
                await api('POST', '/api/models/' + encodeURIComponent(m.id) + '/download', directIn?.value.trim() ? { downloadUrl: directIn.value.trim() } : {});
                state.models = await api('GET', '/api/models'); renderSettings(); toast(`Downloaded ${m.name}.`, 'ok');
              } catch (err) { toast(err.message, 'err'); }
            } }) : null
          ]) : null
        ]);
      })),
      el('details', { class: 'tool-row', style: 'margin-top:16px' }, [
        el('summary', { style: 'padding:10px 14px;font-weight:500;color:var(--text-2)', text: 'Register custom model download URL' }),
        el('div', { style: 'padding:14px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:12px' }, [
          el('div', { class: 'form-grid' }, [
            el('div', { class: 'field' }, [el('label', { text: 'Model ID' }), idIn]),
            el('div', { class: 'field' }, [el('label', { text: 'Display name' }), nameIn]),
            el('div', { class: 'field' }, [el('label', { text: 'Category' }), catIn]),
            el('div', { class: 'field' }, [el('label', { text: 'License' }), licIn]),
            el('div', { class: 'field full' }, [el('label', { text: 'Direct HTTPS URL' }), urlIn]),
            el('div', { class: 'field full' }, [el('label', { text: 'Usage fit' }), usageIn])
          ]),
          el('div', { style: 'display:flex;justify-content:flex-end' }, [
            el('button', { type: 'button', class: 'btn btn-primary', text: 'Add model', onclick: async () => {
              try {
                state.models = await api('POST', '/api/models', { id: idIn.value.trim(), name: nameIn.value.trim(), category: catIn.value, downloadUrl: urlIn.value.trim(), usage: usageIn.value.trim(), license: licIn.value.trim() });
                renderSettings(); toast(`Added "${idIn.value.trim()}".`, 'ok');
              } catch (err) { toast(err.message, 'err'); }
            } })
          ])
        ])
      ])
    ]);
  }

  function buildEnginesPane() {
    const d = state.doctor;
    const rows = [];
    if (d) {
      for (const c of d.checks || []) rows.push({ name: c.name, ok: Boolean(c.available), version: c.version || '—' });
      if (d.npmPackages?.hyperframes) rows.push({ name: 'HyperFrames', ok: Boolean(d.npmPackages.hyperframes.installed), version: d.npmPackages.hyperframes.version || '—' });
      if (d.hyperframesBrowser) rows.push({ name: 'HyperFrames Browser', ok: Boolean(d.hyperframesBrowser.prepared), version: d.hyperframesBrowser.source || 'not prepared' });
      if (d.craft?.effectcraft) rows.push({ name: 'EffectCraft CLI', ok: Boolean(d.craft.effectcraft.installed), version: d.craft.effectcraft.version || '—' });
      if (d.craft?.filmcraft) rows.push({ name: 'FilmCraft CLI', ok: Boolean(d.craft.filmcraft.installed), version: d.craft.filmcraft.version || '—' });
    }
    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: 'Engines & Diagnostics' }), el('p', { text: 'Local craft-only toolchain status checked via fixed-argv probes.' })]),
        el('button', { type: 'button', class: 'btn', text: 'Re-run check', onclick: async () => {
          state.doctor = await api('GET', '/api/doctor'); syncChrome(); renderSettings(); toast('Diagnostics updated.', 'ok');
        } })
      ]),
      d ? el('div', { class: 'data-table-wrap' }, el('table', {}, [
        el('thead', {}, el('tr', {}, ['Component', 'Status', 'Version'].map(h => el('th', { text: h })))),
        el('tbody', {}, rows.map(c => el('tr', {}, [
          el('td', { style: 'font-weight:500', text: c.name }),
          el('td', {}, el('span', { class: 'tag ' + (c.ok ? 'ok' : 'err'), text: c.ok ? 'Ready' : 'Missing' })),
          el('td', { class: 'mono dim', text: c.version })
        ])))
      ])) : el('div', { class: 'empty-state', text: 'Checking installed engines…' })
    ]);
  }

  // ---- Command Palette ----
  function openPalette() {
    if (!state.token) return;
    cmdSearch.value = ''; renderCmds('');
    if (!cmdDialog.open) cmdDialog.showModal();
    cmdSearch.focus();
  }
  function cmdEntries() {
    const items = [
      { label: 'New agent chat', hint: 'Ctrl+N', run: createNewChat },
      { label: 'New project', hint: 'Project', run: () => npDialog.showModal() },
      { label: 'Studio (Preview + Timeline + Agent)', hint: 'View', run: () => { state.view = 'studio'; syncChrome(); render(); } },
      { label: 'Projects gallery', hint: 'View', run: () => { state.view = 'projects'; syncChrome(); render(); } },
      { label: 'Canonical Video IR workbench', hint: 'View', run: () => { state.view = 'workbench'; syncChrome(); render(); } },
      { label: 'Settings: Providers & APIs', hint: 'Settings', run: () => { state.view = 'settings'; state.settingsTab = 'llm'; syncChrome(); render(); } },
      { label: 'Settings: Audio & Music Models', hint: 'Settings', run: () => { state.view = 'settings'; state.settingsTab = 'models'; syncChrome(); render(); } },
      { label: 'Settings: Engines & Diagnostics', hint: '/doctor', run: () => { state.view = 'settings'; state.settingsTab = 'engines'; syncChrome(); render(); } },
      { label: 'Switch agent to Plan mode', hint: '/plan', run: () => handleSlash('/plan') },
      { label: 'Switch agent to Build mode', hint: '/build', run: () => handleSlash('/build') }
    ];
    for (const p of state.overview?.projects || []) {
      items.push({ label: `Open project: ${p.name || p.id}`, hint: p.id, run: async () => { await selectProject(p.id, false); state.view = 'studio'; syncChrome(); render(); } });
    }
    return items;
  }
  function renderCmds(q) {
    const needle = q.trim().toLowerCase();
    const list = cmdEntries().filter(x => !needle || x.label.toLowerCase().includes(needle) || x.hint.toLowerCase().includes(needle));
    cmdList.replaceChildren(...list.map((x, idx) =>
      el('li', {}, el('button', { type: 'button', 'aria-selected': String(idx === 0), onclick: () => { cmdDialog.close(); x.run(); } }, [
        el('span', { text: x.label }),
        el('span', { class: 'mono dim', text: x.hint })
      ]))
    ));
  }
  cmdSearch.addEventListener('input', () => renderCmds(cmdSearch.value));
  cmdSearch.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (e.isComposing || e.keyCode === 229) return; cmdList.querySelector('button')?.click(); } });

  // ---- Global Listeners ----
  for (const tab of document.querySelectorAll('.tb-tab')) {
    tab.addEventListener('click', () => { state.view = tab.dataset.view; syncChrome(); render(); });
  }
  projectSelect.addEventListener('change', () => selectProject(projectSelect.value));
  document.getElementById('cmd-palette-btn').addEventListener('click', openPalette);
  document.getElementById('rail-toggle-btn').addEventListener('click', () => { state.railOpen = !state.railOpen; render(); });
  document.getElementById('copilot-toggle-btn').addEventListener('click', () => { state.copilotOpen = !state.copilotOpen; render(); });
  document.getElementById('auth-status-btn').addEventListener('click', () => unlockDialog.showModal());
  document.getElementById('np-cancel-btn').addEventListener('click', () => npDialog.close());

  npForm.addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(npForm);
    try {
      const created = await api('POST', '/api/projects', { id: String(fd.get('id') || '').trim(), name: String(fd.get('name') || '').trim(), templateId: String(fd.get('templateId') || 'blank') });
      npDialog.close(); npForm.reset();
      state.overview = await api('GET', '/api/overview');
      await selectProject(created.id, false);
      state.view = 'studio'; syncChrome(); render();
      toast(`Created "${created.id}".`, 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });

  unlockForm.addEventListener('submit', e => {
    e.preventDefault();
    const tok = unlockInput.value.trim(); if (!tok) return;
    sessionStorage.setItem(TOKEN_KEY, tok); state.token = tok; unlockInput.value = ''; unlockDialog.close();
    bootstrap();
  });

  document.addEventListener('keydown', e => {
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); createNewChat(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); state.railOpen = !state.railOpen; render(); }
    else if (e.code === 'Space' && !typing && state.view === 'studio' && !cmdDialog.open && !npDialog.open) { e.preventDefault(); togglePlayback(); }
  });

  if (desktop?.onMenuAction) {
    desktop.onMenuAction(action => {
      if (action === 'command-palette') openPalette();
      else if (action === 'new-chat') createNewChat();
      else if (action === 'new-project') npDialog.showModal();
      else if (action === 'view-providers') { state.view = 'settings'; state.settingsTab = 'llm'; syncChrome(); render(); }
      else if (action === 'view-models') { state.view = 'settings'; state.settingsTab = 'models'; syncChrome(); render(); }
      else if (action === 'run-doctor') { state.view = 'settings'; state.settingsTab = 'engines'; syncChrome(); render(); }
    });
  }

  bootstrap();
})();
