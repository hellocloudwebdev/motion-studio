// Motion Studio — Codex-Inspired Agent Command Center & Live Video Studio
// Zero external dependencies, zero innerHTML on untrusted data, IME-safe Enter,
// dark + light calibrated themes, full-height project-grouped thread sidebar,
// centered floating composer, and collapsible right Preview / Files / QA drawer.

(() => {
  const TOKEN_KEY = 'ms_runtime_token';
  const THEME_KEY = 'ms_theme';
  const desktop = window.motionStudioDesktop || null;
  if (desktop) document.body.classList.add('desktop', desktop.platform === 'darwin' ? 'desktop-mac' : 'desktop-win');

  const savedTheme = localStorage.getItem(THEME_KEY) || 'dark';
  document.body.dataset.theme = savedTheme === 'light' ? 'light' : 'dark';

  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, d) => { const r = d.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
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
    sidebarOpen: true,
    drawerTab: null, // null = serene centered Codex canvas; 'preview' | 'files' | 'qa'
    drawerW: 450,
    expandedProjects: new Set(),
    projectQuery: '',
    projectLayout: 'grid',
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
    workbenchText: '',
    workbenchOut: null,
    streaming: false,
    streamText: '',
    streamShown: '',
    streamReasoning: '',
    streamTools: [],
    streamStartedAt: 0,
    streamTickTimer: null,
    streamDrainTimer: null,
    streamDoneReceived: false,
    optimisticUser: null,
    lastDurationByMsg: new Map(),
    lastError: null
  };

  const shell = document.getElementById('app');
  const sbTree = document.getElementById('sb-tree');
  const sbOpenBtn = document.getElementById('sb-open-btn');
  const headerTitle = document.getElementById('header-title');
  const headerProjPill = document.getElementById('header-proj-pill');
  const drawerPills = document.getElementById('drawer-pills');
  const authStatusBtn = document.getElementById('auth-status-btn');
  const sbStatusDot = document.getElementById('sb-status-dot');
  const sbStatusText = document.getElementById('sb-status-text');
  const root = document.getElementById('workspace-root');
  const toastHost = document.getElementById('toast-host');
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

  function svg(paths, size = 14) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('width', String(size)); s.setAttribute('height', String(size));
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.8');
    s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    for (const d of paths) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.appendChild(p); }
    return s;
  }

  const I = {
    plus: ['M12 5v14', 'M5 12h14'],
    x: ['M6 6l12 12', 'M18 6L6 18'],
    chevR: ['M9 6l6 6-6 6'],
    chevD: ['M6 9l6 6 6-6'],
    folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
    play: ['M7 4l13 8-13 8V4z'],
    pause: ['M7 5h3v14H7z', 'M14 5h3v14h-3z'],
    arrowUp: ['M12 19V5', 'M5 12l7-7 7 7'],
    stop: ['M7 7h10v10H7z'],
    grid: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M3 14h7v7H3z', 'M14 14h7v7h-7z'],
    list: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3 6h.01', 'M3 12h.01', 'M3 18h.01'],
    check: ['M5 12l5 5L20 7'],
    shield: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z']
  };

  let toastTimer = null;
  function toast(msg, kind = '') {
    clearTimeout(toastTimer);
    toastHost.hidden = false;
    toastHost.replaceChildren(
      el('span', { class: 'dot ' + (kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : 'idle') }),
      el('span', { text: msg })
    );
    toastTimer = setTimeout(() => { toastHost.hidden = true; }, kind === 'err' ? 6000 : 3200);
  }

  function formatBytes(n) {
    if (!Number.isFinite(n)) return '—';
    return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  }
  function fmtTc(frame, fpsNum = 30, fpsDen = 1) {
    const f = Math.max(0, Math.round(Number(frame) || 0));
    const fps = Math.max(1, Math.round((fpsNum || 30) / (fpsDen || 1)));
    const sec = Math.floor(f / fps);
    return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}:${String(f % fps).padStart(2, '0')}`;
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
    let fence = false, fBuf = [], list = null;
    const flush = () => { if (list) { frag.appendChild(list); list = null; } };
    for (const line of String(text || '').split(/\r?\n/)) {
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
      headers: { Authorization: 'Bearer ' + state.token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ---- Live IR Canvas Preview ----
  function drawSceneFrame(canvas, proj, frame) {
    const { w, h, scenes, totalFrames } = projectMeta(proj);
    const scale = Math.min(480 / w, 270 / h);
    const cw = Math.max(220, Math.round(w * scale));
    const ch = Math.max(124, Math.round(h * scale));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = cw * dpr; canvas.height = ch * dpr;
    canvas.style.width = '100%'; canvas.style.height = '100%';
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    const colors = proj?.brand?.colors || {};
    const bgHex = colors.background || '#101013';
    const accHex = colors.accent || colors.primary || '#38bdf8';
    const txtHex = colors.text || '#f4f4f5';

    let cursor = 0, activeScene = scenes[0] || null, localFrame = 0;
    for (const sc of scenes) {
      const start = Number.isFinite(sc.startFrame) ? sc.startFrame : cursor;
      const dur = Number(sc.durationFrames) || 30;
      if (frame >= start && frame < start + dur) { activeScene = sc; localFrame = frame - start; break; }
      cursor = Math.max(cursor, start + dur);
    }

    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, cw, ch);
    const sx = cw / w, sy = ch / h;
    let drewText = false;
    for (const layer of activeScene?.layers || []) {
      const kind = layer?.kind || layer?.type || '';
      const tr = layer?.transform || {};
      const lx = Number.isFinite(tr.x) ? tr.x * sx : cw * 0.08;
      const ly = Number.isFinite(tr.y) ? tr.y * sy : ch * 0.14;
      const lw = Number.isFinite(tr.width) ? tr.width * sx : cw * 0.84;
      const lh = Number.isFinite(tr.height) ? tr.height * sy : ch * 0.25;
      if (kind === 'shape') { ctx.fillStyle = layer?.style?.backgroundColor || 'rgba(255,255,255,0.05)'; ctx.fillRect(lx, ly, lw, lh); }
      else if (kind === 'chart' || kind === 'audio') {
        const count = kind === 'chart' ? 28 : 40;
        const gap = Math.max(2, lw / (count * 3.5));
        const bw = Math.max(2, (lw - gap * count) / count);
        const baseY = kind === 'audio' ? ch * 0.86 : (ly + lh * 0.88);
        const maxH = kind === 'audio' ? ch * 0.14 : Math.max(30, lh * 0.72);
        ctx.fillStyle = accHex; ctx.globalAlpha = kind === 'audio' ? 0.36 : 0.88;
        for (let i = 0; i < count; i++) {
          const ph = (i / count) * Math.PI * 3.2 + localFrame * 0.14;
          const bh = Math.max(3, maxH * (0.2 + 0.8 * Math.abs(Math.sin(ph) * Math.cos(ph * 0.45 + i * 0.18))));
          ctx.fillRect(lx + i * (bw + gap), baseY - bh, bw, bh);
        }
        ctx.globalAlpha = 1;
      } else if (kind === 'text') {
        drewText = true;
        const txt = typeof layer?.content === 'string' ? layer.content : (layer?.content?.text || '');
        if (txt) {
          ctx.fillStyle = layer?.style?.color || txtHex;
          const fz = Math.max(12, Math.min(28, Math.round((Number(layer?.typography?.sizePx) || 50) * sy)));
          ctx.font = `600 ${fz}px "Segoe UI Variable Display", system-ui, sans-serif`;
          ctx.textAlign = 'center'; ctx.textBaseline = 'top';
          ctx.fillText(String(txt).slice(0, 56), cw / 2, Math.max(ch * 0.14, Math.min(ch * 0.62, ly + lh * 0.15)), cw * 0.84);
        }
      }
    }
    if (!drewText) {
      ctx.fillStyle = txtHex;
      ctx.font = `600 ${Math.round(Math.min(22, ch * 0.09))}px "Segoe UI Variable Display", system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(activeScene?.name || proj?.project?.name || 'Scene').slice(0, 48), cw / 2, ch * 0.5, cw * 0.82);
    }
    ctx.fillStyle = accHex;
    ctx.fillRect(0, ch - 2.5, Math.max(3, cw * (frame / Math.max(1, totalFrames))), 2.5);
  }

  function stopPlayback() { state.playing = false; if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; } }
  function togglePlayback() {
    const vid = document.getElementById('stage-video');
    if (vid) { vid.paused ? (vid.play().catch(() => {}), state.playing = true) : (vid.pause(), state.playing = false); syncPlayUi(); return; }
    if (!state.activeProject) return;
    if (state.playing) { stopPlayback(); syncPlayUi(); return; }
    state.playing = true; state.lastTick = performance.now(); syncPlayUi();
    const tick = now => {
      if (!state.playing || !state.activeProject) return;
      const meta = projectMeta(state.activeProject);
      state.playFrame = (state.playFrame + ((now - state.lastTick) / 1000) * meta.fps) % Math.max(1, meta.totalFrames);
      state.lastTick = now; syncPlayUi();
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }
  function syncPlayUi() {
    const btn = document.getElementById('tr-play-btn');
    if (btn) btn.replaceChildren(svg(state.playing ? I.pause : I.play, 12));
    if (!state.activeProject) return;
    const meta = projectMeta(state.activeProject);
    const tc = document.getElementById('tr-tc-now');
    if (tc) tc.textContent = fmtTc(state.playFrame, meta.fpsNum, meta.fpsDen);
    const needle = document.getElementById('tl-needle');
    if (needle) needle.style.left = `${(state.playFrame / Math.max(1, meta.totalFrames)) * 100}%`;
    const scrub = document.getElementById('tr-scrub');
    if (scrub) {
      scrub.value = String(Math.round(state.playFrame));
      scrub.style.setProperty('--attr-min', '0');
      scrub.style.setProperty('--attr-max', String(Math.max(1, meta.totalFrames)));
      scrub.style.setProperty('--control-value', String(Math.round(state.playFrame)));
    }
    const c = document.getElementById('stage-canvas');
    if (c) drawSceneFrame(c, state.activeProject, state.playFrame);
  }

  function syncChrome() {
    shell.classList.toggle('sb-closed', !state.sidebarOpen);
    sbOpenBtn.hidden = state.sidebarOpen;
    document.documentElement.style.setProperty('--drawer-w', state.drawerW + 'px');

    for (const b of document.querySelectorAll('[data-nav]')) {
      b.setAttribute('aria-current', b.dataset.nav === state.view ? 'page' : 'false');
    }
    const isStudio = state.view === 'studio';
    drawerPills.hidden = !isStudio || !state.token;
    for (const p of drawerPills.querySelectorAll('[data-drawer]')) {
      p.setAttribute('aria-pressed', String(state.drawerTab === p.dataset.drawer));
    }

    if (state.view === 'studio') {
      headerTitle.textContent = state.activeSession?.title || 'New thread';
      const activeP = (state.overview?.projects || []).find(p => p.id === state.activeProjectId);
      headerProjPill.hidden = !activeP || !state.activeSession?.messages?.length;
      headerProjPill.textContent = activeP ? activeP.name || activeP.id : '';
    } else if (state.view === 'projects') {
      headerTitle.textContent = 'Projects'; headerProjPill.hidden = true;
    } else if (state.view === 'workbench') {
      headerTitle.textContent = state.activeProjectId ? `${state.activeProjectId} / project.json` : 'IR Editor';
      headerProjPill.hidden = true;
    } else if (state.view === 'settings') {
      headerTitle.textContent = 'Settings'; headerProjPill.hidden = true;
    }

    if (state.doctor) {
      const ok = (state.doctor.checks || []).filter(c => c.available).length;
      const miss = (state.doctor.missing || []).length;
      sbStatusDot.className = 'dot ' + (miss ? '' : 'ok');
      sbStatusText.textContent = miss ? `${ok} ready · ${miss} missing` : `${ok} engines ready`;
    }
    renderSidebarTree();
  }

  function renderSidebarTree() {
    if (!state.token) { sbTree.replaceChildren(); return; }
    const projects = state.overview?.projects || [];
    const byProj = new Map();
    const ungrouped = [];
    for (const s of state.sessions) {
      if (s.projectId && projects.some(p => p.id === s.projectId)) {
        const arr = byProj.get(s.projectId) || []; arr.push(s); byProj.set(s.projectId, arr);
      } else ungrouped.push(s);
    }

    const nodes = [];
    if (ungrouped.length) {
      nodes.push(el('div', { class: 'sb-section-head', text: 'Threads' }));
      for (const s of ungrouped) nodes.push(buildThreadRow(s));
    }
    nodes.push(el('div', { class: 'sb-section-head' }, [
      el('span', { text: 'Projects' }),
      el('button', { type: 'button', class: 'sb-proj-add', style: 'opacity:1', title: 'New project', onclick: () => npDialog.showModal() }, svg(I.plus, 12))
    ]));
    for (const p of projects) {
      const threads = byProj.get(p.id) || [];
      const isOpen = state.expandedProjects.has(p.id) || p.id === state.activeProjectId;
      nodes.push(el('div', { class: 'sb-group' }, [
        el('div', { class: 'sb-proj-row', 'data-active': String(p.id === state.activeProjectId), role: 'button', tabindex: '0', onclick: async () => {
          if (state.expandedProjects.has(p.id)) state.expandedProjects.delete(p.id);
          else state.expandedProjects.add(p.id);
          await selectProject(p.id, false);
          if (state.view !== 'studio') state.view = 'studio';
          syncChrome(); render();
        } }, [
          svg(isOpen ? I.chevD : I.chevR, 12),
          svg(I.folder, 13),
          el('span', { class: 'sb-proj-name', text: p.name || p.id }),
          p.deliveryStatus === 'accepted' ? el('span', { class: 'dot ok', title: 'Accepted' }) : null,
          el('button', { type: 'button', class: 'sb-proj-add', title: `New thread in ${p.id}`, onclick: e => { e.stopPropagation(); createNewThread(p.id); } }, svg(I.plus, 11))
        ]),
        ...(isOpen ? threads.map(buildThreadRow) : [])
      ]));
    }
    sbTree.replaceChildren(...nodes);
  }

  function buildThreadRow(s) {
    return el('div', { class: 'sb-thread', role: 'button', tabindex: '0', 'aria-current': String(s.id === state.activeSessionId && state.view === 'studio'), onclick: async () => { state.view = 'studio'; await selectSession(s.id); } }, [
      el('span', { class: 'dot ' + (s.hasPendingApproval ? '' : 'idle') }),
      el('span', { class: 'sb-thread-title', text: s.title || s.id }),
      el('button', { type: 'button', class: 'sb-thread-del', title: 'Delete thread', onclick: async e => {
        e.stopPropagation();
        await api('DELETE', '/api/chat/sessions/' + encodeURIComponent(s.id));
        await refreshSessions();
        if (state.activeSessionId === s.id) { state.activeSessionId = null; state.activeSession = null; }
        syncChrome(); render();
      } }, svg(I.x, 10))
    ]);
  }

  async function bootstrap() {
    try {
      if (desktop?.getRuntimeConnection) state.token = (await desktop.getRuntimeConnection()).token;
      if (!state.token) { authStatusBtn.hidden = false; if (!unlockDialog.open) unlockDialog.showModal(); syncChrome(); render(); return; }
      await api('POST', '/api/auth/media-cookie').catch(() => {});
      const [overview, providers, models, templates, commands, sessionsRes] = await Promise.all([
        api('GET', '/api/overview'), api('GET', '/api/providers'), api('GET', '/api/models'),
        api('GET', '/api/templates'), api('GET', '/api/chat/commands'), api('GET', '/api/chat/sessions')
      ]);
      state.overview = overview; state.providers = providers; state.models = models;
      state.templates = templates.templates || []; state.commands = commands.commands || []; state.sessions = sessionsRes.sessions || [];
      authStatusBtn.hidden = true;
      npTemplate.replaceChildren(
        el('option', { value: 'blank', text: 'Blank 16:9 Canvas (1920×1080)' }),
        ...state.templates.map(t => el('option', { value: t.id, text: `${t.name} (${t.width}×${t.height})` }))
      );
      if (!state.activeProjectId && overview.projects?.length) await selectProject(overview.projects[0].id, false);
      if (!state.activeSessionId && state.sessions.length) await selectSession(state.sessions[0].id, false);
      syncChrome(); render();
      api('GET', '/api/doctor').then(d => { state.doctor = d; syncChrome(); if (state.view === 'settings' && state.settingsTab === 'engines') render(); }).catch(() => {});
      api('GET', '/api/chat/models').then(r => { state.llmModels = r.models || []; }).catch(() => {});
    } catch (err) {
      if (!desktop) { sessionStorage.removeItem(TOKEN_KEY); state.token = ''; authStatusBtn.hidden = false; if (!unlockDialog.open) unlockDialog.showModal(); }
      toast(err.message, 'err'); syncChrome(); render();
    }
  }

  async function selectProject(projectId, rerender = true) {
    stopPlayback(); state.playFrame = 0;
    if (!projectId) { state.activeProjectId = null; state.activeProject = null; state.activeArtifacts = []; state.selectedMediaRel = null; if (rerender) { syncChrome(); render(); } return; }
    const [full, arts] = await Promise.all([api('GET', '/api/projects/' + encodeURIComponent(projectId)), api('GET', '/api/projects/' + encodeURIComponent(projectId) + '/artifacts')]);
    state.activeProjectId = projectId; state.activeProject = full.project; state.expandedProjects.add(projectId);
    state.workbenchText = JSON.stringify(full.project, null, 2); state.workbenchOut = null;
    state.activeArtifacts = arts.artifacts || []; state.selectedSceneIdx = 0; state.activeQa = null;
    const vid = state.activeArtifacts.find(a => a.kind === 'video');
    state.selectedMediaRel = vid ? vid.relPath : null;
    if (rerender) { syncChrome(); render(); }
  }

  async function selectSession(sessionId, rerender = true) {
    if (!sessionId) { state.activeSessionId = null; state.activeSession = null; if (rerender) { syncChrome(); render(); } return; }
    const data = await api('GET', '/api/chat/sessions/' + encodeURIComponent(sessionId));
    state.activeSessionId = sessionId; state.activeSession = data.session;
    if (data.session?.projectId && data.session.projectId !== state.activeProjectId) await selectProject(data.session.projectId, false).catch(() => {});
    if (rerender) { syncChrome(); render(); }
  }

  async function ensureSession() {
    if (state.activeSession) return state.activeSession;
    const res = await api('POST', '/api/chat/sessions', { projectId: state.activeProjectId || null, mode: 'build', permissionMode: 'ask' });
    state.activeSession = res.session; state.activeSessionId = res.session.id;
    refreshSessions().catch(() => {});
    return res.session;
  }
  async function refreshSessions() { state.sessions = (await api('GET', '/api/chat/sessions')).sessions || []; }

  async function createNewThread(projectId = state.activeProjectId) {
    if (projectId && projectId !== state.activeProjectId) await selectProject(projectId, false).catch(() => {});
    state.activeSessionId = null; state.activeSession = null; state.view = 'studio';
    syncChrome(); render();
    document.getElementById('composer-input')?.focus();
  }

  async function handleSlash(raw) {
    const m = /^\/([a-z][a-z0-9-]{0,31})(?:\s+([\s\S]*))?$/.exec(raw.trim());
    if (!m) return false;
    const cmd = state.commands.find(c => c.name === m[1].toLowerCase());
    if (!cmd) return false;
    const arg = (m[2] || '').trim();
    if (cmd.kind === 'mode') { const s = await ensureSession(); state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { mode: cmd.value })).session; toast(`Mode: ${cmd.value}`, 'ok'); render(); return true; }
    if (cmd.kind === 'permission') { const s = await ensureSession(); state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { permissionMode: cmd.value })).session; toast(`Approvals: ${cmd.value}`, 'ok'); render(); return true; }
    if (cmd.kind === 'view') { state.view = 'settings'; state.settingsTab = cmd.view === 'models' ? 'models' : 'llm'; syncChrome(); render(); return true; }
    if (cmd.kind === 'action') {
      if (cmd.action === 'compact' && state.activeSession) { const r = await api('POST', '/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/compact'); state.activeSession = r.session; toast(`Compacted ${r.before} → ${r.after}`, 'ok'); render(); return true; }
      if (cmd.action === 'fork' && state.activeSession) { const r = await api('POST', '/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/fork', {}); await refreshSessions(); state.activeSession = r.session; state.activeSessionId = r.session.id; toast('Thread forked.', 'ok'); syncChrome(); render(); return true; }
      if (cmd.action === 'doctor') { state.doctor = await api('GET', '/api/doctor'); syncChrome(); toast(`Ready: ${(state.doctor.checks || []).filter(c => c.available).map(c => c.name).join(', ')}`, 'ok'); return true; }
      if (cmd.action === 'help') { toast(state.commands.map(c => '/' + c.name).join(' · ')); return true; }
    }
    if (cmd.kind === 'prompt') { await sendMessage(cmd.template + arg); return true; }
    return false;
  }

  function splitThinkTags(raw) {
    let think = '', visible = '', s = String(raw || '');
    while (true) {
      const start = s.indexOf('<think>');
      if (start < 0) { visible += s; break; }
      visible += s.slice(0, start);
      const end = s.indexOf('</think>', start + 7);
      if (end < 0) { think += s.slice(start + 7); break; }
      think += s.slice(start + 7, end);
      s = s.slice(end + 8);
    }
    return { think, visible };
  }

  function clearStreamTimers() {
    if (state.streamTickTimer) { clearInterval(state.streamTickTimer); state.streamTickTimer = null; }
    if (state.streamDrainTimer) { clearInterval(state.streamDrainTimer); state.streamDrainTimer = null; }
  }

  function startStreamVisuals() {
    clearStreamTimers();
    state.streamTickTimer = setInterval(() => {
      if (!state.streaming) return;
      const elT = document.getElementById('live-elapsed');
      if (elT) elT.textContent = ((Date.now() - state.streamStartedAt) / 1000).toFixed(1) + 's';
    }, 100);
    let lastReasonLen = 0;
    const pump = () => {
      if (!state.streaming) return;
      const { think, visible } = splitThinkTags(state.streamText);
      const mergedReason = state.streamReasoning || think;
      let dirty = false;
      if (mergedReason.length !== lastReasonLen) {
        lastReasonLen = mergedReason.length;
        dirty = true;
      }
      if (visible.length > state.streamShown.length) {
        const remaining = visible.length - state.streamShown.length;
        // Progressive smooth reveal so buffered SSE proxies stream smoothly even when OS reduces decorative motion.
        const step = Math.max(2, Math.min(28, Math.ceil(remaining / 10)));
        state.streamShown = visible.slice(0, state.streamShown.length + step);
        dirty = true;
      }
      if (dirty) updateLive(mergedReason);
      if (state.streamDoneReceived && state.streamShown.length >= visible.length) {
        finishStreamVisuals();
      }
    };
    state.streamDrainTimer = setInterval(pump, 24);
  }

  let pendingFinalize = null;
  function finishStreamVisuals() {
    clearStreamTimers();
    const done = pendingFinalize; pendingFinalize = null;
    state.streaming = false;
    state.optimisticUser = null;
    state.streamDoneReceived = false;
    if (done?.session) {
      const elapsedSec = ((Date.now() - state.streamStartedAt) / 1000).toFixed(1);
      const lastAi = done.session.messages?.findLast(m => m.role === 'assistant');
      if (lastAi?.createdAt) state.lastDurationByMsg.set(lastAi.createdAt, { elapsedSec, hasTools: Boolean(state.streamTools.length) });
      state.activeSession = done.session;
      state.activeSessionId = done.session.id;
    }
    state.streamText = ''; state.streamShown = ''; state.streamReasoning = ''; state.streamTools = [];
    syncChrome(); render(); scrollEnd();
  }

  function beginStreamUi(optimisticText) {
    clearStreamTimers();
    pendingFinalize = null;
    state.streaming = true;
    state.streamDoneReceived = false;
    state.streamStartedAt = Date.now();
    state.streamText = '';
    state.streamShown = '';
    state.streamReasoning = '';
    state.streamTools = [];
    state.optimisticUser = optimisticText;
    state.lastError = null;
    syncChrome(); render(); scrollEnd();
    startStreamVisuals();
  }

  async function runStream(url, payload, { optimisticText = null, alreadyStarted = false } = {}) {
    if (!alreadyStarted) beginStreamUi(optimisticText);

    let snapshotSession = null;
    try {
      const res = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify(payload) });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || `HTTP ${res.status}`); }
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line) continue;
          let evt; try { evt = JSON.parse(line); } catch { continue; }
          if (evt.type === 'assistant_delta') { state.streamText += evt.delta || ''; }
          else if (evt.type === 'reasoning_delta') { state.streamReasoning += evt.delta || ''; updateLive(); }
          else if (evt.type === 'tool_running') { state.streamTools.push({ id: evt.toolCallId, name: evt.name, status: 'running' }); updateLive(); }
          else if (evt.type === 'tool_result') { const t = state.streamTools.find(x => x.id === evt.toolCallId); if (t) { t.status = evt.denied ? 'denied' : (evt.ok ? 'ok' : 'error'); t.durationMs = evt.durationMs; } updateLive(); }
          else if (evt.type === 'error') { state.lastError = evt.error || 'Agent turn failed.'; toast(state.lastError, 'err'); }
          else if (evt.type === 'snapshot' && evt.session) { snapshotSession = evt.session; }
        }
      }
      await refreshSessions();
      if (state.activeProjectId) { const a = await api('GET', '/api/projects/' + encodeURIComponent(state.activeProjectId) + '/artifacts').catch(() => null); if (a) state.activeArtifacts = a.artifacts || []; }
      pendingFinalize = { session: snapshotSession };
      state.streamDoneReceived = true;
      const { visible } = splitThinkTags(state.streamText);
      if (state.streamShown.length >= visible.length) finishStreamVisuals();
    } catch (err) {
      state.lastError = err.message;
      toast(err.message, 'err');
      pendingFinalize = { session: snapshotSession };
      finishStreamVisuals();
    }
  }

  async function sendMessage(text) {
    const trimmed = String(text || '').trim(); if (!trimmed) return;
    if (trimmed.startsWith('/') && !state.streaming && await handleSlash(trimmed)) return;
    if (state.streaming) {
      const s = await ensureSession();
      await api('POST', '/api/chat/sessions/' + encodeURIComponent(s.id) + '/steer', { text: trimmed, delivery: 'steer' });
      toast('Steering note queued.', 'ok'); return;
    }
    beginStreamUi(trimmed);
    let s;
    try {
      s = await ensureSession();
    } catch (err) {
      state.lastError = err.message;
      toast(err.message, 'err');
      finishStreamVisuals();
      return;
    }
    const llm = state.providers?.slots?.find(x => x.id === 'llm');
    await runStream('/api/chat/sessions/' + encodeURIComponent(s.id) + '/message', { message: trimmed, mode: s.mode, permissionMode: s.permissionMode, projectId: state.activeProjectId || null, model: s.model || llm?.model || undefined }, { optimisticText: trimmed, alreadyStarted: true });
  }
  async function approve(decision, allowScope = 'once', feedback = '') {
    const p = state.activeSession?.pendingApproval; if (!p) return;
    await runStream('/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/approve', { approvalId: p.approvalId, decision, allowScope, feedback, args: p.args });
  }

  function scrollEnd() { requestAnimationFrame(() => { const b = document.getElementById('thread-scroll'); if (b) b.scrollTop = b.scrollHeight; }); }
  function updateLive(reasonOverride) { const s = document.getElementById('live-slot'); if (s) { s.replaceChildren(buildLiveNode(reasonOverride)); scrollEnd(); } }
  function buildLiveNode(reasonOverride) {
    const parsed = splitThinkTags(state.streamText);
    const reasoning = reasonOverride !== undefined ? reasonOverride : (state.streamReasoning || parsed.think);
    const elapsed = ((Date.now() - state.streamStartedAt) / 1000).toFixed(1) + 's';
    const runningTool = state.streamTools.find(t => t.status === 'running');
    const statusLabel = runningTool ? `Running ${runningTool.name}` : (state.streamShown ? 'Writing' : 'Thinking');
    const kids = [
      el('div', { class: 'live-status' }, [
        el('span', { class: 'think-pulse', 'aria-hidden': 'true' }),
        el('span', { class: 'think-shimmer', text: statusLabel }),
        el('span', { class: 'live-elapsed', id: 'live-elapsed', text: elapsed })
      ])
    ];
    if (reasoning) {
      kids.push(el('details', { class: 'think-card', open: !state.streamShown }, [
        el('summary', {}, [el('span', { text: state.streamShown ? 'Thought process' : 'Thinking…' })]),
        el('div', { class: 'think-card-body', text: reasoning })
      ]));
    }
    for (const t of state.streamTools) {
      kids.push(el('div', { class: 'tool-live-row' }, [
        el('span', { class: t.status === 'running' ? 'think-pulse' : ('dot ' + (t.status === 'ok' ? 'ok' : 'err')) }),
        el('span', { class: 'mono', text: t.name }),
        el('span', { class: 'dim', text: t.status === 'running' ? 'working…' : `${t.status}${t.durationMs ? ' · ' + t.durationMs + 'ms' : ''}` })
      ]));
    }
    if (state.streamShown) {
      const p = el('div', { class: 'ai-prose' });
      p.appendChild(renderMd(state.streamShown));
      p.appendChild(el('span', { class: 'stream-cursor', 'aria-hidden': 'true' }));
      kids.push(p);
    }
    return el('div', { class: 'msg-ai' }, kids);
  }

  function render() {
    if (!state.token) { root.replaceChildren(el('div', { class: 'page-scroll' }, el('div', { class: 'empty-state', text: 'Connect to local Motion Studio runtime to start.' }))); return; }
    if (state.view === 'studio') return renderStudio();
    if (state.view === 'projects') return renderProjects();
    if (state.view === 'workbench') return renderWorkbench();
    if (state.view === 'settings') return renderSettings();
  }

  function buildComposer({ centered = false } = {}) {
    const s = state.activeSession;
    const slashPop = el('div', { class: 'slash-pop', role: 'listbox', hidden: true });
    const ta = el('textarea', {
      id: 'composer-input', rows: centered ? 3 : 2,
      placeholder: state.streaming ? 'Steer the agent…' : 'Ask Motion Studio to plan, edit IR, render, or run QA…',
      'aria-label': 'Prompt'
    });
    const form = el('form', { class: 'composer' });

    const showSlash = filter => {
      const matches = state.commands.filter(c => !filter || c.name.startsWith(filter));
      if (!matches.length) { slashPop.hidden = true; return; }
      slashPop.hidden = false;
      slashPop.replaceChildren(...matches.map(c =>
        el('button', { type: 'button', class: 'slash-opt', onclick: () => { ta.value = '/' + c.name + (c.name === 'effects' ? ' ' : ''); slashPop.hidden = true; ta.focus(); } }, [
          el('span', { class: 'mono', style: 'color:var(--text)', text: '/' + c.name }),
          el('span', { class: 'dim', text: c.description })
        ])
      ));
    };
    ta.addEventListener('input', () => {
      if (ta.value.startsWith('/') && !ta.value.includes(' ')) showSlash(ta.value.slice(1).toLowerCase());
      else slashPop.hidden = true;
    });
    ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (e.isComposing || e.keyCode === 229) return; form.requestSubmit(); }
    });
    form.addEventListener('submit', e => {
      e.preventDefault(); const v = ta.value; if (!v.trim()) return;
      ta.value = ''; slashPop.hidden = true; sendMessage(v);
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
        el('div', { class: 'composer-left' }, [
          el('button', { type: 'button', class: 'icon-btn', title: 'Commands (/)', onclick: () => slashPop.hidden ? showSlash('') : (slashPop.hidden = true) }, svg(I.plus, 15)),
          modelOpts.length ? el('select', { class: 'c-model-select', 'aria-label': 'Model', onchange: async e => { const ss = await ensureSession(); state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { model: e.target.value })).session; } }, modelOpts.map(m => el('option', { value: m.id, text: m.label || m.id, selected: m.id === activeMod }))) : null,
          el('button', { type: 'button', class: 'c-pill', 'aria-pressed': String(curMode === 'plan'), text: curMode === 'plan' ? 'Plan' : 'Build', title: 'Toggle Plan (read-only) / Build', onclick: async () => { const ss = await ensureSession(); state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { mode: curMode === 'plan' ? 'build' : 'plan' })).session; render(); } }),
          el('button', { type: 'button', class: 'c-pill', 'aria-pressed': String(curPerm === 'allow-workspace'), text: curPerm === 'allow-workspace' ? 'Auto workspace' : 'Ask before edits', title: 'Toggle approval mode', onclick: async () => { const ss = await ensureSession(); state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { permissionMode: curPerm === 'allow-workspace' ? 'ask' : 'allow-workspace' })).session; render(); } })
        ]),
        el('div', { class: 'composer-right' }, [
          state.streaming
            ? el('button', { type: 'button', class: 'send-btn stop', title: 'Stop', onclick: () => state.activeSessionId && api('POST', '/api/chat/sessions/' + encodeURIComponent(state.activeSessionId) + '/cancel').catch(() => {}) }, svg(I.stop, 12))
            : el('button', { type: 'submit', class: 'send-btn', title: 'Send' }, svg(I.arrowUp, 15))
        ])
      ])
    );

    return el('div', { style: 'position:relative' }, [
      slashPop, form,
      el('div', { class: 'composer-sub' }, [
        el('span', { text: 'Local harness · craft-only stack' }),
        el('span', { class: 'mono', text: state.activeProjectId ? `@${state.activeProjectId}` : '' })
      ])
    ]);
  }

  function renderStudio() {
    const hasDrawer = Boolean(state.drawerTab);
    const split = el('div', { class: 'codex-split' + (hasDrawer ? ' has-drawer' : '') });
    const pane = el('section', { class: 'thread-pane', 'aria-label': 'Agent thread' });

    const s = state.activeSession;
    const msgs = s?.messages || [];

    if (!msgs.length && !state.streaming) {
      const projects = state.overview?.projects || [];
      const hero = el('div', { class: 'hero-wrap' }, [
        el('div', { class: 'hero-head' }, [
          el('h1', { class: 'hero-title', text: 'What shall we build?' }),
          el('div', { class: 'hero-proj-row' }, [
            el('span', { text: 'in' }),
            el('select', { class: 'hero-proj-select', 'aria-label': 'Active project', onchange: e => selectProject(e.target.value) }, [
              el('option', { value: '', text: 'No project' }),
              ...projects.map(p => el('option', { value: p.id, text: p.name || p.id, selected: p.id === state.activeProjectId }))
            ])
          ])
        ]),
        el('div', { class: 'hero-composer-slot' }, buildComposer({ centered: true })),
        el('div', { class: 'hero-chips' }, [
          ['Audit QA defects', '/qa'],
          ['Route scenes', '/route'],
          ['Open video preview', '__preview'],
          ['Search EffectCraft fx', '/effects glow'],
          ['Check engines', '/doctor']
        ].map(([label, cmd]) => el('button', { type: 'button', class: 'hero-chip', text: label, onclick: () => {
          if (cmd === '__preview') { state.drawerTab = 'preview'; syncChrome(); render(); }
          else sendMessage(cmd);
        } })))
      ]);
      pane.appendChild(hero);
    } else {
      const inner = el('div', { class: 'thread-inner' });
      const toolMap = new Map();
      for (const m of msgs) if (m.role === 'tool' && m.toolCallId) toolMap.set(m.toolCallId, m);
      for (const m of msgs) {
        if (m.role === 'user') inner.appendChild(el('div', { class: 'msg-user', text: m.content || '' }));
        else if (m.role === 'assistant') {
          const kids = [];
          const splitRes = splitThinkTags(m.content || '');
          const reasonText = m.reasoning || splitRes.think;
          const durMeta = m.createdAt ? state.lastDurationByMsg.get(m.createdAt) : null;
          if (reasonText) {
            kids.push(el('details', { class: 'think-card' }, [
              el('summary', { text: durMeta ? `Thought for ${durMeta.elapsedSec}s` : 'Thought process' }),
              el('div', { class: 'think-card-body', text: reasonText })
            ]));
          } else if (durMeta) {
            kids.push(el('div', { class: 'dim', style: 'font-size:12px', text: `${durMeta.hasTools ? 'Worked' : 'Thought'} for ${durMeta.elapsedSec}s` }));
          }
          for (const tc of m.toolCalls || []) {
            const tr = toolMap.get(tc.id); const meta = tr?.meta || {};
            const st = !tr ? 'pending' : (meta.denied ? 'denied' : meta.ok === false ? 'error' : 'ok');
            kids.push(el('details', { class: 'trace-row' }, [
              el('summary', {}, [el('span', { class: 'dot ' + (st === 'ok' ? 'ok' : st === 'pending' ? '' : 'err') }), el('span', { class: 'mono', text: tc.name }), meta.durationMs ? el('span', { class: 'dim', text: `${meta.durationMs}ms` }) : null]),
              el('div', { class: 'trace-body', text: JSON.stringify(tc.args ?? {}, null, 2) + (tr ? '\n\n' + tr.content : '') })
            ]));
          }
          if (splitRes.visible) { const p = el('div', { class: 'ai-prose' }); p.appendChild(renderMd(splitRes.visible)); kids.push(p); }
          inner.appendChild(el('div', { class: 'msg-ai' }, kids));
        }
      }
      if (state.optimisticUser) inner.appendChild(el('div', { class: 'msg-user', text: state.optimisticUser }));
      if (s?.pendingApproval && !state.streaming) {
        const p = s.pendingApproval;
        const fb = el('input', { type: 'text', placeholder: 'Optional guidance if denying…' });
        inner.appendChild(el('div', { class: 'approval-card' }, [
          el('div', { class: 'approval-head' }, [el('span', { style: 'display:flex;align-items:center;gap:7px' }, [svg(I.shield, 14), `Approve ${p.toolName}`]), el('span', { class: 'tag warn', text: p.risk })]),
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
      if (state.streaming) inner.appendChild(el('div', { id: 'live-slot' }, buildLiveNode()));
      if (state.lastError && !state.streaming) {
        inner.appendChild(el('div', { class: 'approval-card', style: 'border-color:rgba(248,113,113,0.45)' }, [
          el('div', { class: 'approval-head', style: 'color:var(--err)' }, [el('span', { text: 'LLM request failed' }), el('button', { type: 'button', class: 'btn small', text: 'Open Settings', onclick: () => { state.view = 'settings'; state.settingsTab = 'llm'; syncChrome(); render(); } })]),
          el('div', { class: 'muted', style: 'font-size:12.5px', text: state.lastError })
        ]));
      }
      pane.append(el('div', { class: 'thread-scroll', id: 'thread-scroll' }, inner), el('div', { class: 'composer-dock' }, el('div', { class: 'composer-dock-inner' }, buildComposer())));
    }

    split.appendChild(pane);
    if (hasDrawer) {
      const handle = el('div', { class: 'resizer-v', role: 'separator', 'aria-orientation': 'vertical' });
      handle.addEventListener('pointerdown', e => {
        e.preventDefault(); handle.classList.add('dragging'); handle.setPointerCapture(e.pointerId);
        const startX = e.clientX, startW = state.drawerW;
        const move = ev => { state.drawerW = Math.max(320, Math.min(720, startW + (startX - ev.clientX))); document.documentElement.style.setProperty('--drawer-w', state.drawerW + 'px'); };
        const up = () => { handle.classList.remove('dragging'); handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); };
        handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
      });
      split.append(handle, buildDrawer());
    }

    root.replaceChildren(split);
    if (hasDrawer && state.drawerTab === 'preview' && state.activeProject && !state.selectedMediaRel) requestAnimationFrame(syncPlayUi);
    scrollEnd();
  }

  function buildDrawer() {
    const titles = { preview: 'Preview', files: 'Files', qa: 'QA Checks' };
    const head = el('div', { class: 'drawer-head' }, [
      el('span', { class: 'drawer-title', text: titles[state.drawerTab] || 'Inspector' }),
      el('button', { type: 'button', class: 'icon-btn', title: 'Close panel', onclick: () => { stopPlayback(); state.drawerTab = null; syncChrome(); render(); } }, svg(I.x, 14))
    ]);
    const body = el('div', { class: 'drawer-body' });
    const proj = state.activeProject;

    if (!proj) body.appendChild(el('div', { class: 'empty-state', text: 'Select a project to inspect preview, files, and QA.' }));
    else if (state.drawerTab === 'preview') {
      const meta = projectMeta(proj);
      const media = state.activeArtifacts.find(a => a.relPath === state.selectedMediaRel);
      const box = el('div', { class: 'stage-box', style: `aspect-ratio:${meta.w}/${meta.h}` });
      if (media?.kind === 'video') box.appendChild(el('video', { id: 'stage-video', src: media.url, controls: true, preload: 'metadata' }));
      else if (media?.kind === 'image') box.appendChild(el('img', { src: media.url, alt: media.name }));
      else box.appendChild(el('canvas', { id: 'stage-canvas' }));
      if (state.safeGuides) box.appendChild(el('div', { class: 'safe-overlay' }, [el('div', { class: 'a' }), el('div', { class: 't' })]));

      const scrub = el('input', { id: 'tr-scrub', type: 'range', class: 'scrub-slider', min: 0, max: Math.max(1, meta.totalFrames), value: Math.round(state.playFrame), 'aria-label': 'Scrub timeline' });
      scrub.addEventListener('input', () => { state.playFrame = Number(scrub.value); syncPlayUi(); });

      body.append(
        box,
        el('div', { class: 'tr-bar' }, [
          el('button', { type: 'button', id: 'tr-play-btn', class: 'tr-play', onclick: togglePlayback }, svg(state.playing ? I.pause : I.play, 12)),
          el('span', { class: 'tr-tc' }, [el('span', { id: 'tr-tc-now', text: fmtTc(state.playFrame, meta.fpsNum, meta.fpsDen) }), ` / ${fmtTc(meta.totalFrames, meta.fpsNum, meta.fpsDen)}`]),
          scrub,
          el('button', { type: 'button', class: 'c-pill', 'aria-pressed': String(state.safeGuides), text: 'Guides', onclick: () => { state.safeGuides = !state.safeGuides; render(); } })
        ]),
        el('div', { class: 'tl-lane' }, [
          el('div', { class: 'tl-needle', id: 'tl-needle', style: `left:${(state.playFrame / Math.max(1, meta.totalFrames)) * 100}%` }),
          ...meta.scenes.map((sc, idx) => el('button', { type: 'button', class: 'tl-clip', style: `flex:${Math.max(1, Number(sc.durationFrames) || 30)}`, 'aria-pressed': String(idx === state.selectedSceneIdx), text: sc.name || sc.id, onclick: () => {
            state.selectedSceneIdx = idx; let start = 0; for (let k = 0; k < idx; k++) start += Number(meta.scenes[k].durationFrames) || 0;
            state.playFrame = Number.isFinite(sc.startFrame) ? sc.startFrame : start; syncPlayUi(); render();
          } }))
        ])
      );
      const sc = meta.scenes[state.selectedSceneIdx];
      if (sc) {
        body.appendChild(el('div', { class: 'list-card', style: 'flex-direction:column;align-items:flex-start;gap:6px' }, [
          el('strong', { style: 'font-size:12.5px', text: sc.name || sc.id }),
          el('span', { class: 'dim', style: 'font-size:12px', text: sc.intent || 'No intent recorded.' }),
          el('span', { class: 'mono dim', text: `${sc.durationFrames || 0}f · ${(sc.layers || []).map(l => l.kind || l.type || 'layer').join(', ')}` })
        ]));
      }
    } else if (state.drawerTab === 'files') {
      if (!state.activeArtifacts.length) body.appendChild(el('div', { class: 'empty-state', text: 'No renders or deliverables yet.' }));
      else for (const a of state.activeArtifacts) {
        body.appendChild(el('div', { class: 'list-card' }, [
          el('div', { style: 'min-inline-size:0;flex:1' }, [el('div', { class: 'mono', style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap', text: a.name }), el('div', { class: 'dim', style: 'font-size:11px', text: `${a.kind} · ${formatBytes(a.sizeBytes)}` })]),
          (a.kind === 'video' || a.kind === 'image')
            ? el('button', { type: 'button', class: 'btn small', text: 'Preview', onclick: () => { state.selectedMediaRel = a.relPath; state.drawerTab = 'preview'; syncChrome(); render(); } })
            : el('a', { href: a.url, target: '_blank', rel: 'noreferrer', class: 'mono', style: 'font-size:11px', text: 'Open' })
        ]));
      }
    } else if (state.drawerTab === 'qa') {
      body.appendChild(el('button', { type: 'button', class: 'btn btn-primary small', text: 'Run QA check', onclick: async () => { try { state.activeQa = await api('POST', '/api/qa', { project: proj }); render(); } catch (e) { toast(e.message, 'err'); } } }));
      if (state.activeQa) {
        const defs = state.activeQa.qa?.defects || [];
        body.appendChild(el('span', { class: 'tag ' + (state.activeQa.validation?.valid ? 'ok' : 'err'), text: `${state.activeQa.validation?.valid ? 'IR Valid' : 'IR Invalid'} · ${defs.length} defects` }));
        for (const d of defs) body.appendChild(el('div', { class: 'list-card', style: 'flex-direction:column;align-items:flex-start;gap:4px' }, [el('strong', { style: 'font-size:12px', text: d.code || 'Defect' }), el('span', { class: 'dim', style: 'font-size:12px', text: d.message || '' })]));
      }
    }
    return el('aside', { class: 'drawer', 'aria-label': 'Project inspector' }, [head, body]);
  }

  function renderProjects() {
    const q = state.projectQuery.trim().toLowerCase();
    const list = (state.overview?.projects || []).filter(p => !q || (p.name || p.id).toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
    const search = el('input', { type: 'search', value: state.projectQuery, placeholder: 'Search projects…', style: 'width:220px;height:32px' });
    search.addEventListener('input', () => { state.projectQuery = search.value; renderProjects(); const x = document.querySelector('.page-head input[type="search"]'); if (x) { x.focus(); x.setSelectionRange(state.projectQuery.length, state.projectQuery.length); } });
    const wrap = el('div', { class: 'page-wrap' }, [
      el('div', { class: 'page-head' }, [
        el('div', {}, [el('h1', { class: 'page-title', text: 'Projects' }), el('p', { class: 'page-sub', text: `${(state.overview?.projects || []).length} local productions` })]),
        el('div', { class: 'toolbar-row' }, [
          search,
          el('button', { type: 'button', class: 'icon-btn', title: 'Grid view', onclick: () => { state.projectLayout = 'grid'; renderProjects(); } }, svg(I.grid, 14)),
          el('button', { type: 'button', class: 'icon-btn', title: 'List view', onclick: () => { state.projectLayout = 'table'; renderProjects(); } }, svg(I.list, 14)),
          el('button', { type: 'button', class: 'btn btn-primary', onclick: () => npDialog.showModal() }, [svg(I.plus, 13), 'New project'])
        ])
      ])
    ]);
    if (!list.length) wrap.appendChild(el('div', { class: 'empty-state', text: 'No matching projects.' }));
    else if (state.projectLayout === 'grid') {
      wrap.appendChild(el('div', { class: 'proj-grid' }, list.map(p => {
        const bg = p.brandColors?.background || '#141418', fg = p.brandColors?.text || '#f4f4f5', acc = p.brandColors?.accent || p.brandColors?.primary || '#38bdf8';
        return el('article', { class: 'proj-card' }, [
          el('div', { class: 'proj-thumb', style: `background:radial-gradient(circle at 50% 40%, ${acc}22, transparent 70%), ${bg}`, onclick: async () => { await selectProject(p.id, false); state.view = 'studio'; state.drawerTab = 'preview'; syncChrome(); render(); } }, [
            el('span', { class: 'proj-thumb-pill', text: `${p.width || 1920}×${p.height || 1080}` }),
            el('div', { class: 'proj-thumb-title', style: `color:${fg}`, text: p.previewTitle || p.name || p.id }),
            el('div', { class: 'proj-thumb-line', style: `background:${acc}` })
          ]),
          el('div', { class: 'proj-card-body' }, [
            el('div', { class: 'proj-card-title', text: p.name || p.id }),
            el('div', { class: 'proj-card-meta' }, [
              el('span', { class: 'mono num', text: `${p.sceneCount} ${p.sceneCount === 1 ? 'scene' : 'scenes'} · ${p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—'}` }),
              p.deliveryStatus === 'accepted' ? el('span', { class: 'tag ok', text: 'accepted' }) : el('span', { class: 'tag', text: 'draft' })
            ])
          ])
        ]);
      })));
    } else {
      wrap.appendChild(el('div', { class: 'table-wrap' }, el('table', {}, [
        el('thead', {}, el('tr', {}, ['Project', 'Canvas', 'Scenes', 'Duration', 'Status', ''].map(h => el('th', { text: h })))),
        el('tbody', {}, list.map(p => el('tr', {}, [
          el('td', {}, [el('div', { style: 'font-weight:500', text: p.name || p.id }), el('div', { class: 'mono dim', text: p.id })]),
          el('td', { class: 'mono num', text: `${p.width || 1920}×${p.height || 1080}` }),
          el('td', { class: 'num', text: String(p.sceneCount ?? 0) }),
          el('td', { class: 'mono num', text: p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—' }),
          el('td', {}, el('span', { class: 'tag ' + (p.deliveryStatus === 'accepted' ? 'ok' : ''), text: p.deliveryStatus || 'draft' })),
          el('td', { style: 'text-align:right' }, el('button', { type: 'button', class: 'btn small', text: 'Open', onclick: async () => { await selectProject(p.id, false); state.view = 'studio'; state.drawerTab = 'preview'; syncChrome(); render(); } }))
        ])))
      ])));
    }
    root.replaceChildren(el('div', { class: 'page-scroll' }, wrap));
  }

  function renderWorkbench() {
    const ed = el('textarea', { class: 'ir-editor', 'aria-label': 'Canonical Video IR JSON' });
    ed.value = state.workbenchText || '{\n  "schemaVersion": "1.0.0"\n}';
    ed.addEventListener('input', () => { state.workbenchText = ed.value; });
    const run = async (ep, lbl) => { try { state.workbenchOut = await api('POST', ep, { project: JSON.parse(ed.value) }); toast(`${lbl} done.`, 'ok'); renderWorkbench(); } catch (e) { toast(e.message, 'err'); } };
    root.replaceChildren(el('div', { class: 'ir-layout' }, [
      el('div', { class: 'ir-pane' }, [
        el('div', { class: 'ir-bar' }, [el('span', { class: 'mono', text: state.activeProjectId ? `${state.activeProjectId}/project.json` : 'Unlinked IR' }), el('button', { type: 'button', class: 'btn small btn-primary', text: 'Save', onclick: async () => { if (!state.activeProjectId) return toast('Select a project first.', 'err'); try { const proj = JSON.parse(ed.value); state.workbenchOut = await api('PUT', '/api/projects/' + encodeURIComponent(state.activeProjectId), { project: proj }); state.activeProject = proj; toast('Saved.', 'ok'); renderWorkbench(); } catch (e) { toast(e.message, 'err'); } } })]),
        ed
      ]),
      el('div', { class: 'ir-pane' }, [
        el('div', { class: 'ir-bar' }, [el('div', { class: 'toolbar-row' }, [el('button', { type: 'button', class: 'btn small btn-ghost', text: 'Validate', onclick: () => run('/api/validate', 'Validation') }), el('button', { type: 'button', class: 'btn small btn-ghost', text: 'Route', onclick: () => run('/api/route', 'Routing') }), el('button', { type: 'button', class: 'btn small btn-ghost', text: 'QA', onclick: () => run('/api/qa', 'QA') })]), state.workbenchOut?.valid ? el('span', { class: 'tag ok', text: 'Valid' }) : null]),
        el('pre', { class: 'ir-out', text: state.workbenchOut ? JSON.stringify(state.workbenchOut, null, 2) : 'Run Validate, Route, or QA.' })
      ])
    ]));
  }

  function renderSettings() {
    const slots = state.providers?.slots || [];
    const nav = el('nav', { class: 'settings-nav', 'aria-label': 'Settings' }, [
      el('div', {}, [el('div', { class: 'settings-lbl', text: 'Providers & APIs' }), ...slots.map(s => el('button', { type: 'button', class: 'settings-item', 'aria-current': String(state.settingsTab === s.id), onclick: () => { state.settingsTab = s.id; renderSettings(); } }, [el('span', { text: s.label.replace(' / Stock', '').replace(', Chat & Agent Harness', ' & Chat') }), el('span', { class: 'dot ' + ((s.hasApiKey || s.hasAuthToken) ? 'ok' : 'idle') })]))]),
      el('div', {}, [
        el('div', { class: 'settings-lbl', text: 'System' }),
        el('button', { type: 'button', class: 'settings-item', 'aria-current': String(state.settingsTab === 'models'), onclick: () => { state.settingsTab = 'models'; renderSettings(); } }, [el('span', { text: 'Audio & Music Models' }), el('span', { class: 'dim mono', text: String((state.models?.models || []).length) })]),
        el('button', { type: 'button', class: 'settings-item', 'aria-current': String(state.settingsTab === 'engines'), onclick: () => { state.settingsTab = 'engines'; renderSettings(); } }, [el('span', { text: 'Engines & Diagnostics' }), el('span', { class: 'dot ' + (state.doctor?.missing?.length ? '' : 'ok') })])
      ])
    ]);
    const body = el('div', { class: 'settings-body' });
    if (state.settingsTab === 'models') body.appendChild(buildModelsPane());
    else if (state.settingsTab === 'engines') body.appendChild(buildEnginesPane());
    else { const slot = slots.find(s => s.id === state.settingsTab) || slots[0]; if (slot) body.appendChild(buildSlotPane(slot)); }
    root.replaceChildren(el('div', { class: 'settings-layout' }, [nav, body]));
  }

  function buildSlotPane(slot) {
    const pSel = el('select', {}, slot.providers.map(p => el('option', { value: p, text: p, selected: p === slot.provider })));
    const aSel = el('select', {}, ['auto', 'api-key', 'bearer', 'none'].map(m => el('option', { value: m, text: m, selected: m === slot.authMode })));
    const base = el('input', { type: 'url', class: 'mono', value: slot.baseUrl || '', placeholder: 'https://...' });
    const modListId = slot.id === 'llm' ? 'llm-model-datalist' : null;
    const mod = el('input', { type: 'text', class: 'mono', value: slot.model || '', placeholder: 'Model ID', ...(modListId ? { list: modListId } : {}) });
    const modDatalist = modListId ? el('datalist', { id: modListId }, state.llmModels.map(m => el('option', { value: m.id, text: m.label || m.id }))) : null;
    const key = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasApiKey ? 'Stored — enter to replace' : 'API key' });
    const tok = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasAuthToken ? 'Stored — enter to replace' : 'Bearer token' });
    const grid = el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Provider' }), pSel]),
      el('div', { class: 'field' }, [el('label', { text: 'Auth mode' }), aSel]),
      el('div', { class: 'field full' }, [el('label', { text: 'Base URL' }), base]),
      el('div', { class: 'field full' }, [el('label', {}, ['Model ID', slot.id === 'llm' ? el('button', { type: 'button', class: 'btn-ghost', style: 'font-size:11px;padding:1px 6px;border-radius:4px', text: 'Load live models', onclick: async () => {
        try {
          const r = await api('GET', '/api/chat/models');
          state.llmModels = r.models || [];
          renderSettings();
          toast(r.models?.length ? `Loaded ${r.models.length} live models.` : (r.warning || 'No models returned.'), r.models?.length ? 'ok' : '');
        } catch (e) { toast(e.message, 'err'); }
      } }) : null]), mod, modDatalist]),
      el('div', { class: 'field' }, [el('label', {}, ['API Key', el('span', { class: 'mono dim', text: slot.apiKeySecretName })]), key]),
      el('div', { class: 'field' }, [el('label', {}, ['Bearer Token', el('span', { class: 'mono dim', text: slot.authTokenSecretName })]), tok])
    ]);
    let trSel, mcpUrl, mcpTool, voiceIn, optIn;
    if (slot.supportsTransport) {
      trSel = el('select', {}, ['api', 'mcp'].map(t => el('option', { value: t, text: t, selected: t === slot.transport })));
      mcpUrl = el('input', { type: 'url', class: 'mono', value: slot.mcpUrl || '', placeholder: 'https://mcp.example.com/mcp' });
      mcpTool = el('input', { type: 'text', class: 'mono', value: slot.mcpTool || 'text_to_speech' });
      grid.append(el('div', { class: 'field' }, [el('label', { text: 'Transport' }), trSel]), el('div', { class: 'field' }, [el('label', { text: 'MCP Tool' }), mcpTool]), el('div', { class: 'field full' }, [el('label', { text: 'MCP URL' }), mcpUrl]));
    }
    if (slot.supportsVoice) { voiceIn = el('input', { type: 'text', class: 'mono', value: slot.voiceId || '', placeholder: 'Voice ID (optional)' }); grid.appendChild(el('div', { class: 'field full' }, [el('label', { text: 'Voice ID' }), voiceIn])); }
    if (slot.supportsOptIn) optIn = el('input', { type: 'checkbox', checked: Boolean(slot.enabled) });
    const hasVault = (slot.apiKeySource && slot.apiKeySource !== 'env') || (slot.authTokenSource && slot.authTokenSource !== 'env');
    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [el('div', {}, [el('h1', { text: slot.label }), el('p', { text: slot.description })]), el('div', { class: 'toolbar-row' }, [el('span', { class: 'tag ' + (slot.hasApiKey ? 'ok' : ''), text: 'Key: ' + (slot.hasApiKey ? slot.apiKeySource : 'unset') }), el('span', { class: 'tag ' + (slot.hasAuthToken ? 'ok' : ''), text: 'Bearer: ' + (slot.hasAuthToken ? slot.authTokenSource : 'unset') })])]),
      grid,
      el('div', { class: 'settings-foot' }, [
        slot.supportsOptIn ? el('label', { style: 'display:inline-flex;align-items:center;gap:8px;cursor:pointer' }, [optIn, 'Enable external calls']) : el('span', { class: 'dim mono', text: 'Vault: ' + (state.providers?.secretBackend || 'local') }),
        el('div', { class: 'toolbar-row' }, [
          el('button', { type: 'button', class: 'btn', text: 'Test', onclick: async () => { try { const r = await api('POST', '/api/providers/' + encodeURIComponent(slot.id) + '/test', {}); toast(`OK${r.modelCount !== undefined ? ` (${r.modelCount} models)` : ''}.`, 'ok'); } catch (e) { toast(e.message, 'err'); } } }),
          el('button', { type: 'button', class: 'btn btn-danger', text: 'Clear secrets', disabled: !hasVault, onclick: async () => { state.providers = await api('DELETE', '/api/providers/' + encodeURIComponent(slot.id) + '/secret?kind=all'); renderSettings(); toast('Secrets cleared.', 'ok'); } }),
          el('button', { type: 'button', class: 'btn btn-primary', text: 'Save', onclick: async () => {
            try {
              const patch = { provider: pSel.value, authMode: aSel.value, baseUrl: base.value.trim(), model: mod.value.trim() };
              if (slot.supportsOptIn) patch.enabled = optIn.checked;
              if (slot.supportsTransport) { patch.transport = trSel.value; patch.mcpUrl = mcpUrl.value.trim(); patch.mcpTool = mcpTool.value.trim(); }
              if (slot.supportsVoice) patch.voiceId = voiceIn.value.trim();
              if (key.value.trim()) patch.apiKey = key.value.trim();
              if (tok.value.trim()) patch.authToken = tok.value.trim();
              state.providers = await api('PUT', '/api/providers', { slots: { [slot.id]: patch } });
              if (slot.id === 'llm') api('GET', '/api/chat/models').then(r => { state.llmModels = r.models || []; }).catch(() => {});
              renderSettings(); toast('Saved.', 'ok');
            } catch (e) { toast(e.message, 'err'); }
          } })
        ])
      ])
    ]);
  }

  function buildModelsPane() {
    const models = state.models?.models || [];
    const vis = state.modelCategory === 'all' ? models : models.filter(m => m.category === state.modelCategory);
    const idIn = el('input', { type: 'text', class: 'mono', placeholder: 'my-music-model' });
    const nameIn = el('input', { type: 'text', placeholder: 'Display name' });
    const catIn = el('select', {}, ['music', 'sfx', 'voice'].map(c => el('option', { value: c, text: c })));
    const urlIn = el('input', { type: 'url', class: 'mono', placeholder: 'https://.../model.safetensors' });
    const licIn = el('input', { type: 'text', placeholder: 'Apache-2.0' });
    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: 'Audio & Music Models' }), el('p', { text: 'Opt-in only — Kokoro and large music models are not installed by default.' })]),
        el('div', { class: 'toolbar-row' }, [['all', 'All'], ['music', 'Music'], ['sfx', 'SFX'], ['voice', 'Voice']].map(([id, lbl]) => el('button', { type: 'button', class: 'c-pill', 'aria-pressed': String(state.modelCategory === id), text: lbl, onclick: () => { state.modelCategory = id; renderSettings(); } })))
      ]),
      el('div', { class: 'model-list' }, vis.map(m => {
        const directIn = m.downloadKind === 'external-repo' ? el('input', { type: 'url', class: 'mono', placeholder: 'Direct HTTPS file URL (optional)' }) : null;
        return el('div', { class: 'model-row' }, [
          el('div', { class: 'model-top' }, [el('div', {}, [el('div', { style: 'font-weight:600', text: m.name }), el('div', { class: 'muted', style: 'font-size:12px', text: m.usage })]), el('div', { class: 'toolbar-row' }, [el('span', { class: 'tag', text: m.sizeLabel }), el('span', { class: 'tag ' + (m.installed ? 'ok' : ''), text: m.installed ? 'Installed' : 'Not installed' })])]),
          el('div', { class: 'dim', style: 'font-size:11.5px', text: `${m.vramHint} · ${m.license}` }),
          m.downloadKind !== 'builtin' ? el('div', { class: 'model-ops' }, [
            directIn || el('span', { class: 'dim mono', style: 'flex:1', text: m.downloadKind === 'filmcraft-tts' ? 'Optional FilmCraft package' : 'Opt-in download' }),
            (m.installed || !m.builtin) ? el('button', { type: 'button', class: 'btn small btn-danger', text: m.installed ? 'Remove' : 'Delete', onclick: async () => { state.models = await api('DELETE', '/api/models/' + encodeURIComponent(m.id) + (!m.builtin ? '?entry=true' : '')); renderSettings(); toast('Removed.', 'ok'); } }) : null,
            !m.installed ? el('button', { type: 'button', class: 'btn small btn-primary', text: 'Download', onclick: async () => { try { await api('POST', '/api/models/' + encodeURIComponent(m.id) + '/download', directIn?.value.trim() ? { downloadUrl: directIn.value.trim() } : {}); state.models = await api('GET', '/api/models'); renderSettings(); toast('Downloaded.', 'ok'); } catch (e) { toast(e.message, 'err'); } } }) : null
          ]) : null
        ]);
      })),
      el('details', { class: 'trace-row', style: 'margin-top:16px' }, [
        el('summary', { style: 'color:var(--text-2);font-weight:500', text: '+ Register custom model download URL' }),
        el('div', { class: 'trace-body', style: 'font-family:var(--font-ui);white-space:normal' }, [
          el('div', { class: 'form-grid' }, [el('div', { class: 'field' }, [el('label', { text: 'ID' }), idIn]), el('div', { class: 'field' }, [el('label', { text: 'Name' }), nameIn]), el('div', { class: 'field' }, [el('label', { text: 'Category' }), catIn]), el('div', { class: 'field' }, [el('label', { text: 'License' }), licIn]), el('div', { class: 'field full' }, [el('label', { text: 'Direct HTTPS URL' }), urlIn])]),
          el('div', { style: 'display:flex;justify-content:flex-end;margin-top:12px' }, el('button', { type: 'button', class: 'btn btn-primary small', text: 'Add model', onclick: async () => { try { state.models = await api('POST', '/api/models', { id: idIn.value.trim(), name: nameIn.value.trim(), category: catIn.value, downloadUrl: urlIn.value.trim(), license: licIn.value.trim() }); renderSettings(); toast('Added.', 'ok'); } catch (e) { toast(e.message, 'err'); } } }))
        ])
      ])
    ]);
  }

  function buildEnginesPane() {
    const d = state.doctor; const rows = [];
    if (d) {
      for (const c of d.checks || []) rows.push({ name: c.name, ok: Boolean(c.available), ver: c.version || '—' });
      if (d.npmPackages?.hyperframes) rows.push({ name: 'HyperFrames', ok: Boolean(d.npmPackages.hyperframes.installed), ver: d.npmPackages.hyperframes.version || '—' });
      if (d.hyperframesBrowser) rows.push({ name: 'HyperFrames Browser', ok: Boolean(d.hyperframesBrowser.prepared), ver: d.hyperframesBrowser.source || 'not prepared' });
      if (d.craft?.effectcraft) rows.push({ name: 'EffectCraft CLI', ok: Boolean(d.craft.effectcraft.installed), ver: d.craft.effectcraft.version || '—' });
      if (d.craft?.filmcraft) rows.push({ name: 'FilmCraft CLI', ok: Boolean(d.craft.filmcraft.installed), ver: d.craft.filmcraft.version || '—' });
    }
    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [el('div', {}, [el('h1', { text: 'Engines & Diagnostics' }), el('p', { text: 'Craft-only local toolchain status.' })]), el('button', { type: 'button', class: 'btn', text: 'Re-run check', onclick: async () => { state.doctor = await api('GET', '/api/doctor'); syncChrome(); renderSettings(); toast('Updated.', 'ok'); } })]),
      d ? el('div', { class: 'table-wrap' }, el('table', {}, [el('thead', {}, el('tr', {}, ['Component', 'Status', 'Version'].map(h => el('th', { text: h })))), el('tbody', {}, rows.map(r => el('tr', {}, [el('td', { style: 'font-weight:500', text: r.name }), el('td', {}, el('span', { class: 'tag ' + (r.ok ? 'ok' : 'err'), text: r.ok ? 'Ready' : 'Missing' })), el('td', { class: 'mono dim', text: r.ver })])))])) : el('div', { class: 'empty-state', text: 'Probing engines…' })
    ]);
  }

  function openPalette() {
    if (!state.token) return; cmdSearch.value = ''; renderCmds('');
    if (!cmdDialog.open) cmdDialog.showModal(); cmdSearch.focus();
  }
  function renderCmds(q) {
    const n = q.trim().toLowerCase();
    const items = [
      { label: 'New thread', hint: 'Ctrl+N', run: () => createNewThread() },
      { label: 'New project', hint: 'Project', run: () => npDialog.showModal() },
      { label: 'Toggle Preview drawer', hint: 'Ctrl+P', run: () => { state.view = 'studio'; state.drawerTab = state.drawerTab ? null : 'preview'; syncChrome(); render(); } },
      { label: 'Toggle light / dark theme', hint: 'Theme', run: () => { const next = document.body.dataset.theme === 'dark' ? 'light' : 'dark'; document.body.dataset.theme = next; localStorage.setItem(THEME_KEY, next); } },
      { label: 'Projects', hint: 'View', run: () => { state.view = 'projects'; syncChrome(); render(); } },
      { label: 'IR Editor', hint: 'View', run: () => { state.view = 'workbench'; syncChrome(); render(); } },
      { label: 'Settings: Providers', hint: 'Settings', run: () => { state.view = 'settings'; state.settingsTab = 'llm'; syncChrome(); render(); } },
      { label: 'Settings: Audio Models', hint: 'Settings', run: () => { state.view = 'settings'; state.settingsTab = 'models'; syncChrome(); render(); } },
      { label: 'Settings: Engines', hint: '/doctor', run: () => { state.view = 'settings'; state.settingsTab = 'engines'; syncChrome(); render(); } },
      ...(state.overview?.projects || []).map(p => ({ label: `Open ${p.name || p.id}`, hint: p.id, run: async () => { await selectProject(p.id, false); state.view = 'studio'; syncChrome(); render(); } }))
    ].filter(x => !n || x.label.toLowerCase().includes(n) || x.hint.toLowerCase().includes(n));
    cmdList.replaceChildren(...items.map(x => el('li', {}, el('button', { type: 'button', onclick: () => { cmdDialog.close(); x.run(); } }, [el('span', { text: x.label }), el('span', { class: 'mono dim', text: x.hint })]))));
  }
  cmdSearch.addEventListener('input', () => renderCmds(cmdSearch.value));
  cmdSearch.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (e.isComposing || e.keyCode === 229) return; cmdList.querySelector('button')?.click(); } });

  // Global wiring
  document.getElementById('sb-collapse-btn').addEventListener('click', () => { state.sidebarOpen = false; syncChrome(); });
  document.getElementById('sb-open-btn').addEventListener('click', () => { state.sidebarOpen = true; syncChrome(); });
  document.getElementById('home-brand-btn').addEventListener('click', () => { state.view = 'studio'; syncChrome(); render(); });
  document.getElementById('sb-new-thread-btn').addEventListener('click', () => createNewThread());
  document.getElementById('sb-search-btn').addEventListener('click', openPalette);
  document.getElementById('theme-toggle-btn').addEventListener('click', () => {
    const next = document.body.dataset.theme === 'dark' ? 'light' : 'dark';
    document.body.dataset.theme = next; localStorage.setItem(THEME_KEY, next);
  });
  for (const b of document.querySelectorAll('[data-nav]')) {
    b.addEventListener('click', () => { state.view = b.dataset.nav; syncChrome(); render(); });
  }
  for (const p of drawerPills.querySelectorAll('[data-drawer]')) {
    p.addEventListener('click', () => { state.drawerTab = state.drawerTab === p.dataset.drawer ? null : p.dataset.drawer; syncChrome(); render(); });
  }
  authStatusBtn.addEventListener('click', () => unlockDialog.showModal());
  document.getElementById('np-cancel-btn').addEventListener('click', () => npDialog.close());
  npForm.addEventListener('submit', async e => {
    e.preventDefault(); const fd = new FormData(npForm);
    try {
      const created = await api('POST', '/api/projects', { id: String(fd.get('id') || '').trim(), name: String(fd.get('name') || '').trim(), templateId: String(fd.get('templateId') || 'blank') });
      npDialog.close(); npForm.reset(); state.overview = await api('GET', '/api/overview');
      await selectProject(created.id, false); state.view = 'studio'; syncChrome(); render(); toast(`Created ${created.id}.`, 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });
  unlockForm.addEventListener('submit', e => {
    e.preventDefault(); const t = unlockInput.value.trim(); if (!t) return;
    sessionStorage.setItem(TOKEN_KEY, t); state.token = t; unlockInput.value = ''; unlockDialog.close(); bootstrap();
  });
  document.addEventListener('keydown', e => {
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); createNewThread(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); state.sidebarOpen = !state.sidebarOpen; syncChrome(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && state.view === 'studio') { e.preventDefault(); state.drawerTab = state.drawerTab ? null : 'preview'; syncChrome(); render(); }
    else if (e.code === 'Space' && !typing && state.drawerTab === 'preview' && !cmdDialog.open && !npDialog.open) { e.preventDefault(); togglePlayback(); }
  });
  if (desktop?.onMenuAction) {
    desktop.onMenuAction(a => {
      if (a === 'command-palette') openPalette();
      else if (a === 'new-chat') createNewThread();
      else if (a === 'new-project') npDialog.showModal();
      else if (a === 'view-providers') { state.view = 'settings'; state.settingsTab = 'llm'; syncChrome(); render(); }
      else if (a === 'view-models') { state.view = 'settings'; state.settingsTab = 'models'; syncChrome(); render(); }
      else if (a === 'run-doctor') { state.view = 'settings'; state.settingsTab = 'engines'; syncChrome(); render(); }
    });
  }
  bootstrap();
})();
