// Motion Studio — Codex-Inspired Agent Command Center & Live Video Studio
// Zero external dependencies, zero innerHTML on untrusted data, IME-safe Enter,
// dark + light calibrated themes, full-height project-grouped thread sidebar,
// centered floating composer, and collapsible right Preview / Files / QA drawer.

import { buildAgentProfilesPane, buildIntegrationsPane, buildMcpTokensAndExposureSection, buildSkillsRegistryPane } from './settings-extensions.js';
import { buildCraftSettingsPane } from './craft-settings-ext.js';
import { buildVisualEditor } from './editor.js';
import { buildAiWorkspaceBar } from './ai-workspace-ext.js';
import { mountRenderQueueButton } from './render-queue-ext.js';
import { mountMcpGovernanceButton } from './mcp-governance-ext.js';
import { mountVoiceStudioButton } from './voice-studio-ext.js';
import { mountProductionWorkspaceButton } from './production-workspace-ext.js';
import {
  attachFrameAnnotator,
  buildComposerTelemetry,
  buildInlineMediaGallery,
  buildScopesPanel,
  estimateContextPercent,
  formatContextTokens
} from './rich-studio-ext.js';

(() => {
  const TOKEN_KEY = 'ms_runtime_token';
  const THEME_KEY = 'ms_theme';
  const desktop = window.motionStudioDesktop || null;
  if (desktop) document.body.classList.add('desktop', desktop.platform === 'darwin' ? 'desktop-mac' : 'desktop-win');

  const savedTheme = localStorage.getItem(THEME_KEY) || 'light';
  const initialTheme = savedTheme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = initialTheme;
  document.body.dataset.theme = initialTheme;
  const themeMetaInit = document.querySelector('meta[name="theme-color"]');
  if (themeMetaInit) themeMetaInit.setAttribute('content', initialTheme === 'dark' ? '#111110' : '#ffffff');
  try { desktop?.setTitlebarTheme?.(initialTheme); } catch {}

  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, d) => { const r = d.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
    for (const d of document.querySelectorAll('dialog[closedby="any"]')) {
      let down = false;
      d.addEventListener('pointerdown', e => { down = outside(e, d); });
      d.addEventListener('pointerup', e => { if (down && outside(e, d)) d.close(); });
    }
  }

  const SIDEBAR_W_KEY = 'ms_sidebar_w';
  const DRAWER_W_KEY = 'ms_drawer_w';
  const PREFS_KEY = 'ms_prefs';
  const DEFAULT_PREFS = {
    defaultMode: 'build',
    defaultPerm: 'ask',
    streamPace: 'smooth',
    safeGuidesDefault: false,
    defaultProjectLayout: 'grid'
  };
  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return {
        defaultMode: raw.defaultMode === 'plan' ? 'plan' : 'build',
        defaultPerm: raw.defaultPerm === 'allow-workspace' ? 'allow-workspace' : 'ask',
        streamPace: ['smooth', 'fast', 'instant'].includes(raw.streamPace) ? raw.streamPace : 'smooth',
        safeGuidesDefault: Boolean(raw.safeGuidesDefault),
        defaultProjectLayout: raw.defaultProjectLayout === 'table' ? 'table' : 'grid'
      };
    } catch { return { ...DEFAULT_PREFS }; }
  }
  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs)); } catch {}
  }
  const prefs = loadPrefs();
  const clampNumber = (value, min, max, fallback) => {
    if (value === null || value === undefined || value === '') return fallback;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  function readInitialBrowserToken() {
    if (desktop) return '';
    // One-time URL fragment bootstrap (#token=...) stripped immediately before any fetch.
    const rawHash = location.hash || '';
    const m = /^#token=([A-Za-z0-9._\-]{16,512})$/.exec(rawHash);
    if (m) {
      history.replaceState(null, '', location.pathname + location.search);
      sessionStorage.setItem(TOKEN_KEY, m[1]);
      return m[1];
    }
    return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';
  }
  function clearStoredBrowserToken() {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  }
  const initialRaw = document.body.dataset.initialView || 'studio';
  const state = {
    token: readInitialBrowserToken(),
    approvalPublicKey: null,
    view: initialRaw === 'models' || initialRaw === 'providers' ? 'settings' : initialRaw,
    lastNonSettingsView: 'studio',
    settingsTab: initialRaw === 'models' ? 'models' : (initialRaw === 'providers' ? 'llm' : 'general'),
    prefs,
    settingsInfo: null,
    settingsInfoError: null,
    mcpServers: null,
    mcpClientTab: 'claude',
    mcpProbeResults: {},
    mcpEditingId: null,
    providerEditing: {},
    fetchedModels: {},
    modelContextWindows: {},
    pendingContextFetches: new Set(),
    skillsList: null,
    selectedSkillId: null,
    skillDraft: null,
    skillSearch: '',
    sidebarOpen: true,
    sidebarW: clampNumber(localStorage.getItem(SIDEBAR_W_KEY), 200, 420, 256),
    drawerTab: null, // null = serene centered Codex canvas; 'preview' | 'files' | 'qa'
    drawerW: clampNumber(localStorage.getItem(DRAWER_W_KEY), 320, 720, 450),
    composerDrafts: new Map(),
    workbenchDirty: false,
    streamSessionId: null,
    streamCancelling: false,
    streamLiveTimer: null,
    partialReply: null,
    actionBusy: false,
    cmdItems: [],
    cmdIndex: 0,
    expandedProjects: new Set(),
    projectQuery: '',
    projectLayout: prefs.defaultProjectLayout,
    safeGuides: prefs.safeGuidesDefault,
    playFrame: 0,
    playing: false,
    rafId: null,
    lastTick: 0,
    selectedSceneIdx: 0,
    selectedMediaRel: null,
    overview: null,
    doctor: null,
    doctorError: null,
    bootstrapError: null,
    videoErrorUrl: null,
    videoCookieRetried: false,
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
    thinkUserOpen: null,
    streamStartedAt: 0,
    streamTickTimer: null,
    streamDrainTimer: null,
    streamDoneReceived: false,
    optimisticUser: null,
    lastDurationByMsg: new Map(),
    showScopes: false,
    annotating: false,
    enginesMenuOpen: false,
    heroStripDismissed: false,
    lastTokPerSec: null,
    streamLiveTokPerSec: null,
    lastError: null,
    lastNotice: null,
    projectSeq: 0,
    sessionSeq: 0,
    opLogOps: [],
    craftSessions: [],
    opLogStreamAbort: null,
    opLogStreamProject: null,
    engineFrameUrl: null,
    engineFrameApp: 'effectcraft',
    craftBridgeInputs: { effectcraft: '', filmcraft: '' }
  };

  const shell = document.getElementById('app');
  const sbTree = document.getElementById('sb-tree');
  const sbOpenBtn = document.getElementById('sb-open-btn');
  const headerTitle = document.getElementById('header-title');
  const headerProjPill = document.getElementById('header-proj-pill');
  const headerProjSep = document.getElementById('header-proj-sep');
  const headerStatusPill = document.getElementById('header-status-pill');
  const headerStatusDot = document.getElementById('header-status-dot');
  const headerStatusText = document.getElementById('header-status-text');
  const sbProjSelect = document.getElementById('sb-proj-select');
  const drawerPills = document.getElementById('drawer-pills');
  const authStatusBtn = document.getElementById('auth-status-btn');
  const settingsCloseBtn = document.getElementById('settings-close-btn');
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
    shield: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z'],
    more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01']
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

  function reportError(err) {
    const message = err?.message || String(err || 'Something went wrong.');
    toast(message, 'err');
  }
  // Wraps an async event handler so rejected promises never surface as unhandled rejections.
  function runAction(fn) {
    return async (...args) => {
      try { return await fn(...args); } catch (err) { reportError(err); }
    };
  }
  // Disables a control while an async task is in flight (prevents double submits / double approvals).
  async function withBusy(btn, task) {
    if (btn && btn.disabled) return;
    if (btn) {
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      if (btn.dataset && !btn.dataset.label) btn.dataset.label = btn.textContent || '';
    }
    try {
      return await task();
    } catch (err) {
      reportError(err);
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
      }
    }
  }
  window.addEventListener('unhandledrejection', event => {
    event.preventDefault();
    reportError(event.reason);
  });

  function formatBytes(n) {
    if (!Number.isFinite(n)) return '—';
    return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  }
  function fmtTc(frame, fpsNum = 30, fpsDen = 1) {
    const f = Math.max(0, Number(frame) || 0);
    const num = Number(fpsNum) > 0 ? Number(fpsNum) : 30;
    const den = Number(fpsDen) > 0 ? Number(fpsDen) : 1;
    const fps = num / den; // keep rational fps (e.g. 30000/1001 = 29.97) instead of forcing an integer
    const totalSeconds = f / fps;
    const whole = Math.floor(totalSeconds + 1e-9);
    const ff = Math.max(0, Math.min(Math.ceil(fps) - 1, Math.floor((totalSeconds - whole) * fps + 1e-6)));
    const ss = whole % 60;
    const mm = Math.floor(whole / 60);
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
    let fence = false, fLang = '', fBuf = [], list = null, listTag = '';
    const flushList = () => { if (list) { frag.appendChild(list); list = null; listTag = ''; } };
    const appendCodeBlock = (lang, code) => {
      const copyBtn = el('button', {
        type: 'button', class: 'btn-ghost', style: 'font-size:11px;padding:1px 7px;border-radius:4px',
        text: 'Copy',
        onclick: e => {
          copyText(code, 'Code copied.');
          const b = e.currentTarget; b.textContent = 'Copied';
          setTimeout(() => { if (b.isConnected) b.textContent = 'Copy'; }, 1200);
        }
      });
      frag.appendChild(el('div', { class: 'ai-code-block' }, [
        el('div', { class: 'ai-code-head' }, [el('span', { class: 'mono', text: lang || 'code' }), copyBtn]),
        el('pre', {}, el('code', { text: code }))
      ]));
    };
    const isTableSep = line => /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
    const parseRow = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const fenceMatch = /^\s*```([\w+-]*)\s*$/.exec(line);
      if (fenceMatch) {
        flushList();
        if (fence) { appendCodeBlock(fLang, fBuf.join('\n')); fBuf = []; fLang = ''; fence = false; }
        else { fence = true; fLang = fenceMatch[1] || ''; }
        continue;
      }
      if (fence) { fBuf.push(line); continue; }
      if (/^\s*---+\s*$/.test(line)) { flushList(); frag.appendChild(el('hr')); continue; }
      const hMatch = /^(#{1,4})\s+(.+)$/.exec(line);
      if (hMatch) {
        flushList();
        const hd = el('h' + hMatch[1].length);
        appendInlineMd(hd, hMatch[2]);
        frag.appendChild(hd);
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        flushList();
        const headers = parseRow(line);
        const thead = el('thead', {}, el('tr', {}, headers.map(c => { const th = el('th'); appendInlineMd(th, c); return th; })));
        const tbody = el('tbody');
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          const cells = parseRow(lines[i]);
          tbody.appendChild(el('tr', {}, headers.map((_, ci) => { const td = el('td'); appendInlineMd(td, cells[ci] || ''); return td; })));
          i += 1;
        }
        i -= 1;
        frag.appendChild(el('div', { class: 'ai-table-wrap' }, el('table', { class: 'ai-table' }, [thead, tbody])));
        continue;
      }
      const bq = /^\s*>\s?(.*)$/.exec(line);
      if (bq) { flushList(); const q = el('blockquote'); appendInlineMd(q, bq[1]); frag.appendChild(q); continue; }
      const olMatch = /^\s*\d+[.)]\s+(.+)$/.exec(line);
      if (olMatch) {
        if (!list || listTag !== 'ol') { flushList(); list = el('ol'); listTag = 'ol'; }
        const li = el('li'); appendInlineMd(li, olMatch[1]); list.appendChild(li); continue;
      }
      const ulMatch = /^\s*[-*]\s+(.+)$/.exec(line);
      if (ulMatch) {
        if (!list || listTag !== 'ul') { flushList(); list = el('ul'); listTag = 'ul'; }
        const li = el('li'); appendInlineMd(li, ulMatch[1]); list.appendChild(li); continue;
      }
      flushList();
      if (!line.trim()) continue;
      const p = el('p'); appendInlineMd(p, line); frag.appendChild(p);
    }
    if (fence && fBuf.length) appendCodeBlock(fLang, fBuf.join('\n'));
    flushList();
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
  const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  function safeHex(value, fallback) {
    return typeof value === 'string' && HEX_COLOR.test(value.trim()) ? value.trim() : fallback;
  }
  function withAlpha(hex, alphaHex = '22') {
    const clean = String(hex).replace('#', '');
    const rgb = clean.length <= 4
      ? clean.slice(0, 3).split('').map(c => c + c).join('')
      : clean.slice(0, 6);
    return '#' + rgb + alphaHex;
  }
  const PREVIEW_EASINGS = {
    linear: t => t,
    none: t => t,
    'power1.out': t => 1 - (1 - t),
    'power2.out': t => 1 - (1 - t) ** 2,
    'power3.out': t => 1 - (1 - t) ** 3,
    'power4.out': t => 1 - (1 - t) ** 4,
    'back.out(1.7)': t => { const c = 1.70158; return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2; },
    'sine.out': t => Math.sin((t * Math.PI) / 2),
    'circ.out': t => Math.sqrt(Math.max(0, 1 - (t - 1) ** 2))
  };
  const previewImageCache = new Map();
  const previewJsonCache = new Map();

  function mediaUrlForAsset(proj, asset) {
    if (!asset?.uri || !state.activeProjectId) return null;
    const encoded = String(asset.uri).replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
    return `/api/projects/${encodeURIComponent(state.activeProjectId)}/media/${encoded}`;
  }
  function assetById(proj, id) {
    if (!id) return null;
    return (Array.isArray(proj?.assets) ? proj.assets : []).find(a => a?.id === id) || null;
  }
  function loadPreviewImage(url, onReady) {
    let entry = previewImageCache.get(url);
    if (!entry) {
      const img = new Image();
      entry = { status: 'loading', img };
      previewImageCache.set(url, entry);
      img.onload = () => { entry.status = 'loaded'; if (typeof onReady === 'function') onReady(); };
      img.onerror = () => { entry.status = 'error'; };
      img.src = url;
    }
    return entry;
  }
  function loadPreviewJson(url, onReady) {
    let entry = previewJsonCache.get(url);
    if (!entry) {
      entry = { status: 'loading', data: null };
      previewJsonCache.set(url, entry);
      fetch(url, { headers: state.token ? { Authorization: 'Bearer ' + state.token } : {} })
        .then(r => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
        .then(data => { entry.data = data; entry.status = 'loaded'; if (typeof onReady === 'function') onReady(); })
        .catch(() => { entry.status = 'error'; });
    }
    return entry;
  }
  function sceneAtFrame(meta, frame) {
    const scenes = meta.scenes;
    if (!scenes.length) return { scene: null, index: -1, localFrame: 0 };
    let cursor = 0;
    for (let i = 0; i < scenes.length; i++) {
      const sc = scenes[i];
      const start = Number.isFinite(sc?.startFrame) ? sc.startFrame : cursor;
      const dur = Math.max(1, Number(sc?.durationFrames) || 30);
      if (frame >= start && frame < start + dur) return { scene: sc, index: i, localFrame: frame - start };
      cursor = Math.max(cursor, start + dur);
    }
    const idx = frame < 0 ? 0 : scenes.length - 1;
    const sc = scenes[idx];
    const start = Number.isFinite(sc?.startFrame) ? sc.startFrame : 0;
    return { scene: sc, index: idx, localFrame: Math.max(0, frame - start) };
  }
  function layerMotion(layer, layerFrame, sceneDur, cw, ch) {
    const motion = layer?.motion || {};
    const preset = typeof motion.preset === 'string' ? motion.preset : 'none';
    const dur = Math.max(1, Number(motion.durationFrames) || Math.min(24, sceneDur));
    const delay = Math.max(0, Number(motion.delayFrames) || 0);
    const raw = Math.max(0, Math.min(1, (layerFrame - delay) / dur));
    const easeFn = PREVIEW_EASINGS[motion.easing] || PREVIEW_EASINGS['power2.out'];
    const e = easeFn(raw);
    const out = { dx: 0, dy: 0, scale: 1, rot: 0, alpha: 1 };
    if (preset === 'fade') out.alpha = e;
    else if (preset === 'fade-up') { out.alpha = e; out.dy = (1 - e) * ch * 0.06; }
    else if (preset === 'slide-up') out.dy = (1 - e) * ch * 0.12;
    else if (preset === 'slide-left') out.dx = -(1 - e) * cw * 0.12;
    else if (preset === 'slide-right') out.dx = (1 - e) * cw * 0.12;
    else if (preset === 'zoom') { out.scale = 0.86 + 0.14 * e; out.alpha = Math.min(1, e * 1.4); }
    else if (preset === 'rotate') { out.rot = (1 - e) * -0.22; out.alpha = e; }
    else if (preset === 'float') out.dy = Math.sin((layerFrame / Math.max(8, dur * 2)) * Math.PI * 2) * ch * 0.012;
    else if (preset === 'pulse') out.scale = 1 + Math.sin(raw * Math.PI) * 0.045;
    return out;
  }
  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
  function wrapCanvasLines(ctx, text, maxWidth, maxLines) {
    const paragraphs = String(text).split(/\r?\n/);
    const lines = [];
    for (const para of paragraphs) {
      const words = para.split(/\s+/).filter(Boolean);
      if (!words.length) { lines.push(''); continue; }
      let line = '';
      for (const word of words) {
        const candidate = line ? line + ' ' + word : word;
        if (line && ctx.measureText(candidate).width > maxWidth) {
          lines.push(line);
          line = word;
        } else line = candidate;
      }
      if (line) lines.push(line);
    }
    if (maxLines > 0 && lines.length > maxLines) {
      const kept = lines.slice(0, maxLines);
      let last = kept[maxLines - 1] || '';
      while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
      kept[maxLines - 1] = last.replace(/\s+$/, '') + '…';
      return kept;
    }
    return lines;
  }
  function drawPlaceholder(ctx, x, y, w, h, label, labelColor) {
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.045)';
    roundRectPath(ctx, x, y, w, h, Math.max(2, Math.min(w, h) * 0.06));
    ctx.fill();
    ctx.setLineDash([Math.max(2, w * 0.02), Math.max(2, w * 0.015)]);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = labelColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fs = Math.max(5, Math.min(h * 0.2, w * 0.07, 13));
    ctx.font = `600 ${fs}px "Segoe UI Variable Text", system-ui, sans-serif`;
    ctx.fillText(String(label).slice(0, 48), x + w / 2, y + h / 2, Math.max(1, w * 0.9));
    ctx.restore();
  }

  function drawSceneFrame(canvas, proj, frame) {
    const meta = projectMeta(proj);
    const { w, h, totalFrames } = meta;
    // Preserve the project's real aspect ratio in the backing bitmap (no min-width clamp / stretching).
    const maxDim = 480;
    const aspect = Math.max(0.05, w / Math.max(1, h));
    const cw = aspect >= 1 ? maxDim : Math.max(1, Math.round(maxDim * aspect));
    const ch = aspect >= 1 ? Math.max(1, Math.round(maxDim / aspect)) : maxDim;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const bw = Math.max(1, Math.round(cw * dpr));
    const bh = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    const colors = proj?.brand?.colors || {};
    const bgHex = safeHex(colors.background, '#101013');
    const accHex = safeHex(colors.accent || colors.primary, '#38bdf8');
    const txtHex = safeHex(colors.text, '#f4f4f5');

    const { scene: activeScene, localFrame } = sceneAtFrame(meta, frame);
    const sceneDur = Math.max(1, Number(activeScene?.durationFrames) || 30);
    const s = cw / Math.max(1, w); // uniform scale because the bitmap preserves aspect ratio
    const redraw = () => { if (document.getElementById('stage-canvas')) syncPlayUi(); };

    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, cw, ch);

    let drewContent = false;
    for (const layer of activeScene?.layers || []) {
      if (!layer || typeof layer !== 'object') continue;
      const kind = layer.kind || layer.type || '';
      if (kind === 'audio') continue; // audio has no visual surface
      const lStart = Number.isFinite(layer.startFrame) && layer.startFrame >= 0 ? layer.startFrame : 0;
      const lDur = Number.isFinite(layer.durationFrames) && layer.durationFrames > 0 ? layer.durationFrames : sceneDur;
      if (localFrame < lStart || localFrame >= lStart + lDur) continue; // layer is outside its time range
      const layerFrame = localFrame - lStart;
      const tr = layer.transform || {};
      const lx = (Number.isFinite(tr.x) ? tr.x : 0) * s;
      const ly = (Number.isFinite(tr.y) ? tr.y : 0) * s;
      const lw = Math.max(1, (Number.isFinite(tr.width) ? tr.width : Math.round(w * 0.84)) * s);
      const lh = Math.max(1, (Number.isFinite(tr.height) ? tr.height : Math.round(h * 0.2)) * s);
      const mot = layerMotion(layer, layerFrame, sceneDur, cw, ch);
      const opacity = Math.max(0, Math.min(1, (Number.isFinite(layer.opacity) ? layer.opacity : 1) * mot.alpha));
      if (opacity <= 0.001) continue;

      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.translate(lx + lw / 2 + mot.dx, ly + lh / 2 + mot.dy);
      if (mot.rot) ctx.rotate(mot.rot);
      if (mot.scale !== 1) ctx.scale(mot.scale, mot.scale);
      const x = -lw / 2, y = -lh / 2;

      if (kind === 'shape') {
        const style = layer.style || {};
        ctx.fillStyle = safeHex(style.backgroundColor || style.fill || style.color, 'rgba(255,255,255,0.06)');
        const radius = Number(style.borderRadius) > 0 ? Number(style.borderRadius) * s : 0;
        if (radius > 0) { roundRectPath(ctx, x, y, lw, lh, radius); ctx.fill(); }
        else ctx.fillRect(x, y, lw, lh);
        if (style.borderColor) {
          ctx.strokeStyle = safeHex(style.borderColor, 'rgba(255,255,255,0.2)');
          ctx.lineWidth = 1;
          ctx.strokeRect(x, y, lw, lh);
        }
        drewContent = true;
      } else if (kind === 'text') {
        const ty = layer.typography || {};
        const txt = typeof layer.content === 'string' ? layer.content : (layer.content?.text || layer.text || '');
        if (txt) {
          const sizePx = Math.max(1, (Number(ty.sizePx) || 48) * s);
          const weight = Math.max(100, Math.min(900, Number(ty.weight) || 600));
          const lineHeight = Math.max(0.6, Number(ty.lineHeight) || 1.15);
          const family = typeof ty.family === 'string' && ty.family.trim()
            ? `"${ty.family.replace(/["\\]/g, '')}", "Segoe UI Variable Display", system-ui, sans-serif`
            : '"Segoe UI Variable Display", system-ui, sans-serif';
          ctx.font = `${weight} ${sizePx}px ${family}`;
          if ('letterSpacing' in ctx) ctx.letterSpacing = `${((Number(ty.tracking) || 0) * s).toFixed(2)}px`;
          ctx.fillStyle = safeHex(layer.style?.color || ty.color, txtHex);
          ctx.textBaseline = 'top';
          const align = ty.alignment === 'center' || ty.alignment === 'right' ? ty.alignment : 'left';
          ctx.textAlign = align;
          const tx = align === 'center' ? x + lw / 2 : align === 'right' ? x + lw : x;
          const lineStep = sizePx * lineHeight;
          const maxByHeight = Math.max(1, Math.floor((lh + lineStep * 0.18) / lineStep));
          const cap = Number(ty.maxLines) > 0 ? Number(ty.maxLines) : maxByHeight;
          const lines = wrapCanvasLines(ctx, txt, lw, Math.max(1, Math.min(cap, maxByHeight)));
          ctx.save();
          ctx.beginPath();
          ctx.rect(x - sizePx * 0.25, y - sizePx * 0.25, lw + sizePx * 0.5, lh + sizePx * 0.6);
          ctx.clip();
          lines.forEach((lineText, i) => ctx.fillText(lineText, tx, y + i * lineStep));
          ctx.restore();
          if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
        }
        drewContent = true;
      } else if (kind === 'image') {
        const asset = assetById(proj, layer.assetId || layer.sourceAssetId);
        const url = mediaUrlForAsset(proj, asset);
        if (url) {
          const entry = loadPreviewImage(url, redraw);
          if (entry.status === 'loaded' && entry.img?.naturalWidth) {
            const img = entry.img;
            const fit = Math.max(lw / img.naturalWidth, lh / img.naturalHeight);
            const dw = img.naturalWidth * fit, dh = img.naturalHeight * fit;
            ctx.drawImage(img, x + (lw - dw) / 2, y + (lh - dh) / 2, dw, dh);
          } else {
            drawPlaceholder(ctx, x, y, lw, lh, `${layer.name || 'Image'} · ${entry.status === 'error' ? 'unavailable' : 'loading'}`, txtHex);
          }
        } else {
          drawPlaceholder(ctx, x, y, lw, lh, 'Image · ' + (layer.name || layer.id || 'asset'), txtHex);
        }
        drewContent = true;
      } else if (kind === 'video') {
        const asset = assetById(proj, layer.sourceAssetId || layer.assetId);
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        roundRectPath(ctx, x, y, lw, lh, Math.max(1, Math.min(lw, lh) * 0.05));
        ctx.fill();
        ctx.strokeStyle = accHex;
        ctx.lineWidth = Math.max(1, Math.min(lw, lh) * 0.015);
        ctx.stroke();
        ctx.fillStyle = accHex;
        const notch = Math.max(1, lh * 0.07);
        for (let i = 0; i < 6; i++) ctx.fillRect(x + lw * (0.08 + i * 0.15), y + lh * 0.08, notch * 1.6, notch);
        ctx.fillStyle = txtHex;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.font = `600 ${Math.max(4, Math.min(lh * 0.16, lw * 0.06, 12))}px "Segoe UI Variable Text", system-ui, sans-serif`;
        ctx.fillText(('Video · ' + (layer.name || asset?.uri?.split('/').pop() || layer.sourceAssetId || layer.id || 'clip')).slice(0, 44), x + lw / 2, y + lh / 2, Math.max(1, lw * 0.9));
        if (Number.isFinite(layer.inFrame)) {
          ctx.fillStyle = accHex; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
          ctx.font = `500 ${Math.max(4, Math.min(9, lh * 0.1))}px "Cascadia Mono", monospace`;
          ctx.fillText(`in ${layer.inFrame}f`, x + lw - lw * 0.03, y + lh * 0.18, lw * 0.4);
        }
        drewContent = true;
      } else if (kind === '3d') {
        const content = layer.content || {};
        const color = safeHex(content.color, accHex);
        const primitive = content.primitive || 'cube';
        let ry = layerFrame * 0.02, rx = 0.35, rz = 0;
        const keys = Array.isArray(content.keyframes) ? content.keyframes.filter(k => k && Array.isArray(k.rotation)) : [];
        if (keys.length) {
          const sorted = [...keys].sort((a, b) => (Number(a.frame) || 0) - (Number(b.frame) || 0));
          let a = sorted[0], b = sorted[sorted.length - 1];
          for (let i = 0; i < sorted.length - 1; i++) {
            if (layerFrame >= (Number(sorted[i].frame) || 0) && layerFrame <= (Number(sorted[i + 1].frame) || 0)) { a = sorted[i]; b = sorted[i + 1]; break; }
          }
          const fa = Number(a.frame) || 0, fb = Number(b.frame) || 0;
          const t = fb > fa ? Math.max(0, Math.min(1, (layerFrame - fa) / (fb - fa))) : 0;
          const lerp = k => (Number(a.rotation?.[k]) || 0) + ((Number(b.rotation?.[k]) || 0) - (Number(a.rotation?.[k]) || 0)) * t;
          rx = lerp(0); ry = lerp(1); rz = lerp(2);
        }
        const radius = Math.min(lw, lh) * 0.3;
        ctx.strokeStyle = color; ctx.fillStyle = color;
        ctx.lineWidth = Math.max(1, Math.min(lw, lh) * 0.018);
        if (primitive === 'uv_sphere') {
          ctx.beginPath(); ctx.arc(x + lw / 2, y + lh / 2, radius, 0, Math.PI * 2); ctx.stroke();
          ctx.beginPath(); ctx.ellipse(x + lw / 2, y + lh / 2, radius, Math.max(1, radius * Math.abs(Math.cos(ry || 0.35))), 0, 0, Math.PI * 2); ctx.stroke();
        } else if (primitive === 'cone') {
          ctx.beginPath();
          ctx.moveTo(x + lw / 2, y + lh / 2 - radius);
          ctx.lineTo(x + lw / 2 + radius * 0.8, y + lh / 2 + radius * 0.7);
          ctx.lineTo(x + lw / 2 - radius * 0.8, y + lh / 2 + radius * 0.7);
          ctx.closePath(); ctx.stroke();
        } else {
          const verts = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
          const cy = Math.cos(ry), sy = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx), cz = Math.cos(rz), sz = Math.sin(rz);
          const pts = verts.map(([vx, vy, vz]) => {
            let X = vx * cy + vz * sy; let Z = -vx * sy + vz * cy;
            let Y = vy * cx - Z * sx; Z = vy * sx + Z * cx;
            const X2 = X * cz - Y * sz; const Y2 = X * sz + Y * cz;
            const persp = 3 / (3 + Z);
            return [x + lw / 2 + X2 * radius * persp, y + lh / 2 + Y2 * radius * persp];
          });
          const edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
          ctx.beginPath();
          for (const [i, j] of edges) { ctx.moveTo(pts[i][0], pts[i][1]); ctx.lineTo(pts[j][0], pts[j][1]); }
          ctx.stroke();
        }
        const particles = content.particles;
        if (particles && Number(particles.count) > 0) {
          ctx.fillStyle = safeHex(particles.color, color);
          const count = Math.min(80, Math.max(6, Math.round(Number(particles.count) / 4)));
          for (let i = 0; i < count; i++) {
            const a = (i * 2.399963 + layerFrame * 0.02) % (Math.PI * 2);
            const rr = radius * (0.5 + ((i * 37) % 100) / 140);
            ctx.beginPath(); ctx.arc(x + lw / 2 + Math.cos(a) * rr, y + lh / 2 + Math.sin(a) * rr * 0.7, 1.3, 0, Math.PI * 2); ctx.fill();
          }
        }
        ctx.fillStyle = txtHex; ctx.globalAlpha = opacity * 0.7;
        ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
        ctx.font = `500 ${Math.max(4, Math.min(10, lh * 0.09))}px "Segoe UI Variable Text", system-ui, sans-serif`;
        ctx.fillText('3D · ' + primitive, x, y + lh, lw);
        ctx.globalAlpha = opacity;
        drewContent = true;
      } else if (kind === 'chart') {
        const content = layer.content || {};
        const chartColor = safeHex(layer.style?.color || content.color, accHex);
        const title = content.title || layer.name || '';
        let values = null;
        if (Array.isArray(content.data) && content.data.length) {
          values = content.data.map(d => {
            const raw = d && typeof d === 'object' ? (d[content.yKey] ?? d.value) : d;
            return Number.isFinite(Number(raw)) ? Number(raw) : 0;
          });
        } else if (content.audioEnvelope) {
          const envAsset = assetById(proj, content.audioEnvelope);
          const envUrl = mediaUrlForAsset(proj, envAsset);
          const entry = envUrl ? loadPreviewJson(envUrl, redraw) : null;
          const windows = Array.isArray(entry?.data?.windows) ? entry.data.windows : null;
          if (entry?.status === 'loaded' && windows?.length) {
            const maxFrame = Math.max(1, Number(entry.data.durationFrames) || 1);
            const barCount = Math.max(12, Math.min(40, Math.round(lw / 9)));
            values = [];
            for (let i = 0; i < barCount; i++) {
              const f0 = (i / barCount) * maxFrame;
              const f1 = ((i + 1) / barCount) * maxFrame;
              const hits = windows.filter(win => win && Number(win.endFrame) > f0 && Number(win.startFrame) < f1);
              const rms = hits.length
                ? hits.reduce((sum, win) => sum + (Number.isFinite(Number(win.rmsDb)) ? Number(win.rmsDb) : -60), 0) / hits.length
                : -60;
              values.push(Math.max(0, Math.min(1, (rms + 60) / 60)));
            }
          }
        }
        if (values && values.length) {
          const padTop = title ? lh * 0.16 : 0;
          const baseY = y + lh * 0.88;
          const usableH = Math.max(1, lh - padTop - lh * 0.12);
          const maxAbs = Math.max(1e-9, ...values.map(v => Math.abs(v)));
          const n = values.length;
          const slot = lw / n;
          if (content.chartType === 'line') {
            ctx.strokeStyle = chartColor; ctx.fillStyle = chartColor;
            ctx.lineWidth = Math.max(1, lw * 0.006);
            ctx.beginPath();
            values.forEach((v, i) => {
              const px = x + slot * (i + 0.5);
              const py = baseY - (Math.abs(v) / maxAbs) * usableH;
              if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
            });
            ctx.stroke();
            values.forEach((v, i) => {
              const px = x + slot * (i + 0.5);
              const py = baseY - (Math.abs(v) / maxAbs) * usableH;
              ctx.beginPath(); ctx.arc(px, py, Math.max(1.2, lw * 0.008), 0, Math.PI * 2); ctx.fill();
            });
          } else {
            const gap = Math.min(slot * 0.35, 4);
            const bw = Math.max(1, slot - gap);
            const grow = Math.min(1, Math.max(0.15, (layerFrame + 1) / Math.max(1, Math.min(18, lDur))));
            ctx.fillStyle = chartColor;
            values.forEach((v, i) => {
              const bh = Math.max(1, (Math.abs(v) / maxAbs) * usableH);
              ctx.fillRect(x + slot * i + gap / 2, baseY - bh * grow, bw, bh * grow);
            });
          }
          if (title) {
            ctx.fillStyle = txtHex; ctx.globalAlpha = opacity * 0.82;
            ctx.textAlign = 'left'; ctx.textBaseline = 'top';
            ctx.font = `600 ${Math.max(4, Math.min(11, lh * 0.11))}px "Segoe UI Variable Text", system-ui, sans-serif`;
            ctx.fillText(String(title).slice(0, 64), x, y, lw);
            ctx.globalAlpha = opacity;
          }
          drewContent = true;
        } else if (content.audioEnvelope) {
          drawPlaceholder(ctx, x, y, lw, lh, 'Chart · waiting for envelope data', txtHex);
        } else {
          drawPlaceholder(ctx, x, y, lw, lh, 'Chart · ' + (title || 'no data'), txtHex);
        }
        drewContent = true;
      }
      ctx.restore();
    }

    if (!drewContent && activeScene) {
      ctx.fillStyle = txtHex;
      ctx.globalAlpha = 0.82;
      ctx.font = `600 ${Math.max(8, Math.round(Math.min(22, ch * 0.09)))}px "Segoe UI Variable Display", system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(activeScene.name || proj?.project?.name || 'Scene').slice(0, 48), cw / 2, ch * 0.5, cw * 0.82);
      ctx.globalAlpha = 1;
    }
    const barH = Math.max(1.5, ch * 0.012);
    ctx.fillStyle = accHex;
    ctx.fillRect(0, ch - barH, Math.max(2, cw * Math.min(1, Math.max(0, frame / Math.max(1, totalFrames)))), barH);
  }

  function stopPlayback() {
    state.playing = false;
    if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
    const vid = document.getElementById('stage-video');
    if (vid && !vid.paused) { try { vid.pause(); } catch {} }
  }
  function stopPlaybackIfHidden() {
    if (state.view !== 'studio' || state.drawerTab !== 'preview') stopPlayback();
  }
  function togglePlayback() {
    const vid = document.getElementById('stage-video');
    if (vid) {
      if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
      if (!vid.paused) { vid.pause(); state.playing = false; syncPlayUi(); return; }
      if (vid.ended) { try { vid.currentTime = 0; } catch {} }
      Promise.resolve(vid.play()).then(() => { state.playing = true; syncPlayUi(); }).catch(reportError);
      return;
    }
    const selMedia = state.selectedMediaRel ? state.activeArtifacts.find(a => a.relPath === state.selectedMediaRel) : null;
    if (selMedia?.kind === 'image') return; // static image artifact has no timeline playback
    if (!state.activeProject) return;
    if (state.playing) { stopPlayback(); syncPlayUi(); return; }
    state.playing = true; state.lastTick = performance.now(); syncPlayUi();
    const tick = now => {
      if (!state.playing || !state.activeProject || state.view !== 'studio' || state.drawerTab !== 'preview') { state.rafId = null; return; }
      const meta = projectMeta(state.activeProject);
      const dt = Math.max(0, (now - state.lastTick) / 1000);
      state.lastTick = now;
      state.playFrame = (state.playFrame + dt * meta.fps) % Math.max(1, meta.totalFrames);
      syncPlayUi();
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }
  function updateActiveSceneUi(index) {
    state.selectedSceneIdx = index;
    for (const b of document.querySelectorAll('.tl-clip[data-scene-idx]')) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.sceneIdx) === index));
    }
    const meta = state.activeProject ? projectMeta(state.activeProject) : null;
    const sc = meta?.scenes?.[index];
    const card = document.getElementById('scene-info-card');
    if (card && sc) {
      const title = card.querySelector('[data-scene-title]');
      const intent = card.querySelector('[data-scene-intent]');
      const metaLine = card.querySelector('[data-scene-meta]');
      if (title) title.textContent = sc.name || sc.id || '';
      if (intent) intent.textContent = sc.intent || 'No intent recorded.';
      if (metaLine) metaLine.textContent = `${sc.durationFrames || 0}f · ${(sc.layers || []).map(l => l.kind || l.type || 'layer').join(', ')}`;
    }
  }
  function syncTimeUi(meta) {
    const { index } = sceneAtFrame(meta, state.playFrame);
    if (index >= 0 && index !== state.selectedSceneIdx) updateActiveSceneUi(index);
    const clampedFrame = Math.max(0, Math.min(meta.totalFrames, state.playFrame));
    const pct = Math.max(0, Math.min(1, clampedFrame / Math.max(1, meta.totalFrames)));
    const tc = document.getElementById('tr-tc-now');
    if (tc) tc.textContent = fmtTc(clampedFrame, meta.fpsNum, meta.fpsDen);
    const needle = document.getElementById('tl-needle');
    if (needle) needle.style.left = `${(pct * 100).toFixed(3)}%`;
    const scrub = document.getElementById('tr-scrub');
    if (scrub) {
      const rounded = Math.round(clampedFrame);
      if (Number(scrub.value) !== rounded) scrub.value = String(rounded);
      scrub.style.setProperty('--pct', `${(pct * 100).toFixed(2)}%`);
      scrub.setAttribute('aria-valuetext', `${fmtTc(clampedFrame, meta.fpsNum, meta.fpsDen)} / ${fmtTc(meta.totalFrames, meta.fpsNum, meta.fpsDen)}`);
    }
  }
  function syncPlayUi() {
    const btn = document.getElementById('tr-play-btn');
    if (btn) {
      btn.replaceChildren(svg(state.playing ? I.pause : I.play, 12));
      btn.setAttribute('aria-label', state.playing ? 'Pause preview' : 'Play preview');
      btn.setAttribute('title', state.playing ? 'Pause' : 'Play');
    }
    if (!state.activeProject) return;
    const meta = projectMeta(state.activeProject);
    syncTimeUi(meta);
    const c = document.getElementById('stage-canvas');
    if (c) drawSceneFrame(c, state.activeProject, state.playFrame);
  }

  function applyLayoutVars() {
    document.documentElement.style.setProperty('--drawer-w', state.drawerW + 'px');
    document.documentElement.style.setProperty('--sidebar-w', state.sidebarW + 'px');
  }
  function persistWidth(key, value) {
    try { localStorage.setItem(key, String(Math.round(value))); } catch {}
  }
  function stopOpLogStream() {
    if (state.opLogStreamAbort) {
      try { state.opLogStreamAbort.abort(); } catch {}
      state.opLogStreamAbort = null;
      state.opLogStreamProject = null;
    }
  }
  async function ensureOpLogStream(projectId) {
    if (!projectId || !state.token) { stopOpLogStream(); return; }
    if (state.opLogStreamAbort && state.opLogStreamProject === projectId) return;
    stopOpLogStream();
    const ctrl = new AbortController();
    state.opLogStreamAbort = ctrl;
    state.opLogStreamProject = projectId;
    try {
      const res = await fetch('/api/op-log/stream?projectId=' + encodeURIComponent(projectId), {
        headers: { authorization: 'Bearer ' + state.token, accept: 'text/event-stream' },
        signal: ctrl.signal
      });
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let eventName = 'message';
          const dataLines = [];
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith(':')) continue;
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) continue;
          let payload;
          try { payload = JSON.parse(dataLines.join('\n')); } catch { continue; }
          if (eventName === 'snapshot') {
            state.opLogOps = Array.isArray(payload.ops) ? payload.ops : [];
            state.craftSessions = Array.isArray(payload.sessions) ? payload.sessions : [];
          } else if (eventName === 'op' && payload.op) {
            const idx = state.opLogOps.findIndex(o => o.opId === payload.op.opId);
            if (idx >= 0) state.opLogOps[idx] = payload.op;
            else state.opLogOps.push(payload.op);
          } else if (eventName === 'session_state' && payload.projectId) {
            const idx = state.craftSessions.findIndex(s => s.projectId === payload.projectId && s.app === payload.app);
            if (idx >= 0) state.craftSessions[idx] = { ...state.craftSessions[idx], ...payload };
            else state.craftSessions.push({ ...payload, connected: false });
          }
          const host = document.getElementById('activity-feed-host');
          if (host && state.drawerTab === 'activity') refreshActivityFeed(host);
          const cards = document.getElementById('craft-status-host');
          if (cards && state.drawerTab === 'activity' && !cards.contains(document.activeElement)) {
            refreshCraftCards(cards, projectId);
          }
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        state.opLogStreamAbort = null;
        state.opLogStreamProject = null;
      }
    }
  }
  function setDrawerTab(tab) {
    const next = tab || null;
    if (next !== 'preview') stopPlayback();
    state.drawerTab = next;
    if (next === 'activity' && state.activeProjectId) ensureOpLogStream(state.activeProjectId);
    else if (next !== 'activity') stopOpLogStream();
    syncChrome(); render();
  }
  function openDialog(dlg) {
    if (dlg && !dlg.open && typeof dlg.showModal === 'function') dlg.showModal();
  }
  async function confirmDiscardWorkbench() {
    if (!state.workbenchDirty) return true;
    return confirmAction({
      title: 'Discard unsaved IR changes?',
      message: 'Your edits in the IR Editor have not been saved to project.json.',
      confirmLabel: 'Discard changes'
    });
  }
  function confirmAction({ title = 'Are you sure?', message = '', confirmLabel = 'Confirm', danger = true } = {}) {
    const dlg = document.getElementById('confirm-dialog');
    if (!dlg || typeof dlg.showModal !== 'function') return Promise.resolve(window.confirm(message || title));
    const titleEl = document.getElementById('confirm-title');
    const msgEl = document.getElementById('confirm-message');
    const okBtn = document.getElementById('confirm-ok-btn');
    const cancelBtn = document.getElementById('confirm-cancel-btn');
    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = confirmLabel;
    okBtn.className = 'btn btn-primary' + (danger ? ' btn-danger-solid' : '');
    return new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        dlg.removeEventListener('close', onClose);
        if (dlg.open) dlg.close();
        resolve(value);
      };
      const onOk = () => finish(true);
      const onCancel = () => finish(false);
      const onClose = () => finish(false);
      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      dlg.addEventListener('close', onClose);
      openDialog(dlg);
      cancelBtn.focus();
    });
  }
  // Makes a non-button element operable by keyboard as a button.
  function activatable(onActivate) {
    return {
      role: 'button', tabindex: '0', onclick: onActivate,
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onActivate(e); } }
    };
  }

  function draftKey() { return state.activeSessionId || '__new__'; }
  function restoreComposerDraft(text) {
    const key = draftKey();
    if (text) state.composerDrafts.set(key, text);
    const ta = document.getElementById('composer-input');
    if (ta && text && !ta.value) ta.value = text;
  }
  // Remembers which control inside the workspace had focus so a full re-render can put focus back.
  function captureFocus() {
    const active = document.activeElement;
    if (!active || active === document.body || !root.contains(active)) return null;
    let selector = null;
    if (active.id) selector = '#' + CSS.escape(active.id);
    else if (active.getAttribute('data-focus-key')) selector = '[data-focus-key="' + CSS.escape(active.getAttribute('data-focus-key')) + '"]';
    if (!selector) return null;
    const info = { selector, start: null, end: null };
    try { if (typeof active.selectionStart === 'number') { info.start = active.selectionStart; info.end = active.selectionEnd; } } catch {}
    return info;
  }
  function restoreFocus(info) {
    if (!info) return;
    const node = root.querySelector(info.selector);
    if (!node || typeof node.focus !== 'function' || node.disabled) return;
    node.focus({ preventScroll: true });
    if (info.start !== null && typeof node.setSelectionRange === 'function') {
      try { node.setSelectionRange(info.start, info.end); } catch {}
    }
  }

  function isNearBottom(node, threshold = 80) {
    if (!node) return true;
    return node.scrollHeight - node.scrollTop - node.clientHeight <= threshold;
  }

  let rqControl = null;
  let mgControl = null;
  let vsControl = null;
  let pwControl = null;

  function syncChrome() {
    shell.classList.toggle('sb-closed', !state.sidebarOpen);
    sbOpenBtn.hidden = state.sidebarOpen;
    applyLayoutVars();
    syncMobileChrome();
    rqControl?.setUnlocked(Boolean(state.token));
    mgControl?.setUnlocked(Boolean(state.token));
    vsControl?.setUnlocked(Boolean(state.token));
    pwControl?.setUnlocked(Boolean(state.token));

    for (const b of document.querySelectorAll('[data-nav]')) {
      b.setAttribute('aria-current', b.dataset.nav === state.view ? 'page' : 'false');
    }
    const isStudio = state.view === 'studio';
    drawerPills.hidden = !isStudio || !state.token;
    if (settingsCloseBtn) settingsCloseBtn.hidden = state.view !== 'settings';
    for (const p of drawerPills.querySelectorAll('[data-drawer]')) {
      p.setAttribute('aria-pressed', String(state.drawerTab === p.dataset.drawer));
    }

    if (state.view === 'studio') {
      headerTitle.textContent = state.activeSession?.title || 'New thread';
      const activeP = (state.overview?.projects || []).find(p => p.id === state.activeProjectId);
      const showProj = Boolean(activeP);
      headerProjPill.hidden = !showProj;
      if (headerProjSep) headerProjSep.hidden = !showProj;
      headerProjPill.textContent = activeP ? activeP.name || activeP.id : '';
    } else if (state.view === 'projects') {
      headerTitle.textContent = 'Projects'; headerProjPill.hidden = true;
      if (headerProjSep) headerProjSep.hidden = true;
    } else if (state.view === 'workbench') {
      headerTitle.textContent = state.activeProjectId ? `${state.activeProjectId} / project.json` : 'IR Editor';
      headerProjPill.hidden = true;
      if (headerProjSep) headerProjSep.hidden = true;
    } else if (state.view === 'settings') {
      headerTitle.textContent = 'Settings'; headerProjPill.hidden = true;
      if (headerProjSep) headerProjSep.hidden = true;
    }

    if (sbProjSelect) {
      const projects = state.overview?.projects || [];
      const curVal = state.activeProjectId || '';
      const desired = [
        el('option', { value: '', text: projects.length ? 'All projects' : 'No projects yet' }),
        ...projects.map(p => el('option', { value: p.id, text: p.name || p.id, selected: p.id === curVal }))
      ];
      sbProjSelect.replaceChildren(...desired);
      sbProjSelect.value = curVal;
    }

    if (state.doctor) {
      const ok = (state.doctor.checks || []).filter(c => c.available).length;
      const miss = (state.doctor.missing || []).length;
      sbStatusDot.className = 'dot ' + (miss ? '' : 'ok');
      sbStatusText.textContent = miss ? `${ok} ready · ${miss} missing` : `${ok} engines ready`;
      if (headerStatusPill) {
        headerStatusPill.hidden = false;
        headerStatusPill.className = 'wh-status-pill' + (miss ? ' is-warn' : '');
        if (headerStatusDot) headerStatusDot.className = 'dot ' + (miss ? '' : 'ok');
        if (headerStatusText) headerStatusText.textContent = miss ? `${ok} ready · ${miss} missing` : `${ok} ready`;
      }
    } else if (headerStatusPill) {
      headerStatusPill.hidden = !state.token;
      headerStatusPill.className = 'wh-status-pill';
      if (headerStatusText) headerStatusText.textContent = 'Local Ready';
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
      el('button', { type: 'button', class: 'sb-proj-add', style: 'opacity:1', title: 'New project', 'aria-label': 'New project', onclick: () => openDialog(npDialog) }, svg(I.plus, 12))
    ]));
    for (const p of projects) {
      const threads = byProj.get(p.id) || [];
      const isOpen = state.expandedProjects.has(p.id);
      nodes.push(el('div', { class: 'sb-group' }, [
        el('div', { class: 'sb-proj-row', 'data-active': String(p.id === state.activeProjectId) }, [
          el('button', { type: 'button', class: 'sb-proj-toggle', 'aria-expanded': String(isOpen), onclick: runAction(async () => {
            if (state.streaming && p.id !== state.activeProjectId) { toast('A turn is running — stop it before switching projects.', ''); return; }
            const wasOpen = state.expandedProjects.has(p.id);
            if (wasOpen) state.expandedProjects.delete(p.id);
            else state.expandedProjects.add(p.id);
            await switchProjectContext(p.id);
            if (wasOpen) state.expandedProjects.delete(p.id); // collapsing the active project sticks
            if (state.view !== 'studio') state.view = 'studio';
            syncChrome(); render();
          }) }, [
            svg(isOpen ? I.chevD : I.chevR, 12),
            svg(I.folder, 13),
            el('span', { class: 'sb-proj-name', text: p.name || p.id }),
            p.deliveryStatus === 'accepted' ? el('span', { class: 'dot ok', title: 'Accepted' }) : null
          ]),
          el('button', { type: 'button', class: 'sb-proj-add', title: `New thread in ${p.id}`, 'aria-label': `New thread in ${p.id}`, onclick: runAction(e => { e.stopPropagation(); return createNewThread(p.id); }) }, svg(I.plus, 11)),
          el('button', { type: 'button', class: 'sb-proj-add', title: `Project options for ${p.name || p.id}`, 'aria-label': `Project options for ${p.name || p.id}`, onclick: e => {
            e.stopPropagation();
            openProjectMenu(e.currentTarget, p);
          } }, svg(I.more, 12))
        ]),
        ...(isOpen ? threads.map(buildThreadRow) : [])
      ]));
    }
    sbTree.replaceChildren(...nodes);
  }

  let activeCtxMenu = null;
  function closeContextMenu() {
    if (activeCtxMenu) {
      activeCtxMenu.remove();
      activeCtxMenu = null;
    }
  }
  document.addEventListener('pointerdown', e => {
    if (activeCtxMenu && !activeCtxMenu.contains(e.target)) closeContextMenu();
    if (state.enginesMenuOpen && !e.target.closest?.('.engines-wrap')) {
      state.enginesMenuOpen = false;
      render();
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && activeCtxMenu) { e.stopPropagation(); closeContextMenu(); }
    if (e.key === 'Escape' && state.enginesMenuOpen) { e.stopPropagation(); state.enginesMenuOpen = false; render(); }
  }, true);
  function openContextMenu(anchorEl, items) {
    closeContextMenu();
    const menu = el('div', { class: 'ctx-menu', role: 'menu' });
    for (const item of items) {
      if (item === 'sep') { menu.appendChild(el('div', { class: 'ctx-sep', role: 'separator' })); continue; }
      menu.appendChild(el('button', {
        type: 'button', role: 'menuitem',
        class: 'ctx-item' + (item.danger ? ' danger' : ''),
        text: item.label,
        onclick: e => { e.stopPropagation(); closeContextMenu(); runAction(() => item.onSelect())(); }
      }));
    }
    document.body.appendChild(menu);
    const r = anchorEl.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - mr.width - 8, r.left));
    const top = Math.max(8, Math.min(window.innerHeight - mr.height - 8, r.bottom + 4));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    activeCtxMenu = menu;
    menu.querySelector('button')?.focus();
  }

  function promptText({ title = 'Rename', label = 'Value', note = '', value = '', placeholder = '', pattern = null, okLabel = 'Save' } = {}) {
    const dlg = document.getElementById('prompt-dialog');
    if (!dlg) return Promise.resolve(null);
    const titleEl = document.getElementById('prompt-title');
    const noteEl = document.getElementById('prompt-note');
    const labelEl = document.getElementById('prompt-label');
    const inputEl = document.getElementById('prompt-input');
    const formEl = document.getElementById('prompt-form');
    const cancelBtn = document.getElementById('prompt-cancel-btn');
    const okBtn = document.getElementById('prompt-ok-btn');
    titleEl.textContent = title;
    labelEl.textContent = label;
    noteEl.textContent = note;
    noteEl.hidden = !note;
    inputEl.value = value;
    inputEl.placeholder = placeholder;
    if (pattern) inputEl.setAttribute('pattern', pattern);
    else inputEl.removeAttribute('pattern');
    okBtn.textContent = okLabel;
    return new Promise(resolve => {
      let settled = false;
      const finish = res => {
        if (settled) return;
        settled = true;
        formEl.removeEventListener('submit', onSubmit);
        cancelBtn.removeEventListener('click', onCancel);
        dlg.removeEventListener('close', onClose);
        if (dlg.open) dlg.close();
        resolve(res);
      };
      const onSubmit = e => { e.preventDefault(); finish(inputEl.value.trim()); };
      const onCancel = () => finish(null);
      const onClose = () => finish(null);
      formEl.addEventListener('submit', onSubmit);
      cancelBtn.addEventListener('click', onCancel);
      dlg.addEventListener('close', onClose);
      openDialog(dlg);
      inputEl.focus();
      inputEl.select();
    });
  }

  async function openProjectEditDialog(projectId) {
    const full = (state.activeProjectId === projectId && state.activeProject)
      ? state.activeProject
      : (await api('GET', '/api/projects/' + encodeURIComponent(projectId))).project;
    const dlg = document.getElementById('project-edit-dialog');
    if (!dlg) return;
    document.getElementById('pe-id').value = projectId;
    document.getElementById('pe-name').value = full?.project?.name || projectId;
    document.getElementById('pe-objective').value = full?.project?.objective || '';
    document.getElementById('pe-width').value = String(full?.project?.canvas?.width || 1920);
    document.getElementById('pe-height').value = String(full?.project?.canvas?.height || 1080);
    const fr = full?.project?.frameRate || { numerator: 30, denominator: 1 };
    const fpsVal = fr.denominator ? (fr.numerator / fr.denominator) : 30;
    const fpsSel = document.getElementById('pe-fps');
    const matched = [...fpsSel.options].find(o => Math.abs(Number(o.value) - fpsVal) < 0.05);
    fpsSel.value = matched ? matched.value : '30';
    document.getElementById('pe-frames').value = String(full?.project?.totalDurationFrames || 300);
    document.getElementById('pe-accent').value = safeHex(full?.brand?.colors?.accent || full?.brand?.colors?.primary, '');
    document.getElementById('pe-bg').value = safeHex(full?.brand?.colors?.background, '');
    openDialog(dlg);
    document.getElementById('pe-name').focus();
  }

  function openProjectMenu(anchorEl, p) {
    openContextMenu(anchorEl, [
      { label: 'New thread', onSelect: () => createNewThread(p.id) },
      { label: 'Rename / Edit project…', onSelect: () => openProjectEditDialog(p.id) },
      { label: 'Open in Preview', onSelect: async () => { if (!(await switchProjectContext(p.id))) return; state.view = 'studio'; state.drawerTab = 'preview'; syncChrome(); render(); } },
      { label: 'Open in IR Editor', onSelect: async () => { if (!(await switchProjectContext(p.id))) return; state.view = 'workbench'; syncChrome(); render(); } },
      'sep',
      { label: 'Duplicate project…', onSelect: async () => {
        const newId = await promptText({
          title: 'Duplicate project', label: 'New folder ID',
          note: `Creates an independent copy of “${p.name || p.id}” with a clean QA state.`,
          value: p.id + '-copy', pattern: '[a-zA-Z0-9_\\-]{1,80}', okLabel: 'Duplicate'
        });
        if (!newId) return;
        const created = await api('POST', '/api/projects/' + encodeURIComponent(p.id) + '/duplicate', { newId });
        state.overview = await api('GET', '/api/overview');
        await switchProjectContext(created.id);
        state.view = 'studio'; syncChrome(); render();
        toast(`Duplicated as ${created.id}.`, 'ok');
      } },
      { label: 'Copy project ID', onSelect: () => copyText(p.id, 'Project ID copied.') },
      'sep',
      { label: 'Delete project', danger: true, onSelect: async () => {
        if (state.streaming && state.activeProjectId === p.id) { toast('Stop the running turn before deleting this project.', 'err'); return; }
        const ok = await confirmAction({
          title: `Delete “${p.name || p.id}”?`,
          message: `Permanently deletes projects/${p.id}/ including project.json, renders, and deliverables. This cannot be undone.`,
          confirmLabel: 'Delete project'
        });
        if (!ok) return;
        await api('DELETE', '/api/projects/' + encodeURIComponent(p.id));
        if (state.activeProjectId === p.id) {
          state.activeProjectId = null; state.activeProject = null;
          state.activeArtifacts = []; state.selectedMediaRel = null;
          state.workbenchText = ''; state.workbenchDirty = false; state.activeQa = null;
        }
        state.overview = await api('GET', '/api/overview');
        syncChrome(); render();
        toast(`Deleted ${p.id}.`, 'ok');
      } }
    ]);
  }

  function buildThreadRow(s) {
    const active = s.id === state.activeSessionId && state.view === 'studio';
    return el('div', { class: 'sb-thread' }, [
      el('button', { type: 'button', class: 'sb-thread-open', 'aria-current': String(active), onclick: runAction(async () => {
        if (state.streaming && s.id !== state.activeSessionId) { toast('A turn is running — stop it before switching threads.', ''); return; }
        state.view = 'studio';
        await selectSession(s.id);
      }) }, [
        el('span', { class: 'dot ' + (s.hasPendingApproval ? '' : 'idle') }),
        el('span', { class: 'sb-thread-title', text: s.title || s.id })
      ]),
      el('button', { type: 'button', class: 'sb-thread-del', title: 'Thread options', 'aria-label': `Thread options for ${s.title || s.id}`, onclick: e => {
        e.stopPropagation();
        openContextMenu(e.currentTarget, [
          { label: 'Rename thread…', onSelect: async () => {
            if (state.streaming && state.activeSessionId === s.id) { toast('Stop the running turn before renaming.', 'err'); return; }
            const title = await promptText({ title: 'Rename thread', label: 'Title', value: s.title || '', okLabel: 'Rename' });
            if (!title) return;
            const res = await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { title });
            if (state.activeSessionId === s.id) state.activeSession = res.session;
            await refreshSessions(); syncChrome(); render();
            toast('Thread renamed.', 'ok');
          } },
          { label: 'Fork thread', onSelect: async () => {
            const forked = await api('POST', '/api/chat/sessions/' + encodeURIComponent(s.id) + '/fork', {});
            await refreshSessions();
            await selectSession(forked.session.id, false);
            state.view = 'studio'; syncChrome(); render();
            toast('Thread forked.', 'ok');
          } },
          'sep',
          { label: 'Delete thread', danger: true, onSelect: async () => {
            if (state.streaming && state.activeSessionId === s.id) { toast('A turn is running — stop it before deleting this thread.', ''); return; }
            const ok = await confirmAction({
              title: 'Delete thread?',
              message: `“${s.title || s.id}” and its message history will be permanently removed.`,
              confirmLabel: 'Delete'
            });
            if (!ok) return;
            await api('DELETE', '/api/chat/sessions/' + encodeURIComponent(s.id));
            if (state.activeSessionId === s.id) {
              state.activeSessionId = null; state.activeSession = null;
              state.partialReply = null; state.lastError = null;
            }
            await refreshSessions();
            syncChrome(); render();
            toast('Thread deleted.', 'ok');
          } }
        ]);
      } }, svg(I.more, 11))
    ]);
  }

  function ctxCacheKey(entryId, modelId) {
    return `${entryId || 'default'}:${String(modelId || '').trim()}`;
  }

  function cacheModelLimits(entryId, models) {
    if (!Array.isArray(models)) return;
    for (const m of models) {
      if (!m?.id) continue;
      if (Number.isFinite(m.contextWindow) && m.contextWindow > 0) {
        state.modelContextWindows[ctxCacheKey(entryId, m.id)] = {
          contextWindow: Number(m.contextWindow),
          maxOutputTokens: Number.isFinite(m.maxOutputTokens) && m.maxOutputTokens > 0 ? Number(m.maxOutputTokens) : null
        };
      }
    }
  }

  function getActiveModelLimits() {
    const llmSlot = state.providers?.slots?.find(x => x.id === 'llm');
    const entryId = state.activeSession?.providerEntryId || llmSlot?.activeEntryId || 'default';
    const modelId = state.activeSession?.model || llmSlot?.model || '';
    if (!modelId) return { entryId, modelId: '', contextWindow: null, maxOutputTokens: null };
    const cached = state.modelContextWindows[ctxCacheKey(entryId, modelId)]
      || state.modelContextWindows[ctxCacheKey('default', modelId)]
      || state.llmModels.find(m => m.id === modelId);
    return {
      entryId,
      modelId,
      contextWindow: Number.isFinite(cached?.contextWindow) && cached.contextWindow > 0 ? Number(cached.contextWindow) : null,
      maxOutputTokens: Number.isFinite(cached?.maxOutputTokens) && cached.maxOutputTokens > 0 ? Number(cached.maxOutputTokens) : null
    };
  }

  function updateComposerContextMeter() {
    const ct = document.getElementById('ct-ctx');
    const wrap = document.getElementById('composer-telemetry');
    if (!ct) return;
    const { contextWindow } = getActiveModelLimits();
    const ctxPct = estimateContextPercent(state.activeSession, { contextWindowTokens: contextWindow });
    ct.className = ctxPct >= 85 ? 't-err' : (ctxPct >= 65 ? 't-warn' : '');
    ct.textContent = `○ ${ctxPct}%${contextWindow > 0 ? ` / ${formatContextTokens(contextWindow)}` : ''}`;
    if (wrap && contextWindow > 0) {
      wrap.title = `Live velocity & estimated session fill (${ctxPct}% of ${Number(contextWindow).toLocaleString()} tokens, auto-fetched)`;
    }
  }

  function ensureModelContextWindow(entryId, modelId) {
    if (!state.token || !modelId) return;
    const key = ctxCacheKey(entryId, modelId);
    if (Object.hasOwn(state.modelContextWindows, key) || state.pendingContextFetches.has(key)) return;
    state.pendingContextFetches.add(key);
    const qs = new URLSearchParams({ model: modelId });
    if (entryId && entryId !== 'default') qs.set('entryId', entryId);
    api('GET', '/api/chat/models/context?' + qs.toString()).then(info => {
      state.modelContextWindows[key] = {
        contextWindow: Number.isFinite(info?.contextWindow) && info.contextWindow > 0 ? Number(info.contextWindow) : null,
        maxOutputTokens: Number.isFinite(info?.maxOutputTokens) && info.maxOutputTokens > 0 ? Number(info.maxOutputTokens) : null,
        source: info?.source || null
      };
      updateComposerContextMeter();
    }).catch(() => {
      state.modelContextWindows[key] = { contextWindow: null, maxOutputTokens: null, source: null };
    }).finally(() => {
      state.pendingContextFetches.delete(key);
    });
  }

  function syncModelDropdown() {
    const sel = document.querySelector('.c-model-select');
    if (!sel || !state.llmModels.length) return;
    const llmSlot = state.providers?.slots?.find(x => x.id === 'llm');
    const activeMod = state.activeSession?.model || llmSlot?.model || sel.value || '';
    sel.replaceChildren(...state.llmModels.map(m => el('option', {
      value: m.id,
      text: m.contextWindow ? `${m.label || m.id} (${formatContextTokens(m.contextWindow)})` : (m.label || m.id),
      selected: m.id === activeMod
    })));
  }

  async function bootstrap() {
    try {
      state.bootstrapError = null;
      if (desktop?.getRuntimeConnection) state.token = (await desktop.getRuntimeConnection()).token;
      if (!state.token) { authStatusBtn.hidden = false; openDialog(unlockDialog); syncChrome(); render(); return; }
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
      api('GET', '/api/doctor').then(d => {
        state.doctor = d; state.doctorError = null; syncChrome();
        if (state.view === 'settings' && state.settingsTab === 'engines') render();
      }).catch(err => {
        state.doctorError = err?.message || 'Diagnostics check failed.';
        if (state.view === 'settings' && state.settingsTab === 'engines') render();
      });
      api('GET', '/api/chat/models').then(r => {
        state.llmModels = r.models || [];
        cacheModelLimits(r.entryId || 'default', state.llmModels);
        const cur = getActiveModelLimits();
        if (cur.modelId && !cur.contextWindow) ensureModelContextWindow(cur.entryId, cur.modelId);
        updateComposerContextMeter();
        if (document.querySelector('.c-model-select')) syncModelDropdown();
        else if (!state.streaming && document.activeElement?.id !== 'composer-input') render();
      }).catch(() => {});
    } catch (err) {
      state.bootstrapError = err?.message || 'Unable to connect to the local Motion Studio runtime.';
      if (!desktop) { clearStoredBrowserToken(); state.token = ''; authStatusBtn.hidden = false; openDialog(unlockDialog); }
      toast(state.bootstrapError, 'err'); syncChrome(); render();
    }
  }

  async function selectProject(projectId, rerender = true) {
    const seq = ++state.projectSeq;
    stopPlayback(); state.playFrame = 0;
    if (!projectId) {
      state.activeProjectId = null; state.activeProject = null; state.activeArtifacts = []; state.selectedMediaRel = null;
      if (rerender) { syncChrome(); render(); }
      return;
    }
    const [full, arts] = await Promise.all([api('GET', '/api/projects/' + encodeURIComponent(projectId)), api('GET', '/api/projects/' + encodeURIComponent(projectId) + '/artifacts')]);
    if (seq !== state.projectSeq) return; // a newer project selection won the race
    state.activeProjectId = projectId; state.activeProject = full.project; state.expandedProjects.add(projectId);
    state.workbenchText = JSON.stringify(full.project, null, 2); state.workbenchOut = null; state.workbenchDirty = false;
    state.activeArtifacts = arts.artifacts || []; state.selectedSceneIdx = 0; state.activeQa = null;
    state.selectedMediaRel = null; // live IR canvas is the default preview; rendered outputs are listed in the source switcher
    if (rerender) { syncChrome(); render(); }
  }

  // User-initiated project switch: also move the thread view to that project's latest thread (or a new one).
  async function switchProjectContext(projectId) {
    if (state.streaming) { toast('A turn is running — stop it before switching projects.', ''); return false; }
    if (projectId !== state.activeProjectId && !(await confirmDiscardWorkbench())) return false;
    await selectProject(projectId, false);
    const s = state.activeSession;
    if (s && s.projectId && s.projectId !== projectId) {
      const next = state.sessions.find(x => x.projectId === projectId);
      if (next) await selectSession(next.id, false);
      else {
        state.activeSessionId = null; state.activeSession = null;
        state.lastError = null; state.lastNotice = null; state.partialReply = null;
      }
    }
    return true;
  }

  async function selectSession(sessionId, rerender = true) {
    if (state.streaming && sessionId !== state.activeSessionId) { toast('A turn is running — stop it before switching threads.', ''); return; }
    const seq = ++state.sessionSeq;
    if (!sessionId) {
      state.activeSessionId = null; state.activeSession = null;
      if (rerender) { syncChrome(); render(); }
      return;
    }
    const data = await api('GET', '/api/chat/sessions/' + encodeURIComponent(sessionId));
    if (seq !== state.sessionSeq) return;
    if (data.session?.projectId && data.session.projectId !== state.activeProjectId) {
      if (!(await confirmDiscardWorkbench())) return;
      try {
        await selectProject(data.session.projectId, false);
      } catch (err) {
        reportError(new Error(`Could not load project "${data.session.projectId}": ${err?.message || err}`));
        state.activeProjectId = null; state.activeProject = null; state.activeArtifacts = []; state.selectedMediaRel = null;
      }
    }
    state.activeSessionId = sessionId; state.activeSession = data.session;
    state.lastError = null; state.lastNotice = null; state.partialReply = null;
    if (rerender) { syncChrome(); render(); }
  }

  async function ensureSession() {
    const want = state.activeProjectId || null;
    let s = state.activeSession;
    if (s && (s.projectId || null) !== want) {
      const empty = !(Array.isArray(s.messages) && s.messages.length) && !s.pendingApproval;
      if (empty) {
        // An empty thread follows the active project instead of silently sending turns to the old one.
        const updated = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { projectId: want })).session;
        state.activeSession = updated;
        state.sessions = state.sessions.map(x => x.id === updated.id ? { ...x, projectId: updated.projectId, title: updated.title || x.title } : x);
        syncChrome();
        return updated;
      }
      s = null; // thread already has history for another project: start a fresh one bound to this project
    }
    if (s) return s;
    const res = await api('POST', '/api/chat/sessions', { projectId: want, mode: state.prefs.defaultMode, permissionMode: state.prefs.defaultPerm });
    state.activeSession = res.session; state.activeSessionId = res.session.id;
    refreshSessions().catch(() => {}); syncChrome(); return res.session;
  }
  async function refreshSessions() { state.sessions = (await api('GET', '/api/chat/sessions')).sessions || []; }

  async function createNewThread(projectId = state.activeProjectId) {
    if (state.streaming) { toast('A turn is running — stop it before starting a new thread.', ''); return; }
    if (projectId && projectId !== state.activeProjectId) {
      await selectProject(projectId, false).catch(err => { reportError(err); return; });
      if (state.activeProjectId !== projectId) return;
    }
    state.activeSessionId = null; state.activeSession = null;
    state.lastError = null; state.lastNotice = null; state.partialReply = null;
    state.composerDrafts.delete('__new__');
    state.view = 'studio'; syncChrome(); render();
    requestAnimationFrame(() => document.getElementById('composer-input')?.focus());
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
        const pace = state.prefs.streamPace;
        // Progressive smooth reveal using interval so buffered SSE bursts stay smooth under reduced-motion and unfocused windows.
        const step = pace === 'instant'
          ? remaining
          : pace === 'fast'
            ? Math.max(6, Math.min(64, Math.ceil(remaining / 4)))
            : Math.max(2, Math.min(28, Math.ceil(remaining / 10)));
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
    const stick = isNearBottom(document.getElementById('thread-scroll'));
    const done = pendingFinalize; pendingFinalize = null;
    const elapsedSec = ((Date.now() - state.streamStartedAt) / 1000).toFixed(1);
    const partialVisible = splitThinkTags(state.streamText || '').visible.trim();
    const usedTools = state.streamTools.length > 0;
    const snapshot = done?.snapshot || null;
    const status = snapshot?.status || (done?.streamCancelling ? 'cancelled' : (done?.streamError ? 'failed' : 'completed'));
    const cancelled = status === 'cancelled';
    const failed = status === 'failed' || Boolean(done?.streamError && !cancelled);
    state.streaming = false;
    state.streamCancelling = false;
    state.streamSessionId = null;
    state.optimisticUser = null;
    state.streamDoneReceived = false;

    let snapshotSession = snapshot?.session || null;
    if (snapshotSession && state.activeSessionId && snapshotSession.id !== state.activeSessionId) snapshotSession = null; // stale turn from another thread
    const base = snapshotSession || state.activeSession;
    let undelivered = false;
    if (base) {
      const merged = { ...base, messages: Array.isArray(base.messages) ? [...base.messages] : [] };
      const msgs = merged.messages;
      if (done?.optimisticText) {
        const prior = Math.max(0, Number(done.priorMessageCount) || 0);
        const present = msgs.some((m, i) => i >= Math.max(0, prior - 1) && m?.role === 'user' && m.content === done.optimisticText);
        if (!present) {
          msgs.push({ role: 'user', content: done.optimisticText, createdAt: new Date().toISOString(), localOnly: true });
          undelivered = true;
        }
      }
      if ((failed || cancelled) && partialVisible) {
        const last = msgs[msgs.length - 1];
        if (!(last?.role === 'assistant' && last.content === partialVisible)) {
          msgs.push({ role: 'assistant', content: partialVisible, createdAt: new Date().toISOString(), localInterrupted: cancelled ? 'cancelled' : 'failed' });
        }
      }
      state.activeSession = merged;
      if (snapshotSession) state.activeSessionId = snapshotSession.id;
      if (snapshotSession) {
        const lastAi = [...msgs].reverse().find(m => m.role === 'assistant' && !m.localInterrupted);
        if (lastAi?.createdAt) state.lastDurationByMsg.set(lastAi.createdAt, { elapsedSec, hasTools: usedTools });
      }
    } else if (done?.optimisticText && failed) {
      undelivered = true;
    }

    if (cancelled) {
      state.lastError = null;
      state.lastNotice = 'Generation stopped before completion.';
    } else if (failed) {
      state.lastNotice = null;
      state.lastError = snapshot?.error || done?.streamError?.message || state.lastError || 'Agent turn failed.';
      if (undelivered && done?.optimisticText) state.composerDrafts.set(draftKey(), done.optimisticText);
      toast(state.lastError, 'err');
    } else {
      state.lastError = null;
      state.lastNotice = null;
    }
    state.streamText = ''; state.streamShown = ''; state.streamReasoning = ''; state.streamTools = []; state.thinkUserOpen = null;
    syncChrome(); render();
    if (stick) scrollEnd();
  }

  async function resyncActiveProject() {
    const pid = state.activeProjectId;
    const [ov, full, arts] = await Promise.all([
      api('GET', '/api/overview').catch(() => null),
      pid ? api('GET', '/api/projects/' + encodeURIComponent(pid)).catch(() => null) : Promise.resolve(null),
      pid ? api('GET', '/api/projects/' + encodeURIComponent(pid) + '/artifacts').catch(() => null) : Promise.resolve(null)
    ]);
    if (ov) state.overview = ov;
    if (pid !== state.activeProjectId) return;
    if (full?.project) {
      state.activeProject = full.project;
      if (!state.workbenchDirty) state.workbenchText = JSON.stringify(full.project, null, 2);
    }
    if (arts) {
      state.activeArtifacts = arts.artifacts || [];
      if (state.selectedMediaRel && !state.activeArtifacts.some(a => a.relPath === state.selectedMediaRel)) state.selectedMediaRel = null;
    }
  }

  async function cancelTurn() {
    if (!state.streaming || state.streamCancelling) return;
    const sid = state.streamSessionId || state.activeSessionId;
    if (!sid) return;
    state.streamCancelling = true;
    updateLive();
    const stopBtn = document.querySelector('.send-btn.stop');
    if (stopBtn) { stopBtn.disabled = true; stopBtn.setAttribute('aria-busy', 'true'); }
    try {
      await api('POST', '/api/chat/sessions/' + encodeURIComponent(sid) + '/cancel', {});
    } catch (err) {
      state.streamCancelling = false;
      const current = document.querySelector('.send-btn.stop');
      if (current) { current.disabled = false; current.removeAttribute('aria-busy'); }
      updateLive();
      reportError(err);
    }
  }

  function beginStreamUi(optimisticText) {
    clearStreamTimers();
    pendingFinalize = null;
    state.streaming = true;
    state.streamCancelling = false;
    state.streamDoneReceived = false;
    state.streamSessionId = state.activeSessionId;
    state.streamStartedAt = Date.now();
    state.streamText = '';
    state.streamShown = '';
    state.streamReasoning = '';
    state.streamTools = [];
    state.streamStatusNote = '';
    state.streamContext = null;
    state.streamLiveTokPerSec = null;
    state.thinkUserOpen = null;
    state.optimisticUser = optimisticText;
    state.lastError = null;
    state.lastNotice = null;
    syncChrome(); render(); scrollEnd();
    startStreamVisuals();
  }

  async function runStream(url, payload, { optimisticText = null, alreadyStarted = false, priorMessageCount = null } = {}) {
    const startCount = priorMessageCount !== null
      ? priorMessageCount
      : (Array.isArray(state.activeSession?.messages) ? state.activeSession.messages.length : 0);
    if (!alreadyStarted) beginStreamUi(optimisticText);
    else state.streamSessionId = state.activeSessionId;

    let snapshot = null;
    let streamError = null;
    try {
      const res = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify(payload) });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || `HTTP ${res.status}`); }
      const reader = res.body?.getReader();
      if (!reader) throw new Error('Streaming response body is unavailable.');
      const dec = new TextDecoder();
      let buf = '';
      const handleLine = rawLine => {
        const line = rawLine.trim();
        if (!line) return;
        let evt; try { evt = JSON.parse(line); } catch { return; }
        if (evt.type === 'turn_ack') { if (evt.sessionId) state.streamSessionId = evt.sessionId; }
        else if (evt.type === 'active_context') { state.streamContext = evt; updateLive(); }
        else if (evt.type === 'retry_scheduled') { state.streamStatusNote = `Retrying (${evt.attempt}/${evt.maxRetries})…`; updateLive(); }
        else if (evt.type === 'context_compacted') { state.streamStatusNote = evt.droppedCount ? `Compacted ${evt.droppedCount} older msgs…` : 'Compacted older tool output…'; updateLive(); }
        else if (evt.type === 'steer_applied') { state.streamStatusNote = 'Applied mid-turn steer'; updateLive(); }
        else if (evt.type === 'assistant_delta') {
          state.streamStatusNote = '';
          state.streamText += evt.delta || '';
          const elapsedS = Math.max(0.2, (Date.now() - state.streamStartedAt) / 1000);
          state.streamLiveTokPerSec = (state.streamText.length / 4) / elapsedS;
          const tokEl = document.getElementById('ct-tok');
          if (tokEl) tokEl.textContent = `⏱ ${state.streamLiveTokPerSec.toFixed(state.streamLiveTokPerSec >= 100 ? 0 : 1)} tok/s`;
        }
        else if (evt.type === 'reasoning_delta') { state.streamReasoning += evt.delta || ''; updateLive(); }
        else if (evt.type === 'assistant.reasoning.status') { state.streamReasoning = evt.status || 'Thinking…'; updateLive(); }
        else if (evt.type === 'tool_running') { state.streamStatusNote = ''; state.streamTools.push({ id: evt.toolCallId, name: evt.name, status: 'running' }); updateLive(); }
        else if (evt.type === 'tool_result') { const t = state.streamTools.find(x => x.id === evt.toolCallId); if (t) { t.status = evt.loopBlocked ? 'loop-blocked' : (evt.denied ? 'denied' : (evt.ok ? 'ok' : 'error')); t.durationMs = evt.durationMs; } updateLive(); }
        else if (evt.type === 'queued_input_ready') { state.lastNotice = `${evt.count} queued follow-up message(s) waiting in inbox.`; }
        else if (evt.type === 'error') { state.lastError = evt.error || 'Agent turn failed.'; }
        else if (evt.type === 'snapshot') {
          snapshot = evt;
          const elapsedS = Math.max(0.2, (Date.now() - state.streamStartedAt) / 1000);
          const estTokens = state.streamText.length > 0 ? state.streamText.length / 4 : 0;
          if (estTokens > 0) state.lastTokPerSec = estTokens / elapsedS;
        }
      };
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) { handleLine(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
      }
      buf += dec.decode();
      if (buf.trim()) handleLine(buf);
    } catch (err) {
      streamError = err;
    }

    // Refresh server-side state even after errors/cancel: tools may have changed files before failing.
    await Promise.allSettled([refreshSessions(), resyncActiveProject()]);
    // Fetch the authoritative transcript for this turn: a dropped connection may still have persisted the
    // user message (and any tool output) server-side, so the local merge must not guess.
    if (!snapshot?.session) {
      const sid = state.streamSessionId || state.activeSessionId;
      if (sid) {
        const fresh = await api('GET', '/api/chat/sessions/' + encodeURIComponent(sid)).then(d => d.session).catch(() => null);
        if (fresh) snapshot = { ...(snapshot || {}), session: fresh };
      }
    }
    syncChrome();
    pendingFinalize = { snapshot, streamError, optimisticText, priorMessageCount: startCount, streamCancelling: state.streamCancelling };
    state.streamDoneReceived = true;
    const { visible } = splitThinkTags(state.streamText);
    const mustFlush = Boolean(streamError) || ['cancelled', 'failed'].includes(snapshot?.status);
    if (mustFlush || state.streamShown.length >= visible.length) {
      state.streamShown = visible;
      finishStreamVisuals();
    }
  }

  async function sendMessage(text) {
    const trimmed = String(text || '').trim(); if (!trimmed) return;
    try {
      if (trimmed.startsWith('/') && !state.streaming && await handleSlash(trimmed)) return;
      if (state.streaming) {
        const s = await ensureSession();
        await api('POST', '/api/chat/sessions/' + encodeURIComponent(s.id) + '/steer', { text: trimmed, delivery: 'steer' });
        toast('Steering note queued.', 'ok');
        return;
      }
      const priorMessageCount = Array.isArray(state.activeSession?.messages) ? state.activeSession.messages.length : 0;
      // Show optimistic prompt + Thinking… immediately before session creation or DPAPI decrypt.
      beginStreamUi(trimmed);
      let s;
      try {
        s = await ensureSession();
      } catch (err) {
        pendingFinalize = { snapshot: null, streamError: err, optimisticText: trimmed, priorMessageCount, streamCancelling: false };
        finishStreamVisuals();
        return;
      }
      const llm = state.providers?.slots?.find(x => x.id === 'llm');
      await runStream(
        '/api/chat/sessions/' + encodeURIComponent(s.id) + '/message',
        { message: trimmed, mode: s.mode, permissionMode: s.permissionMode, model: s.model || llm?.model || undefined },
        { optimisticText: trimmed, alreadyStarted: true, priorMessageCount }
      );
    } catch (err) {
      restoreComposerDraft(text);
      throw err;
    }
  }
  async function approve(decision, allowScope = 'once', feedback = '') {
    const p = state.activeSession?.pendingApproval; if (!p) return;
    await runStream('/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/approve', { approvalId: p.approvalId, decision, allowScope, feedback, args: p.args });
  }

  function scrollEnd() {
    requestAnimationFrame(() => {
      const b = document.getElementById('thread-scroll');
      if (b) b.scrollTop = b.scrollHeight;
    });
  }
  function updateLive(reasonOverride) {
    const slot = document.getElementById('live-slot');
    if (!slot) return;
    const stick = isNearBottom(document.getElementById('thread-scroll'));
    slot.replaceChildren(buildLiveNode(reasonOverride));
    if (stick) scrollEnd();
  }
  function buildLiveNode(reasonOverride) {
    const parsed = splitThinkTags(state.streamText);
    const reasoning = reasonOverride !== undefined ? reasonOverride : (state.streamReasoning || parsed.think);
    const elapsed = ((Date.now() - state.streamStartedAt) / 1000).toFixed(1) + 's';
    const runningTool = state.streamTools.find(t => t.status === 'running');
    const baseLabel = state.streamCancelling ? 'Stopping…' : runningTool ? `Running ${runningTool.name}` : (state.streamShown ? 'Writing' : 'Thinking');
    const statusLabel = state.streamStatusNote ? `${baseLabel} · ${state.streamStatusNote}` : baseLabel;
    const kids = [
      el('div', { class: 'live-status' }, [
        el('span', { class: 'think-pulse', 'aria-hidden': 'true' }),
        el('span', { class: 'think-shimmer', text: statusLabel }),
        el('span', { class: 'live-elapsed', id: 'live-elapsed', text: elapsed })
      ])
    ];
    const ctx = state.streamContext;
    if (ctx && (ctx.profileName || (ctx.skills && ctx.skills.length))) {
      const ctxParts = [];
      if (ctx.profileName) ctxParts.push(ctx.profileName);
      if (ctx.skills?.length) ctxParts.push(`skills: ${ctx.skills.join(', ')}`);
      kids.push(el('div', { class: 'msg-note mono', text: ctxParts.join(' · ') }));
    }
    if (reasoning) {
      const thinkOpen = state.thinkUserOpen !== null ? state.thinkUserOpen : !state.streamShown;
      const thinkSummary = el('summary', { onclick: () => { state.thinkUserOpen = !thinkOpen; } }, [el('span', { text: state.streamShown ? 'Thought process' : 'Thinking…' })]);
      kids.push(el('details', { class: 'think-card', open: thinkOpen }, [
        thinkSummary,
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
      const frag = renderMd(state.streamShown);
      const cursor = el('span', { class: 'stream-cursor', 'aria-hidden': 'true' });
      p.appendChild(frag);
      const lastBlock = p.lastElementChild;
      if (lastBlock && ['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE'].includes(lastBlock.tagName)) lastBlock.appendChild(cursor);
      else p.appendChild(cursor);
      kids.push(p);
    }
    return el('div', { class: 'msg-ai' }, kids);
  }

  function render() {
    if (state.token) stopPlaybackIfHidden();
    const focus = captureFocus();
    if (!state.token || (state.bootstrapError && !state.overview)) {
      const msg = state.bootstrapError || 'Connect to local Motion Studio runtime to start.';
      root.replaceChildren(el('div', { class: 'page-scroll' }, el('div', { class: 'empty-state', style: 'display:flex;flex-direction:column;align-items:center;gap:12px' }, [
        el('div', { text: msg }),
        el('button', { type: 'button', class: 'btn btn-primary small', text: state.token ? 'Retry connection' : 'Enter runtime token', onclick: () => { if (state.token) bootstrap(); else openDialog(unlockDialog); } })
      ])));
      restoreFocus(focus);
      return;
    }
    if (state.view === 'studio') renderStudio();
    else if (state.view === 'projects') renderProjects();
    else if (state.view === 'workbench') renderWorkbench();
    else if (state.view === 'settings') renderSettings();
    restoreFocus(focus);
  }

  function buildComposer({ centered = false } = {}) {
    const s = state.activeSession;
    const savedDraft = state.composerDrafts.get(draftKey()) || '';
    const slashPop = el('div', { class: 'slash-pop', id: 'slash-pop', role: 'listbox', 'aria-label': 'Slash commands', hidden: true });
    const ta = el('textarea', {
      id: 'composer-input', rows: centered ? 2 : 2,
      placeholder: state.streaming ? 'Steer the agent…' : 'Plan, direct, render or / for commands',
      'aria-label': 'Prompt', role: 'combobox', 'aria-autocomplete': 'list',
      'aria-controls': 'slash-pop', 'aria-expanded': 'false'
    });
    ta.value = savedDraft;
    const form = el('form', { class: 'composer' });
    let slashItems = [];
    let slashIdx = 0;
    let cmdBtn = null;

    function setSlashExpanded(open) {
      slashPop.hidden = !open;
      ta.setAttribute('aria-expanded', String(open));
      if (!open) ta.removeAttribute('aria-activedescendant');
      if (cmdBtn) cmdBtn.setAttribute('aria-expanded', String(open));
    }
    function setSlashIndex(next) {
      if (!slashItems.length) return;
      slashIdx = (next + slashItems.length) % slashItems.length;
      for (let i = 0; i < slashPop.children.length; i++) {
        slashPop.children[i].setAttribute('aria-selected', String(i === slashIdx));
      }
      ta.setAttribute('aria-activedescendant', 'slash-opt-' + slashIdx);
      slashPop.querySelector('#slash-opt-' + slashIdx)?.scrollIntoView({ block: 'nearest' });
    }
    function chooseSlash(cmd) {
      if (!cmd) return;
      ta.value = '/' + cmd.name + (cmd.name === 'effects' ? ' ' : '');
      state.composerDrafts.set(draftKey(), ta.value);
      setSlashExpanded(false);
      ta.focus();
      try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch {}
    }
    function showSlash(filter) {
      slashItems = state.commands.filter(c => !filter || c.name.startsWith(filter));
      slashIdx = 0;
      if (!slashItems.length) { setSlashExpanded(false); return; }
      slashPop.replaceChildren(...slashItems.map((c, i) =>
        el('div', {
          id: 'slash-opt-' + i, role: 'option', class: 'slash-opt', 'aria-selected': String(i === 0),
          onmousedown: e => { e.preventDefault(); chooseSlash(c); },
          onmousemove: () => { if (slashIdx !== i) setSlashIndex(i); }
        }, [
          el('span', { class: 'mono slash-opt-name', text: '/' + c.name }),
          el('span', { class: 'dim slash-opt-desc', text: c.description })
        ])
      ));
      setSlashExpanded(true);
      setSlashIndex(0);
    }

    ta.addEventListener('input', () => {
      state.composerDrafts.set(draftKey(), ta.value);
      if (ta.value.startsWith('/') && !ta.value.includes(' ') && !ta.value.includes('\n')) showSlash(ta.value.slice(1).toLowerCase());
      else if (!slashPop.hidden) setSlashExpanded(false);
    });
    ta.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return; // never hijack IME composition before preventDefault
      if (!slashPop.hidden && slashItems.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIndex(slashIdx + 1); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIndex(slashIdx - 1); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); chooseSlash(slashItems[slashIdx]); return; }
        if (e.key === 'Escape') { e.preventDefault(); setSlashExpanded(false); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    });
    ta.addEventListener('blur', () => {
      setTimeout(() => { if (document.activeElement !== ta && !slashPop.hidden) setSlashExpanded(false); }, 0);
    });
    form.addEventListener('submit', e => {
      e.preventDefault();
      const v = ta.value; if (!v.trim()) return;
      state.composerDrafts.delete(draftKey());
      ta.value = '';
      setSlashExpanded(false);
      runAction(() => sendMessage(v))();
    });

    const curMode = s?.mode || state.prefs.defaultMode;
    const curPerm = s?.permissionMode || state.prefs.defaultPerm;
    const llmSlot = state.providers?.slots?.find(x => x.id === 'llm');
    const modelOpts = state.llmModels.length ? state.llmModels : (llmSlot?.model ? [{ id: llmSlot.model, label: llmSlot.model }] : []);
    const activeMod = s?.model || llmSlot?.model || '';

    cmdBtn = el('button', {
      type: 'button', class: 'icon-btn', title: 'Commands (/)', 'aria-label': 'Show commands', 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
      onclick: () => {
        if (!slashPop.hidden) { setSlashExpanded(false); }
        else { showSlash(''); ta.focus(); }
      }
    }, svg(I.plus, 15));

    form.append(
      el('label', { for: 'composer-input', class: 'visually-hidden', text: 'Message' }),
      ta,
      el('div', { class: 'composer-bar' }, [
        el('div', { class: 'composer-left' }, [
          cmdBtn,
          modelOpts.length ? el('select', {
            class: 'c-model-select', 'aria-label': 'Model',
            onchange: async e => {
              const sel = e.currentTarget;
              await withBusy(sel, async () => {
                const ss = await ensureSession();
                state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { model: sel.value })).session;
                const cur = getActiveModelLimits();
                if (cur.modelId && !cur.contextWindow) ensureModelContextWindow(cur.entryId, cur.modelId);
                syncChrome();
              });
              if (sel.isConnected) render();
            }
          }, modelOpts.map(m => el('option', { value: m.id, text: m.contextWindow ? `${m.label || m.id} (${formatContextTokens(m.contextWindow)})` : (m.label || m.id), selected: m.id === activeMod }))) : null,
          el('button', {
            type: 'button', class: 'c-pill', 'aria-pressed': String(curMode === 'plan'), 'data-focus-key': 'composer-mode',
            text: curMode === 'plan' ? 'Plan' : 'Build', title: 'Toggle Plan (read-only) / Build',
            onclick: e => withBusy(e.currentTarget, async () => {
              const ss = await ensureSession();
              state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { mode: curMode === 'plan' ? 'build' : 'plan' })).session;
              syncChrome(); render();
            })
          }),
          el('button', {
            type: 'button', class: 'c-pill', 'aria-pressed': String(curPerm === 'allow-workspace'), 'data-focus-key': 'composer-perm',
            text: curPerm === 'allow-workspace' ? 'Auto workspace' : 'Ask before edits', title: 'Toggle approval mode',
            onclick: e => withBusy(e.currentTarget, async () => {
              const ss = await ensureSession();
              state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { permissionMode: curPerm === 'allow-workspace' ? 'ask' : 'allow-workspace' })).session;
              syncChrome(); render();
            })
          }),
          (() => {
            const engineDefs = [
              ['motionStudio', 'Motion Studio', 'Toggle Motion Studio core renders in this chat'],
              ['effectcraft', 'EffectCraft', 'Toggle EffectCraft VFX/compositing in this chat'],
              ['filmcraft', 'FilmCraft', 'Toggle FilmCraft editorial/export in this chat'],
              ['blender', 'Blender', 'Toggle Blender 3D / Grease Pencil character rigs in this chat'],
              ['sculta', 'Sculta', 'Toggle optional Sculta CAD / hard-surface 3D props in this chat']
            ];
            const activeCount = engineDefs.filter(([k]) => k === 'sculta'
              ? state.activeSession?.enabledEngines?.sculta === true
              : state.activeSession?.enabledEngines?.[k] !== false).length;
            return el('div', { class: 'engines-wrap' }, [
              el('button', {
                type: 'button',
                class: 'c-pill',
                'aria-expanded': String(state.enginesMenuOpen),
                'data-focus-key': 'composer-engines-toggle',
                text: `Engines (${activeCount})`,
                title: 'Configure active render & craft engines for this chat',
                onclick: () => { state.enginesMenuOpen = !state.enginesMenuOpen; render(); }
              }),
              state.enginesMenuOpen ? el('div', { class: 'engines-popover', role: 'group', 'aria-label': 'Active engines' },
                engineDefs.map(([engKey, engLabel, engTitle]) => {
                  const engOn = engKey === 'sculta'
                    ? state.activeSession?.enabledEngines?.sculta === true
                    : state.activeSession?.enabledEngines?.[engKey] !== false;
                  return el('button', {
                    type: 'button',
                    class: 'c-pill',
                    'aria-pressed': String(engOn),
                    'data-focus-key': 'composer-engine-' + engKey,
                    title: engTitle,
                    onclick: e => withBusy(e.currentTarget, async () => {
                      const ss = await ensureSession();
                      const cur = ss.enabledEngines || { motionStudio: true, effectcraft: true, filmcraft: true, blender: true, sculta: false };
                      const next = { ...cur, [engKey]: !engOn };
                      state.activeSession = (await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(ss.id), { enabledEngines: next })).session;
                      syncChrome(); render();
                    })
                  }, [
                    el('span', { text: engLabel }),
                    el('span', { class: 'mono', text: engOn ? 'ON' : 'OFF' })
                  ]);
                })
              ) : null
            ]);
          })()
        ]),
        el('div', { class: 'composer-right' }, [
          (() => {
            const { entryId, modelId, contextWindow } = getActiveModelLimits();
            if (modelId && !contextWindow) ensureModelContextWindow(entryId, modelId);
            return buildComposerTelemetry({
              streaming: state.streaming,
              tokPerSec: state.streaming ? state.streamLiveTokPerSec : state.lastTokPerSec,
              ctxPct: estimateContextPercent(state.activeSession, { contextWindowTokens: contextWindow }),
              contextWindowTokens: contextWindow
            });
          })(),
          state.streaming
            ? el('button', {
              type: 'button', class: 'send-btn stop',
              title: state.streamCancelling ? 'Stopping…' : 'Stop',
              'aria-label': state.streamCancelling ? 'Stopping generation' : 'Stop generation',
              disabled: state.streamCancelling, 'aria-busy': state.streamCancelling ? 'true' : null,
              onclick: e => withBusy(e.currentTarget, cancelTurn)
            }, svg(I.stop, 12))
            : el('button', { type: 'submit', class: 'send-btn', title: 'Send', 'aria-label': 'Send message' }, svg(I.arrowUp, 15))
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
    pane.appendChild(buildAiWorkspaceBar({
      api,
      toast,
      state,
      ensureSession,
      sendMessage,
      loadSessionById: id => selectSession(id),
      onProjectUpdated: proj => {
        state.activeProject = proj;
        state.workbenchText = JSON.stringify(proj, null, 2);
        state.workbenchDirty = false;
      },
      onProviderChanged: async entryId => {
        try {
          const qs = entryId ? `?entryId=${encodeURIComponent(entryId)}` : '';
          const r = await api('GET', '/api/chat/models' + qs);
          state.llmModels = r.models || [];
          cacheModelLimits(r.entryId || entryId || 'default', state.llmModels);
          const cur = getActiveModelLimits();
          if (cur.modelId && !cur.contextWindow) ensureModelContextWindow(cur.entryId, cur.modelId);
          syncModelDropdown();
          render();
        } catch {}
      }
    }));

    const s = state.activeSession;
    const msgs = s?.messages || [];

    if (!msgs.length && !state.streaming) {
      const heroMark = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      heroMark.setAttribute('width', '28'); heroMark.setAttribute('height', '28');
      heroMark.setAttribute('viewBox', '0 0 24 24'); heroMark.setAttribute('fill', 'none');
      heroMark.setAttribute('aria-hidden', 'true');
      const hc = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      hc.setAttribute('cx', '12'); hc.setAttribute('cy', '12'); hc.setAttribute('r', '2.3'); hc.setAttribute('fill', 'currentColor');
      const hp = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      hp.setAttribute('d', 'M12 2.5v5.5M12 16v5.5M2.5 12H8M16 12h5.5M5.28 5.28l3.9 3.9M14.82 14.82l3.9 3.9M18.72 5.28l-3.9 3.9M9.18 14.82l-3.9 3.9');
      hp.setAttribute('stroke', 'currentColor'); hp.setAttribute('stroke-width', '2.1'); hp.setAttribute('stroke-linecap', 'round');
      heroMark.append(hc, hp);

      const okCount = state.doctor ? (state.doctor.checks || []).filter(c => c.available).length : null;
      const missCount = state.doctor ? (state.doctor.missing || []).length : 0;
      const stripSummary = okCount !== null
        ? (missCount ? `${okCount} engines ready · ${missCount} missing` : `${okCount} local engines ready`)
        : 'Local motion-render@1.1.0 & craft stack';

      const suggestions = [
        [I.play, 'Direct', 'a 30-second vertical Reel with kinetic captions and warm Sanzo Wada tones', 'Direct a 30-second vertical Reel with kinetic captions and a cohesive Sanzo Wada palette.'],
        [I.shield, 'Audit', 'the active project for QA defects, safe-area violations, and audio issues', '/qa'],
        [I.grid, 'Route', 'every scene across motion-render, EffectCraft, Blender, and FilmCraft', '/route'],
        [I.list, 'Inspect', 'live video scopes, EffectCraft effects, and local engine readiness', '/doctor']
      ];

      const hero = el('div', { class: 'hero-wrap' }, [
        el('div', { class: 'hero-inner' }, [
          el('div', { class: 'hero-head' }, [
            el('span', { class: 'hero-mark' }, heroMark),
            el('h1', { class: 'hero-title', text: 'Create Videos Worth Watching' })
          ]),
          el('div', { class: 'hero-composer-slot' }, buildComposer({ centered: true })),
          !state.heroStripDismissed ? el('div', { class: 'hero-status-strip' }, [
            el('div', { class: 'hero-status-copy' }, [
              el('strong', { text: stripSummary + '.' }),
              el('button', { type: 'button', class: 'hero-status-link', text: 'Configure Craft stack', onclick: () => openSettings('craft') })
            ]),
            el('div', { class: 'hero-status-actions' }, [
              el('button', { type: 'button', class: 'hero-status-btn', text: 'Preview Stage', onclick: () => { state.view = 'studio'; setDrawerTab('preview'); } }),
              el('button', { type: 'button', class: 'hero-status-dismiss', title: 'Dismiss status bar', 'aria-label': 'Dismiss status bar', onclick: () => { state.heroStripDismissed = true; render(); } }, svg(I.x, 14))
            ])
          ]) : null,
          el('div', { class: 'hero-suggest' }, [
            el('div', { class: 'hero-suggest-lbl', text: 'Suggested for today' }),
            ...suggestions.map(([iconPath, verb, desc, cmd]) => el('button', {
              type: 'button', class: 'hero-suggest-row',
              onclick: () => runAction(() => sendMessage(cmd))()
            }, [
              svg(iconPath, 15),
              el('span', { class: 'hero-suggest-text' }, [
                el('strong', { text: verb + ' ' }),
                el('span', { text: desc })
              ])
            ]))
          ])
        ])
      ]);
      pane.appendChild(hero);
    } else {
      const inner = el('div', { class: 'thread-inner' });
      const toolMap = new Map();
      for (const m of msgs) if (m.role === 'tool' && m.toolCallId) toolMap.set(m.toolCallId, m);
      for (const m of msgs) {
        if (m.role === 'user') {
          inner.appendChild(el('div', { class: 'msg-user' + (m.localOnly ? ' not-sent' : ''), text: m.content || '' }));
          if (m.localOnly) inner.appendChild(el('div', { class: 'msg-note', text: 'Not delivered — the request failed before reaching the runtime.' }));
        }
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
          // Inline clickable media chips when reply mentions real active project artifacts.
          const combinedRefText = (splitRes.visible || '') + ' ' + (m.toolCalls || []).map(tc => toolMap.get(tc.id)?.content || '').join(' ');
          const matchedArts = (state.activeArtifacts || []).filter(a => {
            if (!['video', 'image', 'audio'].includes(a.kind) || !a.relPath) return false;
            const baseName = String(a.relPath).split('/').pop();
            return baseName && baseName.length >= 5 && combinedRefText.includes(baseName);
          }).slice(0, 6);
          if (matchedArts.length) {
            const gallery = buildInlineMediaGallery(matchedArts, {
              onOpenPreview: a => { state.selectedMediaRel = a.relPath; state.drawerTab = 'preview'; syncChrome(); render(); }
            });
            if (gallery) kids.push(gallery);
          }
          if (splitRes.visible && !state.streaming) {
            const toolCount = (m.toolCalls || []).length;
            kids.push(el('div', { class: 'ai-msg-actions' }, [
              el('button', {
                type: 'button', class: 'btn-ghost', style: 'font-size:11px;padding:2px 7px;border-radius:4px',
                text: 'Copy',
                onclick: e => {
                  copyText(splitRes.visible, 'Reply copied.');
                  const b = e.currentTarget; b.textContent = 'Copied';
                  setTimeout(() => { if (b.isConnected) b.textContent = 'Copy'; }, 1200);
                }
              }),
              toolCount ? el('span', { text: `${toolCount} tool call${toolCount === 1 ? '' : 's'}` }) : null,
              durMeta ? el('span', { text: `${durMeta.elapsedSec}s` }) : null
            ]));
          }
          if (m.localInterrupted) {
            kids.push(el('div', { class: 'msg-note', text: m.localInterrupted === 'cancelled' ? 'Stopped before completion. This partial reply is shown in this view only.' : 'Interrupted by an error. This partial reply is shown in this view only.' }));
          }
          inner.appendChild(el('div', { class: 'msg-ai' + (m.localInterrupted ? ' interrupted' : '') }, kids));
        }
      }
      if (state.optimisticUser) inner.appendChild(el('div', { class: 'msg-user', text: state.optimisticUser }));
      if (s?.pendingApproval && !state.streaming) {
        const p = s.pendingApproval;
        const fb = el('input', { type: 'text', placeholder: 'Optional guidance if denying…', 'aria-label': 'Optional guidance if denying' });
        inner.appendChild(el('div', { class: 'approval-card', role: 'group', 'aria-label': `Approve ${p.toolName || 'tool'}` }, [
          el('div', { class: 'approval-head' }, [el('span', { style: 'display:flex;align-items:center;gap:7px' }, [svg(I.shield, 14), `Approve ${p.toolName}`]), el('span', { class: 'tag warn', text: p.risk })]),
          el('pre', { class: 'approval-pre', text: JSON.stringify(p.args ?? {}, null, 2) }),
          el('div', { class: 'approval-hash', text: 'sha256: ' + (p.argumentsSha256 || '') }),
          el('div', { class: 'approval-btns' }, [
            el('button', { type: 'button', class: 'btn small btn-primary', text: 'Allow', disabled: state.streaming, onclick: e => withBusy(e.currentTarget, () => approve('allow', 'once')) }),
            p.canAllowSession ? el('button', { type: 'button', class: 'btn small btn-ok', text: 'Allow session', disabled: state.streaming, onclick: e => withBusy(e.currentTarget, () => approve('allow', 'session')) }) : null,
            fb,
            el('button', { type: 'button', class: 'btn small btn-danger', text: 'Deny', disabled: state.streaming, onclick: e => withBusy(e.currentTarget, () => approve('deny', 'once', fb.value)) })
          ])
        ]));
      }
      if (state.streaming) inner.appendChild(el('div', { id: 'live-slot' }, buildLiveNode()));
      if (state.lastError && !state.streaming) {
        inner.appendChild(el('div', { class: 'approval-card error-card', role: 'alert' }, [
          el('div', { class: 'approval-head error-head' }, [el('span', { text: 'Turn failed' }), el('button', { type: 'button', class: 'btn small', text: 'Open Settings', onclick: () => { state.view = 'settings'; state.settingsTab = 'llm'; syncChrome(); render(); } })]),
          el('div', { class: 'muted', style: 'font-size:12.5px;word-break:break-word', text: state.lastError })
        ]));
      }
      if (state.lastNotice && !state.streaming) {
        inner.appendChild(el('div', { class: 'turn-notice dim', role: 'status', text: state.lastNotice }));
      }
      pane.append(el('div', { class: 'thread-scroll', id: 'thread-scroll' }, inner), el('div', { class: 'composer-dock' }, el('div', { class: 'composer-dock-inner' }, buildComposer())));
    }

    split.appendChild(pane);
    if (hasDrawer) {
      const MIN_DRAWER = 320, MAX_DRAWER = 720;
      const handle = el('div', {
        class: 'resizer-v', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical',
        'aria-label': 'Resize inspector panel', 'aria-valuemin': String(MIN_DRAWER),
        'aria-valuemax': String(MAX_DRAWER), 'aria-valuenow': String(state.drawerW)
      });
      const setDrawerWidth = (width, persist = false) => {
        state.drawerW = clampNumber(width, MIN_DRAWER, MAX_DRAWER, state.drawerW);
        document.documentElement.style.setProperty('--drawer-w', state.drawerW + 'px');
        handle.setAttribute('aria-valuenow', String(Math.round(state.drawerW)));
        if (persist) persistWidth(DRAWER_W_KEY, state.drawerW);
      };
      handle.addEventListener('pointerdown', e => {
        e.preventDefault(); handle.classList.add('dragging');
        try { handle.setPointerCapture(e.pointerId); } catch {}
        const startX = e.clientX, startW = state.drawerW;
        const move = ev => setDrawerWidth(startW + (startX - ev.clientX));
        const up = () => {
          handle.classList.remove('dragging');
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', up);
          handle.removeEventListener('pointercancel', up);
          persistWidth(DRAWER_W_KEY, state.drawerW);
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', up);
      });
      handle.addEventListener('keydown', e => {
        const step = e.shiftKey ? 48 : 16;
        if (e.key === 'ArrowLeft') { e.preventDefault(); setDrawerWidth(state.drawerW + step, true); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); setDrawerWidth(state.drawerW - step, true); }
        else if (e.key === 'Home') { e.preventDefault(); setDrawerWidth(MIN_DRAWER, true); }
        else if (e.key === 'End') { e.preventDefault(); setDrawerWidth(MAX_DRAWER, true); }
      });
      split.append(handle, buildDrawer());
    }

    const prevScrollEl = document.getElementById('thread-scroll');
    const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : null;
    const prevNearBottom = prevScrollEl ? isNearBottom(prevScrollEl) : true;
    root.replaceChildren(split);
    const nextScrollEl = document.getElementById('thread-scroll');
    if (nextScrollEl) {
      if (prevNearBottom || prevScrollTop === null) nextScrollEl.scrollTop = nextScrollEl.scrollHeight;
      else nextScrollEl.scrollTop = prevScrollTop;
    }
    if (hasDrawer && state.drawerTab === 'preview' && state.activeProject) requestAnimationFrame(syncPlayUi);
  }

  function refreshCraftCards(host, projectId) {
    const apps = ['effectcraft', 'filmcraft'];
    const cards = apps.map(app => {
      const sess = state.craftSessions.find(s => s.projectId === projectId && s.app === app) || {
        projectId, app, mode: 'live', connected: false, paused: false, queueDepth: 0, unknownOutcomeCount: 0, lastHistoryStateId: null
      };
      const dotCls = sess.unknownOutcomeCount > 0 ? 'err' : (sess.connected ? (sess.paused ? '' : 'ok') : 'idle');
      const statusLabel = sess.unknownOutcomeCount > 0
        ? `${sess.unknownOutcomeCount} unknown`
        : (sess.connected ? (sess.paused ? 'paused' : sess.mode) : 'offline');
      const bridgeInput = el('input', {
        type: 'text',
        class: 'craft-bridge-input mono',
        placeholder: app === 'filmcraft' ? 'Bridge 127.0.0.1:port' : 'Bridge port (e.g. 9877)',
        value: state.craftBridgeInputs[app] || '',
        'aria-label': `${app} live bridge endpoint`,
        oninput: e => { state.craftBridgeInputs[app] = e.currentTarget.value.trim(); }
      });
      const callSess = (action, method = 'POST', body = undefined) => runAction(async () => {
        const res = await api(method, `/api/craft/sessions/${encodeURIComponent(projectId)}/${app}/${action}`, body);
        if (action === 'frame' && res?.base64) {
          state.engineFrameApp = app;
          state.engineFrameUrl = `data:${res.mimeType || 'image/png'};base64,${res.base64}`;
          state.selectedMediaRel = '__engine_frame__';
          setDrawerTab('preview');
          toast(`Captured ${app} frame.`, 'ok');
          return;
        }
        if (res?.session) {
          const idx = state.craftSessions.findIndex(s => s.projectId === projectId && s.app === app);
          if (idx >= 0) state.craftSessions[idx] = res.session;
          else state.craftSessions.push(res.session);
        }
        if (res?.conflict) toast(res.reason || 'Undo refused: project modified externally.', 'err');
        else if (action === 'reconcile') toast(`Inspected ${app}: ${res.reconciledCount || 0} reconciled.`, 'ok');
        else if (action === 'undo' && res?.ok) toast(`Undid last AI step in ${app}.`, 'ok');
        render();
      });
      return el('div', { class: 'craft-card' }, [
        el('div', { class: 'craft-card-head' }, [
          el('span', { style: 'display:flex;align-items:center;gap:6px;font-weight:600;font-size:12px' }, [el('span', { class: 'dot ' + dotCls }), app === 'effectcraft' ? 'EffectCraft' : 'FilmCraft']),
          el('span', { class: 'tag ' + (sess.unknownOutcomeCount > 0 ? 'err' : (sess.connected && !sess.paused ? 'ok' : '')), text: statusLabel })
        ]),
        bridgeInput,
        el('div', { class: 'dim mono', style: 'font-size:10.5px', text: `state: ${sess.lastHistoryStateId || '—'} · q: ${sess.queueDepth || 0}` }),
        el('div', { class: 'craft-card-controls' }, [
          sess.connected
            ? el('button', { type: 'button', class: 'btn small', text: 'Disconnect', onclick: callSess('disconnect') })
            : el('button', { type: 'button', class: 'btn small btn-primary', text: 'Connect live', onclick: callSess('connect', 'POST', { mode: 'live', bridge: state.craftBridgeInputs[app] || null }) }),
          sess.paused
            ? el('button', { type: 'button', class: 'btn small btn-ok', text: 'Resume', onclick: callSess('resume') })
            : el('button', { type: 'button', class: 'btn small', text: 'Pause', onclick: callSess('pause') }),
          el('button', { type: 'button', class: 'btn small', text: 'Undo AI', onclick: callSess('undo', 'POST', {}) }),
          el('button', { type: 'button', class: 'btn small', text: 'Frame', onclick: callSess('frame', 'GET') }),
          sess.unknownOutcomeCount > 0
            ? el('button', { type: 'button', class: 'btn small btn-danger', text: 'Inspect', onclick: callSess('reconcile') })
            : null
        ])
      ]);
    });
    host.replaceChildren(...cards);
  }
  function refreshActivityFeed(host) {
    const ops = [...state.opLogOps].reverse();
    if (!ops.length) {
      host.replaceChildren(el('div', { class: 'empty-state', text: 'No Craft operations recorded yet.' }));
      return;
    }
    const rows = ops.map(op => {
      const tagCls = op.status === 'succeeded' ? 'ok'
        : (op.status === 'unknown_outcome' || op.status === 'failed' || op.status === 'denied' ? 'err'
          : (op.status === 'paused' || op.status === 'pending' ? 'warn' : ''));
      return el('details', { class: 'op-row' }, [
        el('summary', {}, [
          el('span', { class: 'tag', text: op.app }),
          el('span', { class: 'op-row-label', text: op.intentLabel || op.toolName }),
          el('span', { class: 'tag ' + tagCls, text: op.status })
        ]),
        el('div', { class: 'op-row-body', text: JSON.stringify({
          tool: op.toolName,
          risk: op.risk,
          approvedBy: op.approvedBy,
          historyBefore: op.historyStateBefore,
          historyAfter: op.historyStateAfter,
          error: op.error,
          args: op.args,
          result: op.result
        }, null, 2) })
      ]);
    });
    host.replaceChildren(...rows);
  }
  function buildDrawer() {
    const titles = { preview: 'Preview', activity: 'Activity', files: 'Files', qa: 'QA Checks' };
    const head = el('div', { class: 'drawer-head' }, [
      el('span', { class: 'drawer-title', text: titles[state.drawerTab] || 'Inspector' }),
      el('button', { type: 'button', class: 'icon-btn', title: 'Close panel', 'aria-label': 'Close panel', onclick: () => setDrawerTab(null) }, svg(I.x, 14))
    ]);
    const body = el('div', { class: 'drawer-body' });
    const proj = state.activeProject;

    if (!proj) body.appendChild(el('div', { class: 'empty-state', text: 'Select a project to inspect preview, files, and QA.' }));
    else if (state.drawerTab === 'preview') {
      const meta = projectMeta(proj);
      const cw = Math.max(1, Math.round(Number(meta.w) || 1920));
      const ch = Math.max(1, Math.round(Number(meta.h) || 1080));
      const media = state.selectedMediaRel === '__engine_frame__' && state.engineFrameUrl
        ? { kind: 'engine-frame', url: state.engineFrameUrl, name: state.engineFrameApp + ' frame' }
        : state.activeArtifacts.find(a => a.relPath === state.selectedMediaRel && (a.kind === 'video' || a.kind === 'image'));
      const visualArtifacts = state.activeArtifacts.filter(a => a.kind === 'video' || a.kind === 'image');
      const box = el('div', { class: 'stage-box', style: `aspect-ratio:${cw}/${ch}` });
      if (media?.kind === 'video') {
        if (state.videoErrorUrl === media.url) {
          box.appendChild(el('div', { class: 'empty-state', style: 'border:0;display:flex;flex-direction:column;gap:10px;align-items:center;justify-content:center;height:100%' }, [
            el('div', { text: 'Video preview unavailable.' }),
            el('div', { class: 'toolbar-row' }, [
              el('button', { type: 'button', class: 'btn small', text: 'Retry', onclick: runAction(async () => { await api('POST', '/api/auth/media-cookie').catch(() => {}); state.videoErrorUrl = null; state.videoCookieRetried = false; render(); }) }),
              el('button', { type: 'button', class: 'btn small btn-primary', text: 'Switch to live canvas', onclick: () => { stopPlayback(); state.videoErrorUrl = null; state.selectedMediaRel = null; render(); } })
            ])
          ]));
        } else {
          box.appendChild(el('video', {
            id: 'stage-video', src: media.url, controls: true, preload: 'metadata', playsinline: true,
            onplay: () => {
              if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
              state.playing = true; syncPlayUi();
            },
            onpause: () => { state.playing = false; syncPlayUi(); },
            onended: () => { state.playing = false; state.playFrame = meta.totalFrames; syncPlayUi(); },
            onerror: () => {
              state.playing = false;
              if (!state.videoCookieRetried) {
                state.videoCookieRetried = true;
                api('POST', '/api/auth/media-cookie').then(() => render()).catch(() => { state.videoErrorUrl = media.url; render(); });
              } else {
                state.videoErrorUrl = media.url;
                render();
              }
            },
            ontimeupdate: e => {
              const v = e.currentTarget;
              const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : (meta.totalFrames / Math.max(0.001, meta.fps));
              state.playFrame = Math.max(0, Math.min(meta.totalFrames, (v.currentTime / Math.max(0.001, dur)) * meta.totalFrames));
              syncTimeUi(meta);
            }
          }));
        }
      } else if (media?.kind === 'engine-frame') box.appendChild(el('img', { src: media.url, class: 'engine-frame-img', alt: 'Live frame rendered by ' + state.engineFrameApp }));
      else if (media?.kind === 'image') box.appendChild(el('img', { src: media.url, alt: media.name || 'Rendered image' }));
      else box.appendChild(el('canvas', { id: 'stage-canvas', role: 'img', 'aria-label': 'Live preview of the current scene' }));
      if (state.safeGuides) box.appendChild(el('div', { class: 'safe-overlay', 'aria-hidden': 'true' }, [el('div', { class: 'a' }), el('div', { class: 't' })]));

      const startPct = Math.max(0, Math.min(1, state.playFrame / Math.max(1, meta.totalFrames)));
      const scrub = el('input', {
        id: 'tr-scrub', type: 'range', class: 'scrub-slider', min: 0, max: Math.max(1, meta.totalFrames), step: 1,
        value: Math.round(Math.max(0, Math.min(meta.totalFrames, state.playFrame))),
        style: `--pct:${(startPct * 100).toFixed(2)}%`, 'aria-label': 'Scrub timeline'
      });
      scrub.addEventListener('input', () => {
        state.playFrame = Math.max(0, Math.min(meta.totalFrames, Number(scrub.value) || 0));
        const vid = document.getElementById('stage-video');
        if (vid) {
          const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : (meta.totalFrames / Math.max(0.001, meta.fps));
          try { vid.currentTime = (state.playFrame / Math.max(1, meta.totalFrames)) * dur; } catch {}
        } else if (state.playing) state.lastTick = performance.now();
        syncPlayUi();
      });

      const sourceRow = (visualArtifacts.length || state.engineFrameUrl) ? el('div', { class: 'stage-sources', role: 'group', 'aria-label': 'Preview source' }, [
        el('button', {
          type: 'button', class: 'c-pill', 'aria-pressed': String(!media), 'data-focus-key': 'preview-source-canvas', text: 'Live canvas', title: 'Live preview rendered from the project IR',
          onclick: () => { if (!state.selectedMediaRel) return; stopPlayback(); state.selectedMediaRel = null; state.playFrame = 0; render(); }
        }),
        state.engineFrameUrl ? el('button', {
          type: 'button', class: 'c-pill', 'aria-pressed': String(state.selectedMediaRel === '__engine_frame__'), 'data-focus-key': 'preview-source-engine-frame',
          text: `${state.engineFrameApp} frame`, title: 'Latest frame rendered by the live engine',
          onclick: () => { stopPlayback(); state.selectedMediaRel = '__engine_frame__'; render(); }
        }) : null,
        ...visualArtifacts.map(a => el('button', {
          type: 'button', class: 'c-pill source-pill', 'aria-pressed': String(state.selectedMediaRel === a.relPath),
          'data-focus-key': 'preview-source-' + a.relPath, text: a.name, title: 'Rendered output: ' + a.relPath,
          onclick: () => { if (state.selectedMediaRel === a.relPath) return; stopPlayback(); state.selectedMediaRel = a.relPath; state.playFrame = 0; render(); }
        }))
      ]) : null;

      body.append(
        ...(sourceRow ? [sourceRow] : []),
        box,
        el('div', { class: 'tr-bar' }, [
          el('button', { type: 'button', id: 'tr-play-btn', class: 'tr-play', 'aria-label': state.playing ? 'Pause preview' : 'Play preview', title: state.playing ? 'Pause' : 'Play', onclick: togglePlayback }, svg(state.playing ? I.pause : I.play, 12)),
          el('span', { class: 'tr-tc' }, [el('span', { id: 'tr-tc-now', text: fmtTc(state.playFrame, meta.fpsNum, meta.fpsDen) }), ` / ${fmtTc(meta.totalFrames, meta.fpsNum, meta.fpsDen)}`]),
          scrub,
          el('button', { type: 'button', class: 'c-pill', 'aria-pressed': String(state.safeGuides), 'data-focus-key': 'preview-guides', text: 'Guides', title: 'Toggle safe-area guides', onclick: () => { state.safeGuides = !state.safeGuides; render(); } }),
          el('button', { type: 'button', class: 'c-pill', 'aria-pressed': String(state.annotating), 'data-focus-key': 'preview-point', text: 'Point', title: 'Point-at-Frame box annotation (N)', onclick: () => { stopPlayback(); state.annotating = !state.annotating; render(); } }),
          el('button', { type: 'button', class: 'c-pill', 'aria-pressed': String(state.showScopes), 'data-focus-key': 'preview-scopes', text: 'Scopes', title: 'Toggle Waveform, RGB Parade & Vectorscope', onclick: () => { state.showScopes = !state.showScopes; render(); } })
        ]),
        el('div', { class: 'tl-lane', 'aria-label': 'Scenes' }, [
          el('div', { class: 'tl-needle', id: 'tl-needle', 'aria-hidden': 'true', style: `left:${(startPct * 100).toFixed(3)}%` }),
          ...(() => {
            const span = Math.max(1, meta.totalFrames);
            let cursor = 0;
            return meta.scenes.map((sc, idx) => {
              const sceneStart = Number.isFinite(sc.startFrame) ? sc.startFrame : cursor;
              const sceneDur = Math.max(1, Number(sc.durationFrames) || 30);
              cursor = Math.max(cursor, sceneStart + sceneDur);
              const leftPct = Math.max(0, Math.min(100, (sceneStart / span) * 100));
              const widthPct = Math.max(1.5, Math.min(100 - leftPct, (sceneDur / span) * 100));
              return el('button', {
                type: 'button', class: 'tl-clip', 'data-scene-idx': String(idx), 'data-focus-key': 'tl-clip-' + idx,
                style: `left:${leftPct.toFixed(2)}%;width:calc(${widthPct.toFixed(2)}% - 2px)`, 'aria-pressed': String(idx === state.selectedSceneIdx),
                title: `${sc.name || sc.id} · ${sceneDur}f @ ${fmtTc(sceneStart, meta.fpsNum, meta.fpsDen)}`,
                text: sc.name || sc.id,
                onclick: () => {
                  state.selectedSceneIdx = idx;
                  state.playFrame = sceneStart;
                  if (state.selectedMediaRel) { stopPlayback(); state.selectedMediaRel = null; }
                  render();
                }
              });
            });
          })()
        ])
      );
      const annotHost = el('div', { id: 'annot-popover-host' });
      body.appendChild(annotHost);
      if (state.annotating) {
        requestAnimationFrame(() => {
          if (!box.isConnected) return;
          attachFrameAnnotator({
            stageBox: box,
            popoverHost: annotHost,
            scene: meta.scenes[state.selectedSceneIdx] || null,
            canvasW: cw,
            canvasH: ch,
            frame: state.playFrame,
            fps: meta.fps,
            mediaRel: state.selectedMediaRel,
            onClose: () => { state.annotating = false; render(); },
            onSendAnnotation: async ({ prompt, snapshotDataUrl, frame: fNum, timeSeconds }) => {
              try {
                const ss = await ensureSession();
                if (snapshotDataUrl) {
                  const nextAtt = [...(ss.attachments || []).slice(-7), { name: `frame-${fNum}@${timeSeconds}s.png`, kind: 'image', excerpt: prompt.slice(0, 300) }];
                  await api('PATCH', `/api/chat/sessions/${encodeURIComponent(ss.id)}/context`, { attachments: nextAtt }).catch(() => {});
                }
                state.annotating = false;
                await sendMessage(prompt);
              } catch (err) { toast(err.message, 'err'); }
            }
          });
        });
      }
      if (state.showScopes) {
        const scopesObj = buildScopesPanel({
          api,
          projectId: state.activeProjectId,
          mediaRel: state.selectedMediaRel,
          playTimeSec: state.playFrame / Math.max(0.001, meta.fps),
          stageBox: box
        });
        body.appendChild(scopesObj.panel);
      }
      const sc = meta.scenes[state.selectedSceneIdx];
      if (sc) {
        body.appendChild(el('div', { class: 'list-card scene-card', id: 'scene-info-card' }, [
          el('strong', { class: 'scene-title', 'data-scene-title': '', text: sc.name || sc.id }),
          el('span', { class: 'dim scene-intent', 'data-scene-intent': '', text: sc.intent || 'No intent recorded.' }),
          el('span', { class: 'mono dim', 'data-scene-meta': '', text: `${sc.durationFrames || 0}f · ${(sc.layers || []).map(l => l.kind || l.type || 'layer').join(', ')}` })
        ]));
      }
    } else if (state.drawerTab === 'activity') {
      ensureOpLogStream(state.activeProjectId);
      const cardsHost = el('div', { id: 'craft-status-host', class: 'craft-status-grid' });
      refreshCraftCards(cardsHost, state.activeProjectId);
      const feedHost = el('div', { id: 'activity-feed-host', class: 'activity-feed' });
      refreshActivityFeed(feedHost);
      body.append(cardsHost, feedHost);
    } else if (state.drawerTab === 'files') {
      if (!state.activeArtifacts.length) body.appendChild(el('div', { class: 'empty-state', text: 'No renders or deliverables yet.' }));
      else for (const a of state.activeArtifacts) {
        body.appendChild(el('div', { class: 'list-card' }, [
          el('div', { style: 'min-inline-size:0;flex:1' }, [el('div', { class: 'mono', style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap', text: a.name }), el('div', { class: 'dim', style: 'font-size:11px', text: `${a.kind} · ${formatBytes(a.sizeBytes)}` })]),
          (a.kind === 'video' || a.kind === 'image')
            ? el('button', { type: 'button', class: 'btn small', 'data-focus-key': 'preview-source-' + a.relPath, text: 'Preview', onclick: () => { state.selectedMediaRel = a.relPath; state.playFrame = 0; setDrawerTab('preview'); } })
            : el('a', { href: a.url, target: '_blank', rel: 'noreferrer', class: 'mono', style: 'font-size:11px', text: 'Open' })
        ]));
      }
    } else if (state.drawerTab === 'qa') {
      body.appendChild(el('button', {
        type: 'button', class: 'btn btn-primary small', 'data-focus-key': 'qa-run', text: 'Run QA check',
        onclick: e => withBusy(e.currentTarget, async () => { state.activeQa = await api('POST', '/api/qa', { project: proj }); render(); })
      }));
      if (state.activeQa) {
        const defs = state.activeQa.qa?.defects || [];
        body.appendChild(el('span', { class: 'tag ' + (state.activeQa.validation?.valid ? 'ok' : 'err'), text: `${state.activeQa.validation?.valid ? 'IR Valid' : 'IR Invalid'} · ${defs.length} defects` }));
        for (const d of defs) body.appendChild(el('div', { class: 'list-card', style: 'flex-direction:column;align-items:flex-start;gap:4px' }, [el('strong', { style: 'font-size:12px', text: d.code || 'Defect' }), el('span', { class: 'dim', style: 'font-size:12px', text: d.message || '' })]));
      }
    }
    return el('aside', { class: 'drawer', 'aria-label': 'Project inspector' }, [head, body]);
  }

  function renderProjectsResults(openProject) {
    const q = state.projectQuery.trim().toLowerCase();
    const list = (state.overview?.projects || []).filter(p => !q || (p.name || p.id).toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
    if (!list.length) return el('div', { class: 'empty-state', text: state.projectQuery.trim() ? 'No matching projects.' : 'No projects yet. Create one to get started.' });
    if (state.projectLayout === 'grid') {
      return el('div', { class: 'proj-grid' }, list.map(p => {
        const bg = safeHex(p.brandColors?.background, '#141418');
        const fg = safeHex(p.brandColors?.text, '#f4f4f5');
        const acc = safeHex(p.brandColors?.accent || p.brandColors?.primary, '#38bdf8');
        return el('article', { class: 'proj-card' }, [
          el('button', {
            type: 'button', class: 'proj-thumb', 'aria-label': `Open ${p.name || p.id} in preview`, title: `Open ${p.name || p.id}`,
            style: `background:radial-gradient(circle at 50% 40%, ${withAlpha(acc, '22')}, transparent 70%), ${bg};color:${fg}`,
            onclick: () => openProject(p.id)
          }, [
            el('span', { class: 'proj-thumb-pill', text: `${p.width || 1920}×${p.height || 1080}` }),
            el('span', { class: 'proj-thumb-title', text: p.previewTitle || p.name || p.id }),
            el('span', { class: 'proj-thumb-line', style: `background:${acc}` })
          ]),
          el('div', { class: 'proj-card-body' }, [
            el('div', { class: 'proj-card-title', text: p.name || p.id }),
            el('div', { class: 'proj-card-meta' }, [
              el('span', { class: 'mono num', text: `${p.sceneCount} ${p.sceneCount === 1 ? 'scene' : 'scenes'} · ${p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—'}` }),
              p.deliveryStatus === 'accepted' ? el('span', { class: 'tag ok', text: 'accepted' }) : el('span', { class: 'tag', text: 'draft' })
            ])
          ])
        ]);
      }));
    }
    return el('div', { class: 'table-wrap' }, el('table', {}, [
      el('thead', {}, el('tr', {}, ['Project', 'Canvas', 'Scenes', 'Duration', 'Status', ''].map(h => el('th', { text: h })))),
      el('tbody', {}, list.map(p => el('tr', {}, [
        el('td', {}, [el('div', { style: 'font-weight:500', text: p.name || p.id }), el('div', { class: 'mono dim', text: p.id })]),
        el('td', { class: 'mono num', text: `${p.width || 1920}×${p.height || 1080}` }),
        el('td', { class: 'num', text: String(p.sceneCount ?? 0) }),
        el('td', { class: 'mono num', text: p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—' }),
        el('td', {}, el('span', { class: 'tag ' + (p.deliveryStatus === 'accepted' ? 'ok' : ''), text: p.deliveryStatus || 'draft' })),
        el('td', { style: 'text-align:right' }, el('button', { type: 'button', class: 'btn small', text: 'Open', 'aria-label': `Open ${p.name || p.id} in preview`, onclick: () => openProject(p.id) }))
      ])))
    ]));
  }

  function renderProjects() {
    const openProject = id => runAction(async () => {
      if (!(await switchProjectContext(id))) return;
      state.view = 'studio'; state.drawerTab = 'preview'; syncChrome(); render();
    })();
    const resultsHost = el('div', { id: 'proj-results' }, renderProjectsResults(openProject));
    const search = el('input', {
      id: 'proj-search', type: 'search', value: state.projectQuery, placeholder: 'Search projects…',
      class: 'page-search', autocomplete: 'off', 'aria-label': 'Search projects',
      oninput: e => {
        state.projectQuery = e.currentTarget.value;
        // Update only the results list so typing / IME composition keeps the live input node intact.
        resultsHost.replaceChildren(renderProjectsResults(openProject));
      }
    });
    const wrap = el('div', { class: 'page-wrap' }, [
      el('div', { class: 'page-head' }, [
        el('div', {}, [el('h1', { class: 'page-title', text: 'Projects' }), el('p', { class: 'page-sub', text: `${(state.overview?.projects || []).length} local productions` })]),
        el('div', { class: 'toolbar-row' }, [
          search,
          el('button', { type: 'button', class: 'icon-btn', title: 'Grid view', 'aria-label': 'Grid view', 'aria-pressed': String(state.projectLayout === 'grid'), 'data-focus-key': 'proj-grid', onclick: () => { state.projectLayout = 'grid'; render(); } }, svg(I.grid, 14)),
          el('button', { type: 'button', class: 'icon-btn', title: 'List view', 'aria-label': 'List view', 'aria-pressed': String(state.projectLayout === 'table'), 'data-focus-key': 'proj-list', onclick: () => { state.projectLayout = 'table'; render(); } }, svg(I.list, 14)),
          el('button', { type: 'button', class: 'btn btn-primary', onclick: () => openDialog(npDialog) }, [svg(I.plus, 13), 'New project'])
        ])
      ]),
      resultsHost
    ]);
    root.replaceChildren(el('div', { class: 'page-scroll' }, wrap));
  }

  function renderWorkbench() {
    const ed = el('textarea', { class: 'ir-editor', 'aria-label': 'Canonical Video IR JSON', spellcheck: 'false', autocomplete: 'off' });
    ed.value = state.workbenchText || '{\n  "schemaVersion": "1.0.0"\n}';
    ed.addEventListener('input', () => { state.workbenchText = ed.value; state.workbenchDirty = true; });
    const parseIr = () => {
      try { return JSON.parse(ed.value); } catch (e) { toast('IR JSON is not valid: ' + e.message, 'err'); return null; }
    };
    const run = async (ep, lbl) => {
      const proj = parseIr(); if (!proj) return;
      state.workbenchOut = await api('POST', ep, { project: proj });
      toast(`${lbl} done.`, 'ok');
      render();
    };
    const save = async () => {
      if (!state.activeProjectId) { toast('Select a project first.', 'err'); return; }
      const proj = parseIr(); if (!proj) return;
      const payload = { project: proj };
      if (Number.isInteger(state.activeProject?.project?.revision)) payload.expectedRevision = state.activeProject.project.revision;
      try {
        const saved = await api('PUT', '/api/projects/' + encodeURIComponent(state.activeProjectId), payload);
        if (Number.isInteger(saved.revision)) {
          proj.project = proj.project && typeof proj.project === 'object' ? proj.project : {};
          proj.project.revision = saved.revision;
        }
        state.workbenchOut = { saved: true, revision: saved.revision ?? null, validation: saved.validation || null };
        state.activeProject = proj;
        state.workbenchDirty = false;
        state.workbenchText = JSON.stringify(proj, null, 2);
        toast('Saved.', 'ok');
        render();
      } catch (e) {
        if (/revision conflict/i.test(e.message || '')) {
          state.lastError = null;
          state.workbenchDirty = true;
          toast('This project changed elsewhere. Copy your edits, then reload the project before saving.', 'err');
          render();
          return;
        }
        throw e;
      }
    };
    const runBtn = (label, ep, lbl) => el('button', {
      type: 'button', class: 'btn small btn-ghost', 'data-focus-key': 'wb-' + ep, text: label,
      onclick: e => withBusy(e.currentTarget, () => run(ep, lbl))
    });
    const outValid = state.workbenchOut?.valid ?? state.workbenchOut?.validation?.valid;
    const wbMode = state.workbenchMode || 'visual';
    const modeBar = el('div', { class: 'me-wb-tabs' }, [
      el('button', { type: 'button', class: 'btn small', 'aria-pressed': String(wbMode === 'visual'), text: 'Visual Editor', onclick: () => { state.workbenchMode = 'visual'; renderWorkbench(); } }),
      el('button', { type: 'button', class: 'btn small', 'aria-pressed': String(wbMode === 'json'), text: 'IR JSON', onclick: () => { state.workbenchMode = 'json'; renderWorkbench(); } })
    ]);
    if (wbMode === 'visual') {
      const visual = buildVisualEditor({
        project: state.activeProject,
        projectId: state.activeProjectId,
        api,
        toast,
        onProjectSaved: updated => {
          state.activeProject = updated;
          state.workbenchText = JSON.stringify(updated, null, 2);
          state.workbenchDirty = false;
        }
      });
      root.replaceChildren(el('div', { style: 'display:flex;flex-direction:column;height:100%;width:100%;min-height:0;min-width:0;max-width:100%;overflow:hidden;' }, [modeBar, visual]));
      return;
    }
    root.replaceChildren(el('div', { style: 'display:flex;flex-direction:column;height:100%;min-height:0;' }, [modeBar, el('div', { class: 'ir-layout', style: 'flex:1;min-height:0;' }, [
      el('div', { class: 'ir-pane' }, [
        el('div', { class: 'ir-bar' }, [
          el('span', { class: 'mono', text: (state.activeProjectId ? `${state.activeProjectId}/project.json` : 'Unlinked IR') + (state.workbenchDirty ? ' • unsaved' : '') }),
          el('button', { type: 'button', class: 'btn small btn-primary', 'data-focus-key': 'wb-save', text: 'Save', onclick: e => withBusy(e.currentTarget, save) })
        ]),
        ed
      ]),
      el('div', { class: 'ir-pane' }, [
        el('div', { class: 'ir-bar' }, [
          el('div', { class: 'toolbar-row' }, [
            runBtn('Validate', '/api/validate', 'Validation'),
            runBtn('Route', '/api/route', 'Routing'),
            runBtn('QA', '/api/qa', 'QA')
          ]),
          outValid ? el('span', { class: 'tag ok', text: 'Valid' }) : null
        ]),
        el('pre', { class: 'ir-out', text: state.workbenchOut ? JSON.stringify(state.workbenchOut, null, 2) : 'Run Validate, Route, or QA.' })
      ])
    ])]));
  }

  async function copyText(text, label = 'Copied.') {
    try {
      await navigator.clipboard.writeText(String(text || ''));
      toast(label, 'ok');
    } catch {
      toast('Clipboard unavailable — select and copy manually.', 'err');
    }
  }
  function openSettings(tab = null) {
    if (state.view !== 'settings') state.lastNonSettingsView = state.view || 'studio';
    if (tab) state.settingsTab = tab;
    state.view = 'settings';
    stopPlayback();
    if (mobileQuery.matches) state.sidebarOpen = false;
    const loaders = [];
    if (!state.settingsInfo) {
      loaders.push(api('GET', '/api/settings/info').then(info => {
        state.settingsInfo = info; state.settingsInfoError = null;
      }).catch(err => {
        state.settingsInfoError = err?.message || 'Could not load runtime info.';
      }));
    }
    if (!state.mcpServers) {
      loaders.push(api('GET', '/api/mcp/servers').then(r => { state.mcpServers = r.servers || []; }).catch(() => {}));
    }
    if (!state.skillsList) {
      loaders.push(api('GET', '/api/skills').then(r => { state.skillsList = r.skills || []; }).catch(() => {}));
    }
    if (loaders.length) {
      Promise.allSettled(loaders).then(() => {
        if (state.view === 'settings' && ['mcp', 'about'].includes(state.settingsTab)) render();
      });
    }
    syncChrome(); render();
  }
  function closeSettings() {
    if (state.view !== 'settings') return;
    state.view = state.lastNonSettingsView && state.lastNonSettingsView !== 'settings' ? state.lastNonSettingsView : 'studio';
    syncChrome(); render();
  }
  function toggleSettings(tab = null) {
    if (state.view === 'settings' && (!tab || state.settingsTab === tab)) closeSettings();
    else openSettings(tab);
  }
  function setTheme(next) {
    const t = next === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = t;
    document.body.dataset.theme = t;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute('content', t === 'dark' ? '#111110' : '#ffffff');
    try { desktop?.setTitlebarTheme?.(t); } catch {}
    localStorage.setItem(THEME_KEY, t);
  }
  function segControl(options, current, onPick, ariaLabel) {
    return el('div', { class: 'seg-group', role: 'group', 'aria-label': ariaLabel }, options.map(([val, lbl]) =>
      el('button', { type: 'button', class: 'seg-btn', 'aria-pressed': String(current === val), text: lbl, onclick: () => onPick(val) })
    ));
  }

  function renderSettings() {
    const slots = state.providers?.slots || [];
    const navItem = (id, key, children) => el('button', {
      type: 'button', class: 'settings-item', 'data-focus-key': 'settings-tab-' + key,
      'aria-current': String(state.settingsTab === id),
      onclick: () => {
        state.settingsTab = id;
        if (['mcp', 'about'].includes(id) && !state.settingsInfo) openSettings(id);
        else render();
      }
    }, children);
    const nav = el('nav', { class: 'settings-nav', 'aria-label': 'Settings' }, [
      el('div', { class: 'settings-nav-head' }, [
        el('span', { class: 'settings-nav-title', text: 'Settings' }),
        el('button', { type: 'button', class: 'icon-btn', title: 'Close settings (Esc)', 'aria-label': 'Close settings', onclick: closeSettings }, svg(I.x, 14))
      ]),
      el('div', {}, [
        el('div', { class: 'settings-lbl', text: 'Preferences' }),
        navItem('general', 'general', [el('span', { text: 'General' })]),
        navItem('shortcuts', 'shortcuts', [el('span', { text: 'Keyboard Shortcuts' })])
      ]),
      el('div', {}, [
        el('div', { class: 'settings-lbl', text: 'Providers & APIs' }),
        ...slots.map(s => navItem(s.id, s.id, [
          el('span', { text: s.label.replace(' / Stock', '').replace(', Chat & Agent Harness', ' & Chat') }),
          el('span', { class: 'dot ' + ((s.hasApiKey || s.hasAuthToken) ? 'ok' : 'idle'), 'aria-hidden': 'true' })
        ]))
      ]),
      el('div', {}, [
        el('div', { class: 'settings-lbl', text: 'System' }),
        navItem('integrations', 'integrations', [el('span', { text: 'Integrations' })]),
        navItem('craft-software', 'craft-software', [el('span', { text: 'Craft Software' })]),
        navItem('skills-registry', 'skills-registry', [el('span', { text: 'Skills Manager' })]),
        navItem('agent-profiles', 'agent-profiles', [el('span', { text: 'Agent Profiles' })]),
        navItem('models', 'models', [el('span', { text: 'Audio & Music Models' }), el('span', { class: 'dim mono', text: String((state.models?.models || []).length) })]),
        navItem('mcp', 'mcp', [el('span', { text: 'Skills & MCP' }), el('span', { class: 'dim mono', text: String(state.settingsInfo?.counts?.skills ?? '—') })]),
        navItem('engines', 'engines', [el('span', { text: 'Engines & Diagnostics' }), el('span', { class: 'dot ' + (state.doctor?.missing?.length ? '' : 'ok'), 'aria-hidden': 'true' })]),
        navItem('about', 'about', [el('span', { text: 'About & Storage' })])
      ])
    ]);
    const body = el('div', { class: 'settings-body' });
    if (state.settingsTab === 'general') body.appendChild(buildGeneralPane());
    else if (state.settingsTab === 'shortcuts') body.appendChild(buildShortcutsPane());
    else if (state.settingsTab === 'integrations') body.appendChild(buildIntegrationsPane({ api, toast, getActiveProjectId: () => state.activeProjectId }));
    else if (state.settingsTab === 'craft-software') body.appendChild(buildCraftSettingsPane({ api, toast }));
    else if (state.settingsTab === 'skills-registry') body.appendChild(buildSkillsRegistryPane({
      api, toast, confirmAction, getActiveProjectId: () => state.activeProjectId,
      onSkillsChanged: list => {
        state.skillsList = list;
        if (state.settingsInfo?.counts) state.settingsInfo.counts.skills = list.length;
      }
    }));
    else if (state.settingsTab === 'agent-profiles') body.appendChild(buildAgentProfilesPane({ api, toast }));
    else if (state.settingsTab === 'models') body.appendChild(buildModelsPane());
    else if (state.settingsTab === 'mcp') body.appendChild(buildMcpPane());
    else if (state.settingsTab === 'engines') body.appendChild(buildEnginesPane());
    else if (state.settingsTab === 'about') body.appendChild(buildAboutPane());
    else { const slot = slots.find(s => s.id === state.settingsTab) || slots[0]; if (slot) body.appendChild(buildSlotPane(slot)); }
    root.replaceChildren(el('div', { class: 'settings-layout' }, [nav, body]));
  }

  function buildGeneralPane() {
    const curTheme = document.body.dataset.theme === 'light' ? 'light' : 'dark';
    const setPref = (key, val) => { state.prefs[key] = val; savePrefs(); render(); };
    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: 'General' }), el('p', { text: 'Appearance, agent defaults, preview behavior, and layout.' })])
      ]),
      el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: 'Appearance' }),
        el('div', { class: 'settings-row' }, [
          el('div', { class: 'settings-row-info' }, [el('span', { class: 'settings-row-label', text: 'Theme' }), el('span', { class: 'settings-row-desc', text: 'Switch between calibrated Dark and Light palettes.' })]),
          segControl([['dark', 'Dark'], ['light', 'Light']], curTheme, v => { setTheme(v); render(); }, 'Theme')
        ])
      ]),
      el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: 'Agent Harness Defaults' }),
        el('div', { class: 'settings-row' }, [
          el('div', { class: 'settings-row-info' }, [el('span', { class: 'settings-row-label', text: 'New thread mode' }), el('span', { class: 'settings-row-desc', text: 'Plan is read-only; Build allows approved edits and renders.' })]),
          segControl([['build', 'Build'], ['plan', 'Plan']], state.prefs.defaultMode, v => setPref('defaultMode', v), 'Default thread mode')
        ]),
        el('div', { class: 'settings-row' }, [
          el('div', { class: 'settings-row-info' }, [el('span', { class: 'settings-row-label', text: 'Default approvals' }), el('span', { class: 'settings-row-desc', text: 'Paid APIs and Craft mutations always ask for digest-bound approval.' })]),
          segControl([['ask', 'Ask before edits'], ['allow-workspace', 'Auto workspace']], state.prefs.defaultPerm, v => setPref('defaultPerm', v), 'Default approval policy')
        ]),
        el('div', { class: 'settings-row' }, [
          el('div', { class: 'settings-row-info' }, [el('span', { class: 'settings-row-label', text: 'Streaming reveal pace' }), el('span', { class: 'settings-row-desc', text: 'Controls how buffered SSE bursts reveal in the chat thread.' })]),
          segControl([['smooth', 'Smooth'], ['fast', 'Fast'], ['instant', 'Instant']], state.prefs.streamPace, v => setPref('streamPace', v), 'Streaming reveal pace')
        ])
      ]),
      el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: 'Preview & Projects' }),
        el('div', { class: 'settings-row' }, [
          el('div', { class: 'settings-row-info' }, [el('label', { for: 'pref-safe-guides', class: 'settings-row-label', text: 'Safe-area guides default' }), el('span', { class: 'settings-row-desc', text: 'Show title/action safe margins on the Preview canvas.' })]),
          el('input', { id: 'pref-safe-guides', type: 'checkbox', checked: Boolean(state.prefs.safeGuidesDefault), onchange: e => { state.prefs.safeGuidesDefault = e.currentTarget.checked; state.safeGuides = e.currentTarget.checked; savePrefs(); } })
        ]),
        el('div', { class: 'settings-row' }, [
          el('div', { class: 'settings-row-info' }, [el('span', { class: 'settings-row-label', text: 'Projects view layout' }), el('span', { class: 'settings-row-desc', text: 'Default layout when browsing local productions.' })]),
          segControl([['grid', 'Grid'], ['table', 'List']], state.prefs.defaultProjectLayout, v => { state.prefs.defaultProjectLayout = v; state.projectLayout = v; savePrefs(); render(); }, 'Default projects layout')
        ])
      ]),
      el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: 'Layout & Reset' }),
        el('div', { class: 'settings-row' }, [
          el('div', { class: 'settings-row-info' }, [el('span', { class: 'settings-row-label', text: 'Panel widths' }), el('span', { class: 'settings-row-desc', text: `Sidebar ${Math.round(state.sidebarW)}px · Inspector ${Math.round(state.drawerW)}px` })]),
          el('div', { class: 'toolbar-row' }, [
            el('button', { type: 'button', class: 'btn small', text: 'Reset layout', onclick: () => {
              state.sidebarW = 256; state.drawerW = 450;
              persistWidth(SIDEBAR_W_KEY, 256); persistWidth(DRAWER_W_KEY, 450);
              applyLayoutVars(); render(); toast('Layout widths reset.', 'ok');
            } }),
            el('button', { type: 'button', class: 'btn small btn-danger', text: 'Reset preferences', onclick: runAction(async () => {
              const ok = await confirmAction({ title: 'Reset local preferences?', message: 'Resets theme, agent defaults, streaming pace, safe guides, and layout widths. Providers, secrets, and projects are kept.', confirmLabel: 'Reset' });
              if (!ok) return;
              state.prefs = { ...DEFAULT_PREFS }; savePrefs();
              state.safeGuides = false; state.projectLayout = 'grid';
              state.sidebarW = 256; state.drawerW = 450;
              persistWidth(SIDEBAR_W_KEY, 256); persistWidth(DRAWER_W_KEY, 450);
              setTheme('dark'); applyLayoutVars(); render(); toast('Preferences reset.', 'ok');
            }) })
          ])
        ])
      ])
    ]);
  }

  function buildShortcutsPane() {
    const rows = [
      ['Command palette', 'Ctrl+K / Cmd+K'],
      ['Open or close Settings', 'Ctrl+, / Cmd+,'],
      ['Close Settings or dialog', 'Esc'],
      ['New thread', 'Ctrl+N / Cmd+N'],
      ['Toggle sidebar', 'Ctrl+B / Cmd+B'],
      ['Toggle Preview drawer', 'Ctrl+P / Cmd+P'],
      ['Play / pause Preview', 'Space'],
      ['Send message', 'Enter'],
      ['New line in composer', 'Shift+Enter'],
      ['Resize focused separator', 'Arrow keys (Shift for 48px), Home, End']
    ];
    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: 'Keyboard Shortcuts' }), el('p', { text: 'Core navigation, chat, and preview controls.' })])
      ]),
      el('div', { class: 'table-wrap' }, el('table', {}, [
        el('thead', {}, el('tr', {}, [el('th', { text: 'Action' }), el('th', { text: 'Shortcut' })])),
        el('tbody', {}, rows.map(([label, keys]) => el('tr', {}, [el('td', { text: label }), el('td', { class: 'mono dim', text: keys })])))
      ]))
    ]);
  }

  function buildMcpPane() {
    const info = state.settingsInfo;
    const servers = state.mcpServers || [];
    const skills = state.skillsList || [];
    const endpoint = info?.mcpEndpoint || (info ? `http://${info.host}:${info.port}/mcp` : `${location.origin}/mcp`);
    const clients = info?.mcpClients || {};
    const clientLabels = [['claude', 'Claude'], ['cursor', 'Cursor'], ['codex', 'Codex (TOML)'], ['opencode', 'OpenCode'], ['generic', 'JSON']];
    const activeClient = clients[state.mcpClientTab] || clients.generic || '';

    // Add / Edit MCP server form
    const editTarget = state.mcpEditingId ? servers.find(s => s.id === state.mcpEditingId) : null;
    const mId = el('input', { id: 'mcp-id', type: 'text', class: 'mono', placeholder: 'blender-mcp', value: editTarget?.id || '', disabled: Boolean(editTarget) });
    const mName = el('input', { id: 'mcp-name', type: 'text', placeholder: 'Display name', value: editTarget?.name || '' });
    const mTrans = el('select', { id: 'mcp-transport' }, [['stdio', 'stdio (local command)'], ['http', 'http (Streamable HTTP)']].map(([v, l]) => el('option', { value: v, text: l, selected: (editTarget?.transport || 'stdio') === v })));
    const mCmd = el('input', { id: 'mcp-cmd', type: 'text', class: 'mono', placeholder: 'node (or executable path)', value: editTarget?.command || '' });
    const mArgs = el('textarea', { id: 'mcp-args', rows: 2, class: 'mono', placeholder: 'One argument per line' });
    mArgs.value = Array.isArray(editTarget?.args) ? editTarget.args.join('\n') : '';
    const mUrl = el('input', { id: 'mcp-url', type: 'url', class: 'mono', placeholder: 'https://mcp.example.com/mcp', value: editTarget?.url || '' });
    const mTok = el('input', { id: 'mcp-token', type: 'password', autocomplete: 'off', placeholder: editTarget?.hasAuthToken ? 'Stored — enter to replace' : 'Bearer token (optional, http only)' });
    const mStdioWrap = el('div', { class: 'form-grid full', hidden: (editTarget?.transport || 'stdio') !== 'stdio' }, [
      el('div', { class: 'field full' }, [el('label', { for: 'mcp-cmd', text: 'Command (fixed executable, shell: false)' }), mCmd]),
      el('div', { class: 'field full' }, [el('label', { for: 'mcp-args', text: 'Arguments (one per line)' }), mArgs])
    ]);
    const mHttpWrap = el('div', { class: 'form-grid full', hidden: (editTarget?.transport || 'stdio') !== 'http' }, [
      el('div', { class: 'field full' }, [el('label', { for: 'mcp-url', text: 'HTTPS / loopback URL' }), mUrl]),
      el('div', { class: 'field full' }, [el('label', { for: 'mcp-token', text: 'Bearer token (stored in encrypted vault)' }), mTok])
    ]);
    mTrans.addEventListener('change', () => {
      const isHttp = mTrans.value === 'http';
      mStdioWrap.hidden = isHttp;
      mHttpWrap.hidden = !isHttp;
    });

    // Skills editor state
    const draft = state.skillDraft || { isNew: true, id: '', name: '', description: '', body: '' };
    const filteredSkills = skills.filter(sk => {
      const q = state.skillSearch.trim().toLowerCase();
      return !q || sk.id.toLowerCase().includes(q) || (sk.name || '').toLowerCase().includes(q) || (sk.description || '').toLowerCase().includes(q);
    });
    const skId = el('input', { id: 'skill-id', type: 'text', class: 'mono', placeholder: 'my-custom-skill', value: draft.id || '', disabled: !draft.isNew });
    const skName = el('input', { id: 'skill-name', type: 'text', placeholder: 'Skill title', value: draft.name || '' });
    const skDesc = el('input', { id: 'skill-desc', type: 'text', placeholder: 'When agents should use this skill', value: draft.description || '' });
    const skBody = el('textarea', { id: 'skill-body', class: 'skill-textarea', placeholder: '# Instructions\n\nWrite clear step-by-step guidance for agents...' });
    skBody.value = draft.body || '';

    const loadSkillIntoEditor = id => runAction(async () => {
      const res = await api('GET', '/api/skills/' + encodeURIComponent(id));
      state.selectedSkillId = id;
      state.skillDraft = { isNew: false, id: res.skill.id, name: res.skill.name, description: res.skill.description, body: res.skill.body };
      render();
    })();

    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: 'Skills & MCP' }), el('p', { text: 'Connect external agents to Motion Studio, bridge EffectCraft/FilmCraft/external software, and manage SKILL.md workflows.' })])
      ]),

      el('div', { class: 'settings-section' }, [
        el('div', { class: 'settings-row' }, [
          el('h2', { class: 'settings-section-title', text: '1. Connect External Agents to Motion Studio' }),
          el('button', { type: 'button', class: 'btn btn-primary small', text: 'Copy config', disabled: !activeClient, onclick: () => copyText(activeClient, `${state.mcpClientTab} MCP config copied.`) })
        ]),
        el('p', { class: 'settings-row-desc', text: 'Connect over Streamable HTTP using this local URL — no file paths required. Exposes all 56 Motion Studio tools (including EffectCraft & FilmCraft bridge). Set MOTION_STUDIO_MCP_TOKEN in your client environment; raw tokens are never embedded in configs.' }),
        el('div', { class: 'endpoint-bar' }, [
          el('span', { class: 'tag ok mono', text: 'HTTP MCP' }),
          el('code', { class: 'endpoint-url mono', text: endpoint }),
          el('button', { type: 'button', class: 'btn small', text: 'Copy URL', onclick: () => copyText(endpoint, 'MCP URL copied.') })
        ]),
        el('div', { class: 'endpoint-bar' }, [
          el('span', { class: 'tag mono', text: 'Global Token' }),
          el('code', { class: 'endpoint-url mono dim', text: info?.mcpTokenPersisted ? `Legacy global token in ${info.secretBackend || 'vault'} (reveal/echo disabled; use Scoped Tokens below)` : 'Session-only legacy token (reveal/echo disabled; use Scoped Tokens below)' }),
          el('button', { type: 'button', class: 'btn small btn-danger', text: 'Rotate', onclick: e => withBusy(e.currentTarget, async () => {
            const ok = await confirmAction({
              title: 'Rotate legacy global MCP token?',
              message: 'Immediately invalidates the previous global MOTION_STUDIO_MCP_TOKEN. For security, the legacy global token is never echoed — generate or rotate scoped mst_* tokens below instead.',
              confirmLabel: 'Rotate legacy token'
            });
            if (!ok) return;
            const res = await api('POST', '/api/mcp/token/rotate', {});
            if (state.settingsInfo) state.settingsInfo.mcpTokenPersisted = Boolean(res.persisted);
            render();
            toast('Legacy global MCP token rotated (never echoed). Use Scoped Tokens below for copyable mst_* tokens.', 'ok');
          }) })
        ]),
        el('div', { class: 'dim', style: 'font-size:11.5px', text: 'Desktop defaults to http://127.0.0.1:47831/mcp (falling back to an ephemeral port only if busy). Use scoped mst_* tokens below for external agents.' }),
        segControl(clientLabels, state.mcpClientTab, v => { state.mcpClientTab = v; render(); }, 'External agent client format'),
        activeClient ? el('pre', { class: 'code-pre', text: activeClient }) : el('div', { class: 'empty-state', text: state.settingsInfoError || 'Loading MCP client configs…' })
      ]),

      buildMcpTokensAndExposureSection({ api, toast, confirmAction, copyText, getActiveProjectId: () => state.activeProjectId }),

      el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: `2. Connected Software & Engines (${servers.length})` }),
        el('div', { class: 'model-list' }, servers.map(srv => {
          const probe = state.mcpProbeResults[srv.id];
          return el('div', { class: 'model-row' }, [
            el('div', { class: 'model-top' }, [
              el('div', {}, [
                el('div', { style: 'display:flex;align-items:center;gap:8px;font-weight:600' }, [
                  el('span', { class: 'dot ' + (srv.enabled ? 'ok' : 'idle'), 'aria-hidden': 'true' }),
                  el('span', { text: srv.name })
                ]),
                el('div', { class: 'muted', style: 'font-size:12px', text: srv.description || (srv.transport === 'http' ? srv.url : `${srv.command} ${(srv.args || []).join(' ')}`) })
              ]),
              el('div', { class: 'toolbar-row' }, [
                el('span', { class: 'tag mono', text: srv.transport }),
                srv.builtin ? el('span', { class: 'tag', text: 'built-in' }) : null,
                probe ? el('span', { class: 'tag ' + (probe.ok ? 'ok' : 'err'), text: probe.ok ? `${probe.toolCount} tools` : 'error' }) : null
              ])
            ]),
            el('div', { class: 'model-ops' }, [
              el('button', { type: 'button', class: 'btn small', text: 'Test & List Tools', onclick: e => withBusy(e.currentTarget, async () => {
                try {
                  const res = await api('POST', '/api/mcp/servers/' + encodeURIComponent(srv.id) + '/test', {});
                  state.mcpProbeResults[srv.id] = res;
                  toast(`${srv.name}: ${res.toolCount} live tools.`, 'ok');
                } catch (err) {
                  state.mcpProbeResults[srv.id] = { ok: false, error: err.message };
                  toast(err.message, 'err');
                }
                render();
              }) }),
              el('button', { type: 'button', class: 'btn small', text: srv.enabled ? 'Disable' : 'Enable', onclick: e => withBusy(e.currentTarget, async () => {
                const res = await api('PUT', '/api/mcp/servers/' + encodeURIComponent(srv.id), { enabled: !srv.enabled });
                state.mcpServers = res.servers || [];
                render();
              }) }),
              el('button', { type: 'button', class: 'btn small', text: 'Edit', onclick: () => { state.mcpEditingId = srv.id; render(); } }),
              el('button', { type: 'button', class: 'btn small btn-danger', text: 'Delete', onclick: e => withBusy(e.currentTarget, async () => {
                const ok = await confirmAction({ title: `Remove MCP server “${srv.name}”?`, message: srv.builtin ? 'Hides this built-in server entry and disables connections to it.' : 'Deletes this MCP server definition and any stored bearer token.', confirmLabel: 'Remove' });
                if (!ok) return;
                const res = await api('DELETE', '/api/mcp/servers/' + encodeURIComponent(srv.id));
                state.mcpServers = res.servers || [];
                if (state.mcpEditingId === srv.id) state.mcpEditingId = null;
                render();
                toast('MCP server removed.', 'ok');
              }) })
            ]),
            probe?.ok && probe.tools?.length ? el('details', { class: 'trace-row' }, [
              el('summary', { text: `View ${probe.tools.length} discovered tools` }),
              el('div', { class: 'trace-body chip-wrap' }, probe.tools.map(t => el('span', { class: 'tag mono', title: t.description || '', text: t.name })))
            ]) : (probe?.error ? el('div', { class: 'msg-note', style: 'color:var(--err)', text: probe.error }) : null)
          ]);
        })),
        el('details', { class: 'trace-row', open: Boolean(editTarget) }, [
          el('summary', { style: 'color:var(--text-2);font-weight:500', text: editTarget ? `Editing MCP server: ${editTarget.id}` : '+ Add external MCP server (Blender, Figma, Playwright, custom)' }),
          el('div', { class: 'trace-body', style: 'font-family:var(--font-ui);white-space:normal' }, [
            el('div', { class: 'form-grid' }, [
              el('div', { class: 'field' }, [el('label', { for: 'mcp-id', text: 'Server ID' }), mId]),
              el('div', { class: 'field' }, [el('label', { for: 'mcp-name', text: 'Display name' }), mName]),
              el('div', { class: 'field full' }, [el('label', { for: 'mcp-transport', text: 'Transport' }), mTrans]),
              mStdioWrap, mHttpWrap
            ]),
            el('div', { class: 'toolbar-row', style: 'justify-content:flex-end;margin-top:12px' }, [
              editTarget ? el('button', { type: 'button', class: 'btn small', text: 'Cancel edit', onclick: () => { state.mcpEditingId = null; render(); } }) : null,
              el('button', { type: 'button', class: 'btn btn-primary small', text: editTarget ? 'Save server' : 'Add server', onclick: e => withBusy(e.currentTarget, async () => {
                const payload = { id: mId.value.trim(), name: mName.value.trim(), transport: mTrans.value, enabled: true };
                if (mTrans.value === 'stdio') { payload.command = mCmd.value.trim(); payload.args = mArgs.value; }
                else { payload.url = mUrl.value.trim(); if (mTok.value.trim()) payload.authToken = mTok.value.trim(); }
                const res = await api(editTarget ? 'PUT' : 'POST', editTarget ? '/api/mcp/servers/' + encodeURIComponent(editTarget.id) : '/api/mcp/servers', payload);
                state.mcpServers = res.servers || [];
                state.mcpEditingId = null;
                render();
                toast(editTarget ? 'MCP server updated.' : 'MCP server added.', 'ok');
              }) })
            ])
          ])
        ])
      ]),

      el('div', { class: 'settings-section' }, [
        el('div', { class: 'settings-row' }, [
          el('h2', { class: 'settings-section-title', text: `3. Skills Manager (${skills.length})` }),
          el('button', { type: 'button', class: 'btn small btn-primary', text: '+ New skill', onclick: () => {
            state.selectedSkillId = null;
            state.skillDraft = { isNew: true, id: '', name: '', description: '', body: '# Workflow\n\nDescribe when and how to run this skill.\n' };
            render();
            requestAnimationFrame(() => document.getElementById('skill-id')?.focus());
          } })
        ]),
        el('input', { id: 'skill-search', type: 'search', placeholder: 'Filter skills…', value: state.skillSearch, 'aria-label': 'Filter skills', oninput: e => { state.skillSearch = e.currentTarget.value; render(); } }),
        el('div', { class: 'skill-editor-grid' }, [
          el('div', { class: 'skill-list', role: 'list', 'aria-label': 'Installed skills' }, filteredSkills.length ? filteredSkills.map(sk =>
            el('button', {
              type: 'button', class: 'skill-item', 'aria-current': String(state.selectedSkillId === sk.id),
              onclick: () => loadSkillIntoEditor(sk.id)
            }, [
              el('span', { class: 'skill-item-name', text: sk.name || sk.id }),
              el('span', { class: 'skill-item-id', text: sk.id })
            ])
          ) : el('div', { class: 'empty-state', style: 'border:0;padding:16px', text: 'No matching skills.' })),
          el('div', { class: 'form-grid', style: 'grid-template-columns:minmax(0,1fr)' }, [
            el('div', { class: 'field' }, [el('label', { for: 'skill-id', text: 'Skill ID (folder name under skills/)' }), skId]),
            el('div', { class: 'field' }, [el('label', { for: 'skill-name', text: 'Name' }), skName]),
            el('div', { class: 'field' }, [el('label', { for: 'skill-desc', text: 'Description' }), skDesc]),
            el('div', { class: 'field' }, [el('label', { for: 'skill-body', text: 'SKILL.md body' }), skBody]),
            el('div', { class: 'toolbar-row', style: 'justify-content:flex-end' }, [
              !draft.isNew ? el('button', { type: 'button', class: 'btn small btn-danger', text: 'Delete skill', onclick: e => withBusy(e.currentTarget, async () => {
                const ok = await confirmAction({ title: `Delete skill “${draft.id}”?`, message: `Permanently removes skills/${draft.id}/SKILL.md.`, confirmLabel: 'Delete skill' });
                if (!ok) return;
                const res = await api('DELETE', '/api/skills/' + encodeURIComponent(draft.id));
                state.skillsList = res.skills || [];
                state.selectedSkillId = null; state.skillDraft = null;
                if (state.settingsInfo?.counts) state.settingsInfo.counts.skills = state.skillsList.length;
                render();
                toast('Skill deleted.', 'ok');
              }) }) : null,
              el('button', { type: 'button', class: 'btn small btn-primary', text: draft.isNew ? 'Create skill' : 'Save skill', onclick: e => withBusy(e.currentTarget, async () => {
                const id = skId.value.trim().toLowerCase();
                if (!id) throw new Error('Skill ID is required.');
                const payload = { id, name: skName.value.trim() || id, description: skDesc.value.trim(), body: skBody.value };
                const res = await api(draft.isNew ? 'POST' : 'PUT', draft.isNew ? '/api/skills' : '/api/skills/' + encodeURIComponent(draft.id), payload);
                state.skillsList = res.skills || [];
                state.selectedSkillId = res.skill.id;
                state.skillDraft = { isNew: false, id: res.skill.id, name: res.skill.name, description: res.skill.description, body: res.skill.body };
                if (state.settingsInfo?.counts) state.settingsInfo.counts.skills = state.skillsList.length;
                render();
                toast(draft.isNew ? 'Skill created.' : 'Skill saved.', 'ok');
              }) })
            ])
          ])
        ])
      ]),

      info?.slashCommands?.length ? el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: `Slash Commands (${info.slashCommands.length})` }),
        el('div', { class: 'table-wrap' }, el('table', {}, [
          el('thead', {}, el('tr', {}, [el('th', { text: 'Command' }), el('th', { text: 'Description' })])),
          el('tbody', {}, info.slashCommands.map(c => el('tr', {}, [el('td', { class: 'mono', text: '/' + c.name }), el('td', { class: 'dim', text: c.description })])))
        ]))
      ]) : null
    ]);
  }

  function buildAboutPane() {
    const info = state.settingsInfo;
    const pol = info?.policies || {};
    const pathRow = (lbl, val) => el('div', { class: 'kv-row' }, [
      el('span', { class: 'kv-key', text: lbl }),
      el('span', { class: 'kv-val', text: val || '—' }),
      val ? el('button', { type: 'button', class: 'btn small btn-ghost', text: 'Copy', onclick: () => copyText(val, `${lbl} copied.`) }) : null
    ]);
    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: 'About & Storage' }), el('p', { text: 'Runtime identity, local paths, and safety invariants.' })]),
        !desktop ? el('button', { type: 'button', class: 'btn small btn-danger', text: 'Disconnect token', onclick: runAction(async () => {
          const ok = await confirmAction({ title: 'Disconnect browser session?', message: 'Clears the runtime token stored in this browser (session and remembered). Re-enter it to reconnect.', confirmLabel: 'Disconnect' });
          if (!ok) return;
          clearStoredBrowserToken(); state.token = ''; authStatusBtn.hidden = false; syncChrome(); render(); openDialog(unlockDialog);
        }) }) : null
      ]),
      el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: 'Runtime' }),
        el('div', { class: 'kv-list' }, [
          pathRow('Version', info?.version || state.overview?.version || '—'),
          pathRow('Node.js / Platform', info ? `${info.nodeVersion} · ${info.platform} (${info.arch})` : '—'),
          pathRow('Loopback endpoint', info ? `http://${info.host}:${info.port}` : location.origin),
          pathRow('Secret vault backend', info?.secretBackend || state.providers?.secretBackend || 'local'),
          pathRow('Projects / Threads', info ? `${info.counts.projects} projects · ${info.counts.sessions} threads` : '—')
        ])
      ]),
      el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: 'Local Directories' }),
        el('div', { class: 'kv-list' }, [
          pathRow('Projects root', info?.paths?.projectsRoot),
          pathRow('Secrets vault', info?.paths?.configDir),
          pathRow('Downloaded models', info?.paths?.modelsDir),
          pathRow('Chat sessions', info?.paths?.sessionsDir)
        ])
      ]),
      el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: 'Safety Policies' }),
        el('div', { class: 'kv-list' }, [
          pathRow('Specialist stack', pol.craftOnlyStack === false ? 'Mixed' : 'Craft-only (EffectCraft + FilmCraft)'),
          pathRow('Process execution', pol.fixedArgvZeroShell === false ? 'Unverified' : 'Fixed argv, shell: false'),
          pathRow('Craft mutations', pol.craftMutationsRequireApproval === false ? 'Unrestricted' : 'Digest-bound approval required'),
          pathRow('Local concurrency', `${pol.maxRenderWorkersDefault ?? 1} render · Blender --threads ${pol.blenderThreads ?? 2}`),
          pathRow('Approval key (Ed25519)', state.approvalPublicKey ? state.approvalPublicKey.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s+/g, '').slice(0, 32) + '…' : 'Loading…')
        ]),
        !state.approvalPublicKey ? (() => {
          api('GET', '/api/approvals/public-key').then(r => {
            state.approvalPublicKey = r.publicKeyPem || null;
            if (state.view === 'settings' && state.settingsTab === 'about') render();
          }).catch(() => {});
          return null;
        })() : el('div', { class: 'row-actions' }, [
          el('button', { type: 'button', class: 'btn small', text: 'Copy Ed25519 public key PEM', onclick: () => copyText(state.approvalPublicKey, 'Ed25519 public key copied.') })
        ])
      ])
    ]);
  }

  function buildSlotPane(slot) {
    const entries = Array.isArray(slot.entries) && slot.entries.length ? slot.entries : [{
      id: slot.activeEntryId || 'default',
      label: slot.activeLabel || 'Default',
      provider: slot.provider,
      baseUrl: slot.baseUrl,
      model: slot.model,
      authMode: slot.authMode,
      enabled: slot.enabled,
      transport: slot.transport,
      mcpUrl: slot.mcpUrl,
      mcpTool: slot.mcpTool,
      voiceId: slot.voiceId,
      apiKeySecretName: slot.apiKeySecretName,
      authTokenSecretName: slot.authTokenSecretName,
      hasApiKey: slot.hasApiKey,
      apiKeySource: slot.apiKeySource,
      hasAuthToken: slot.hasAuthToken,
      authTokenSource: slot.authTokenSource,
      isActive: true,
      persisted: false
    }];
    const editChoice = state.providerEditing[slot.id] || slot.activeEntryId || entries[0].id;
    const isNew = editChoice === '__new__';
    const current = isNew
      ? {
        id: '', label: '', provider: slot.defaultProvider || slot.providers[0],
        baseUrl: '', model: '', authMode: 'auto', enabled: !slot.supportsOptIn,
        transport: slot.defaultTransport || 'api',
        mcpUrl: slot.defaultMcpUrl || '',
        mcpTool: slot.defaultMcpTool || 'text_to_speech',
        voiceId: '',
        apiKeySecretName: '(auto-isolated per profile)', authTokenSecretName: '(auto-isolated per profile)',
        hasApiKey: false, apiKeySource: null, hasAuthToken: false, authTokenSource: null, isActive: false, persisted: false
      }
      : (entries.find(e => e.id === editChoice) || entries.find(e => e.isActive) || entries[0]);
    const idp = 'slot-' + slot.id + '-' + (isNew ? 'new' : current.id);
    const cacheKey = slot.id + ':' + (isNew ? '__new__' : current.id);
    const cachedFetch = state.fetchedModels[cacheKey] || null;
    const labelIn = el('input', { id: idp + '-label', type: 'text', placeholder: 'e.g. Primary, Local Ollama, Backup', value: current.label || '' });
    const idIn = isNew ? el('input', { id: idp + '-id', type: 'text', class: 'mono', placeholder: 'Optional slug (auto-generated)' }) : null;
    const pSel = el('select', { id: idp + '-provider' }, slot.providers.map(p => el('option', { value: p, text: p, selected: p === current.provider })));
    const aSel = el('select', { id: idp + '-auth' }, ['auto', 'api-key', 'bearer', 'none'].map(m => el('option', { value: m, text: m, selected: m === current.authMode })));
    const base = el('input', { id: idp + '-base', type: 'url', class: 'mono', value: current.baseUrl || '', placeholder: slot.defaultBaseUrl || 'https://...' });
    const dlModels = cachedFetch?.models?.length ? cachedFetch.models : (slot.id === 'llm' && current.isActive ? state.llmModels : []);
    const modListId = idp + '-model-datalist';
    const mod = el('input', { id: idp + '-model', type: 'text', class: 'mono', value: current.model || '', placeholder: 'Model ID', list: modListId });
    const modDatalist = el('datalist', { id: modListId }, dlModels.map(m => el('option', { value: m.id, text: m.label || m.id })));
    const key = el('input', { id: idp + '-key', type: 'password', autocomplete: 'off', placeholder: current.hasApiKey ? 'Stored — enter to replace' : 'API key' });
    const tok = el('input', { id: idp + '-token', type: 'password', autocomplete: 'off', placeholder: current.hasAuthToken ? 'Stored — enter to replace' : 'Bearer token' });
    const activateChk = isNew ? el('input', { id: idp + '-activate', type: 'checkbox', checked: true }) : null;

    const refreshLlmIfNeeded = () => {
      if (slot.id === 'llm') api('GET', '/api/chat/models').then(r => { state.llmModels = r.models || []; cacheModelLimits(r.entryId || 'default', state.llmModels); syncModelDropdown(); }).catch(() => {});
    };
    const modelPickerSlot = el('div', { style: 'display:flex;flex-direction:column;gap:5px' });
    const renderModelPicker = fetchInfo => {
      const list = fetchInfo?.models?.length ? fetchInfo.models : (slot.id === 'llm' && current.isActive ? state.llmModels : []);
      modDatalist.replaceChildren(...list.map(m => el('option', { value: m.id, text: m.label || m.id })));
      const kids = [];
      const activePickMeta = list.find(m => m.id === (mod.value || current.model))
        || state.modelContextWindows[ctxCacheKey(current.id || 'default', mod.value || current.model)]
        || null;
      const ctxMetaLine = el('div', { class: 'dim mono', style: 'font-size:11px' });
      const paintCtxLine = meta => {
        if (meta?.contextWindow > 0) {
          const outPart = meta.maxOutputTokens > 0 ? ` · max output ${Number(meta.maxOutputTokens).toLocaleString()}` : '';
          ctxMetaLine.textContent = `Context window: ${Number(meta.contextWindow).toLocaleString()} tokens${outPart}`;
          ctxMetaLine.hidden = false;
        } else {
          ctxMetaLine.textContent = '';
          ctxMetaLine.hidden = true;
        }
      };
      paintCtxLine(activePickMeta);
      if (list.length) {
        kids.push(el('select', {
          id: idp + '-model-picker',
          class: 'mono',
          'aria-label': 'Choose a fetched model',
          onchange: e => {
            if (!e.currentTarget.value) return;
            mod.value = e.currentTarget.value;
            const picked = list.find(m => m.id === mod.value);
            paintCtxLine(picked);
            if (slot.id === 'llm' && !picked?.contextWindow) {
              api('GET', '/api/chat/models/context?' + new URLSearchParams({ model: mod.value, ...(current.persisted ? { entryId: current.id } : {}) }).toString())
                .then(info => {
                  if (info?.contextWindow > 0) {
                    state.modelContextWindows[ctxCacheKey(current.id || 'default', mod.value)] = info;
                    paintCtxLine(info);
                    updateComposerContextMeter();
                  }
                }).catch(() => {});
            }
          }
        }, [
          el('option', { value: '', text: `Pick from ${list.length} fetched model${list.length === 1 ? '' : 's'}…` }),
          ...list.map(m => el('option', {
            value: m.id,
            text: `${m.label && m.label !== m.id ? `${m.id} — ${m.label}` : m.id}${m.contextWindow ? ` · ${formatContextTokens(m.contextWindow)} ctx` : ''}`,
            selected: m.id === (mod.value || current.model)
          }))
        ]));
      }
      kids.push(ctxMetaLine);
      if (fetchInfo?.warning) {
        kids.push(el('div', { class: 'dim', style: 'font-size:11.5px', text: fetchInfo.warning }));
      } else if (fetchInfo?.models?.length) {
        const srcLabel = fetchInfo.endpoint === 'builtin:fish-audio-catalog'
          ? 'official Fish Audio model catalog'
          : (fetchInfo.endpoint === 'local:model-catalog' ? 'local Audio & Voice Model catalog' : (fetchInfo.endpoint || 'provider endpoint'));
        kids.push(el('div', { class: 'dim', style: 'font-size:11px', text: `Loaded from ${srcLabel}` }));
      }
      modelPickerSlot.replaceChildren(...kids);
    };
    renderModelPicker(cachedFetch);
    const canFetchModels = () => slot.id === 'audio' ? true : !['local', 'local-gradient', 'pexels', 'unsplash'].includes(pSel.value);
    const fetchBtn = el('button', {
      type: 'button', class: 'btn-ghost', style: 'font-size:11px;padding:1px 6px;border-radius:4px', text: 'Fetch models',
      onclick: e => withBusy(e.currentTarget, async () => {
        if (!canFetchModels()) { toast(`"${pSel.value}" does not expose a live model list.`, ''); return; }
        const body = {
          provider: pSel.value,
          baseUrl: base.value.trim(),
          authMode: aSel.value
        };
        if (!isNew && current.persisted) body.entryId = current.id;
        if (key.value.trim()) body.apiKey = key.value.trim();
        if (tok.value.trim()) body.authToken = tok.value.trim();
        const r = await api('POST', '/api/providers/' + encodeURIComponent(slot.id) + '/models', body);
        const info = {
          models: r.models || [],
          endpoint: r.endpoint || null,
          warning: r.warning || null,
          fetchedAt: Date.now()
        };
        state.fetchedModels[cacheKey] = info;
        if (slot.id === 'llm') {
          cacheModelLimits(current.id || 'default', info.models);
          if (current.isActive && r.models?.length) {
            state.llmModels = r.models;
            syncModelDropdown();
          }
          updateComposerContextMeter();
        }
        renderModelPicker(info);
        toast(r.models?.length ? `Fetched ${r.models.length} model${r.models.length === 1 ? '' : 's'}.` : (r.warning || 'No models returned.'), r.models?.length ? 'ok' : '');
      })
    });

    const grid = el('div', { class: 'form-grid' }, [
      el('div', { class: isNew ? 'field' : 'field full' }, [el('label', { for: idp + '-label', text: 'Profile label' }), labelIn]),
      isNew ? el('div', { class: 'field' }, [el('label', { for: idp + '-id', text: 'Profile ID (optional)' }), idIn]) : null,
      el('div', { class: 'field' }, [el('label', { for: idp + '-provider', text: 'Provider' }), pSel]),
      el('div', { class: 'field' }, [el('label', { for: idp + '-auth', text: 'Auth mode' }), aSel]),
      el('div', { class: 'field full' }, [
        el('div', { class: 'field-head' }, [
          el('label', { for: idp + '-base', text: 'Base URL' }),
          slot.defaultBaseUrl ? el('button', { type: 'button', class: 'btn-ghost', style: 'font-size:11px;padding:1px 6px;border-radius:4px', text: 'Use default', onclick: () => { base.value = slot.defaultBaseUrl; } }) : null
        ]),
        base
      ]),
      el('div', { class: 'field full' }, [
        el('div', { class: 'field-head' }, [
          el('label', { for: idp + '-model', text: 'Model ID' }),
          fetchBtn
        ]),
        mod, modDatalist, modelPickerSlot
      ]),
      el('div', { class: 'field' }, [el('label', { for: idp + '-key' }, ['API Key ', el('span', { class: 'mono dim', text: current.apiKeySecretName || '' })]), key]),
      el('div', { class: 'field' }, [el('label', { for: idp + '-token' }, ['Bearer Token ', el('span', { class: 'mono dim', text: current.authTokenSecretName || '' })]), tok])
    ]);
    let trSel, mcpUrl, mcpTool, voiceIn, optIn;
    if (slot.supportsTransport) {
      trSel = el('select', { id: idp + '-transport' }, [
        ['mcp', 'MCP (Streamable HTTP)'],
        ['api', 'API (REST HTTP)']
      ].map(([v, lbl]) => el('option', { value: v, text: lbl, selected: v === (current.transport || slot.defaultTransport || 'mcp') })));
      mcpUrl = el('input', {
        id: idp + '-mcp-url', type: 'url', class: 'mono',
        value: current.mcpUrl || '',
        placeholder: slot.defaultMcpUrl || 'https://your-mcp-server.example.com/mcp'
      });
      mcpTool = el('input', {
        id: idp + '-mcp-tool', type: 'text', class: 'mono',
        value: current.mcpTool || slot.defaultMcpTool || 'text_to_speech',
        placeholder: 'text_to_speech'
      });
      const mcpToolsSlot = el('div', { style: 'display:flex;flex-direction:column;gap:5px' });
      const fetchMcpToolsBtn = el('button', {
        type: 'button', class: 'btn-ghost', style: 'font-size:11px;padding:1px 6px;border-radius:4px', text: 'Fetch MCP tools',
        onclick: e => withBusy(e.currentTarget, async () => {
          const reqBody = {
            provider: pSel.value,
            baseUrl: base.value.trim(),
            mcpUrl: mcpUrl.value.trim(),
            authMode: aSel.value,
            model: mod.value.trim()
          };
          if (!isNew && current.persisted) reqBody.entryId = current.id;
          if (key.value.trim()) reqBody.apiKey = key.value.trim();
          if (tok.value.trim()) reqBody.authToken = tok.value.trim();
          const r = await api('POST', '/api/providers/audio/mcp-tools', reqBody);
          const list = r.tools || [];
          mcpToolsSlot.replaceChildren(
            list.length
              ? el('select', {
                class: 'mono',
                'aria-label': 'Choose a discovered MCP tool',
                onchange: ev => { if (ev.currentTarget.value) mcpTool.value = ev.currentTarget.value; }
              }, [
                el('option', { value: '', text: `Pick from ${list.length} MCP tool${list.length === 1 ? '' : 's'}…` }),
                ...list.map(t => el('option', { value: t.name, text: t.description ? `${t.name} — ${t.description.slice(0, 60)}` : t.name, selected: t.name === mcpTool.value }))
              ])
              : el('div', { class: 'dim', style: 'font-size:11.5px', text: 'Connected, but server returned 0 tools.' })
          );
          toast(`Found ${list.length} MCP tool${list.length === 1 ? '' : 's'}.`, 'ok');
        })
      });
      const mcpUrlWrap = el('div', { class: 'field full' }, [
        el('div', { class: 'field-head' }, [
          el('label', { for: idp + '-mcp-url', text: 'MCP URL (Streamable HTTP)' }),
          slot.defaultMcpUrl ? el('button', {
            type: 'button', class: 'btn-ghost', style: 'font-size:11px;padding:1px 6px;border-radius:4px',
            text: 'Use Fish Audio MCP',
            onclick: () => { mcpUrl.value = slot.defaultMcpUrl; }
          }) : null
        ]),
        mcpUrl
      ]);
      const mcpToolWrap = el('div', { class: 'field' }, [
        el('div', { class: 'field-head' }, [
          el('label', { for: idp + '-mcp-tool', text: 'MCP Tool' }),
          fetchMcpToolsBtn
        ]),
        mcpTool,
        mcpToolsSlot
      ]);
      const syncTransportFields = () => {
        const isLocal = pSel.value === 'local';
        const isMcp = !isLocal && trSel.value === 'mcp';
        mcpUrlWrap.hidden = !isMcp;
        mcpToolWrap.hidden = !isMcp;
        trSel.disabled = isLocal;
        if (pSel.value === 'fish-audio' && isMcp && !mcpUrl.value.trim() && slot.defaultMcpUrl) {
          mcpUrl.value = slot.defaultMcpUrl;
        }
        if (pSel.value === 'custom' && mcpUrl.value.trim() === slot.defaultMcpUrl && isNew) {
          mcpUrl.value = '';
        }
        const baseLbl = grid.querySelector(`label[for="${idp}-base"]`);
        if (baseLbl) {
          baseLbl.textContent = isMcp ? 'Base URL (optional — REST voice list)' : 'Base URL';
        }
      };
      trSel.addEventListener('change', syncTransportFields);
      pSel.addEventListener('change', syncTransportFields);
      grid.append(
        el('div', { class: 'field' }, [el('label', { for: idp + '-transport', text: 'Transport (MCP or API)' }), trSel]),
        mcpToolWrap,
        mcpUrlWrap
      );
      syncTransportFields();
    }
    let customHeadersIn = null, tempIn = null, maxTokIn = null;
    if (slot.id === 'llm') {
      tempIn = el('input', { id: idp + '-temp', type: 'number', min: '0', max: '2', step: '0.1', value: current.temperature ?? 0.2 });
      maxTokIn = el('input', { id: idp + '-maxtok', type: 'number', min: '64', max: '65536', step: '256', value: current.maxTokens ?? 4096 });
      customHeadersIn = el('textarea', {
        id: idp + '-headers', class: 'mono', rows: '2',
        placeholder: '{"HTTP-Referer":"https://example.com","X-Custom-Key":"..."}',
        'aria-label': 'Custom HTTP headers JSON'
      });
      customHeadersIn.value = current.customHeaders && Object.keys(current.customHeaders).length ? JSON.stringify(current.customHeaders, null, 2) : '';
      grid.append(
        el('div', { class: 'field' }, [el('label', { for: idp + '-temp', text: 'Temperature (0–2)' }), tempIn]),
        el('div', { class: 'field' }, [el('label', { for: idp + '-maxtok', text: 'Max tokens' }), maxTokIn]),
        el('div', { class: 'field full' }, [el('label', { for: idp + '-headers', text: 'Custom HTTP headers (JSON, optional — secret names masked on reload)' }), customHeadersIn])
      );
    }
    if (slot.supportsVoice) {
      voiceIn = el('input', { id: idp + '-voice', type: 'text', class: 'mono', value: current.voiceId || '', placeholder: 'Voice ID (optional)' });
      grid.appendChild(el('div', { class: 'field full' }, [el('label', { for: idp + '-voice', text: 'Voice ID' }), voiceIn]));
    }
    if (slot.supportsOptIn) optIn = el('input', { id: idp + '-enabled', type: 'checkbox', checked: Boolean(current.enabled) });
    const hasVault = !isNew && ((current.apiKeySource && current.apiKeySource !== 'env') || (current.authTokenSource && current.authTokenSource !== 'env'));

    const savedList = el('div', { class: 'model-list', role: 'list', 'aria-label': `Saved ${slot.label} providers` }, entries.map(entry => {
      const isEditing = !isNew && entry.id === current.id;
      return el('div', { class: 'model-row provider-row' + (entry.isActive ? ' is-active' : '') + (isEditing ? ' is-editing' : ''), role: 'listitem' }, [
        el('div', { class: 'model-top' }, [
          el('div', { style: 'min-inline-size:0' }, [
            el('div', { class: 'provider-row-title' }, [
              el('span', { class: 'dot ' + ((entry.hasApiKey || entry.hasAuthToken) ? 'ok' : 'idle'), 'aria-hidden': 'true' }),
              el('span', { text: entry.label || entry.id }),
              entry.isActive ? el('span', { class: 'tag ok', text: 'Active' }) : null,
              slot.supportsTransport && entry.provider !== 'local' ? el('span', { class: 'tag mono', text: (entry.transport || 'api').toUpperCase() }) : null,
              isEditing && !entry.isActive ? el('span', { class: 'tag', text: 'Editing' }) : null
            ]),
            el('div', { class: 'dim mono provider-row-sub', text: [entry.provider, entry.model, entry.transport === 'mcp' ? entry.mcpUrl : entry.baseUrl].filter(Boolean).join(' · ') || entry.provider })
          ]),
          el('div', { class: 'toolbar-row' }, [
            el('span', { class: 'tag ' + (entry.hasApiKey ? 'ok' : ''), text: 'Key: ' + (entry.hasApiKey ? entry.apiKeySource : 'unset') }),
            entry.hasAuthToken ? el('span', { class: 'tag ok', text: 'Bearer: ' + entry.authTokenSource }) : null
          ])
        ]),
        el('div', { class: 'model-ops' }, [
          !entry.isActive && entry.persisted ? el('button', {
            type: 'button', class: 'btn small btn-primary', text: 'Set active',
            onclick: e => withBusy(e.currentTarget, async () => {
              state.providers = await api('POST', '/api/providers/' + encodeURIComponent(slot.id) + '/entries/' + encodeURIComponent(entry.id) + '/activate', {});
              state.providerEditing[slot.id] = entry.id;
              refreshLlmIfNeeded();
              render();
              toast(`Activated “${entry.label || entry.id}”.`, 'ok');
            })
          }) : null,
          !isEditing ? el('button', {
            type: 'button', class: 'btn small', text: 'Edit',
            onclick: () => { state.providerEditing[slot.id] = entry.id; render(); }
          }) : null,
          entry.persisted ? el('button', {
            type: 'button', class: 'btn small', text: 'Test',
            onclick: e => withBusy(e.currentTarget, async () => {
              const r = await api('POST', '/api/providers/' + encodeURIComponent(slot.id) + '/entries/' + encodeURIComponent(entry.id) + '/test', {});
              const detail = r.toolCount !== undefined ? ` (${r.toolCount} MCP tools)` : (r.modelCount !== undefined ? ` (${r.modelCount} models)` : '');
              toast(`${entry.label || entry.id}: OK${detail}.`, 'ok');
            })
          }) : null,
          entry.persisted ? el('button', {
            type: 'button', class: 'btn small btn-danger', text: 'Delete',
            onclick: e => withBusy(e.currentTarget, async () => {
              const ok = await confirmAction({
                title: `Delete provider “${entry.label || entry.id}”?`,
                message: 'Removes this profile and its stored API key/bearer token. Other saved profiles in this slot are untouched.',
                confirmLabel: 'Delete'
              });
              if (!ok) return;
              state.providers = await api('DELETE', '/api/providers/' + encodeURIComponent(slot.id) + '/entries/' + encodeURIComponent(entry.id));
              delete state.providerEditing[slot.id];
              refreshLlmIfNeeded();
              render();
              toast('Provider profile deleted.', 'ok');
            })
          }) : null
        ])
      ]);
    }));

    const card = el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: slot.label }), el('p', { text: slot.description })]),
        el('div', { class: 'toolbar-row' }, [
          el('span', { class: 'tag', text: `${entries.length} profile${entries.length === 1 ? '' : 's'}` }),
          el('button', {
            type: 'button', class: 'btn small btn-primary', text: '+ Add provider',
            onclick: () => {
              state.providerEditing[slot.id] = '__new__';
              render();
              requestAnimationFrame(() => document.querySelector(`[id^="slot-${slot.id}-new-label"]`)?.focus());
            }
          })
        ])
      ]),
      el('div', { class: 'settings-section' }, [
        el('h2', { class: 'settings-section-title', text: 'Saved Providers' }),
        savedList
      ]),
      el('div', { class: 'settings-section' }, [
        el('div', { class: 'settings-row' }, [
          el('h2', { class: 'settings-section-title', text: isNew ? 'Add New Provider Profile' : `Edit Profile: ${current.label || current.id}` }),
          isNew ? el('button', {
            type: 'button', class: 'btn small', text: 'Cancel',
            onclick: () => { delete state.providerEditing[slot.id]; render(); }
          }) : el('span', { class: 'tag ' + (current.isActive ? 'ok' : ''), text: current.isActive ? 'Active' : 'Saved' })
        ]),
        grid,
        el('div', { class: 'settings-foot' }, [
          el('div', { class: 'toolbar-row' }, [
            slot.supportsOptIn
              ? el('label', { for: idp + '-enabled', style: 'display:inline-flex;align-items:center;gap:8px;cursor:pointer' }, [optIn, 'Enable external calls'])
              : null,
            isNew
              ? el('label', { for: idp + '-activate', style: 'display:inline-flex;align-items:center;gap:8px;cursor:pointer' }, [activateChk, 'Set active on save'])
              : null,
            !slot.supportsOptIn && !isNew
              ? el('span', { class: 'dim mono', text: 'Vault: ' + (state.providers?.secretBackend || 'local') })
              : null
          ]),
          el('div', { class: 'toolbar-row' }, [
            !isNew ? el('button', {
              type: 'button', class: 'btn', text: 'Test', 'data-focus-key': 'slot-test',
              onclick: e => withBusy(e.currentTarget, async () => {
                const url = current.persisted
                  ? '/api/providers/' + encodeURIComponent(slot.id) + '/entries/' + encodeURIComponent(current.id) + '/test'
                  : '/api/providers/' + encodeURIComponent(slot.id) + '/test';
                const r = await api('POST', url, {});
                const detail = r.toolCount !== undefined ? ` (${r.toolCount} MCP tools)` : (r.modelCount !== undefined ? ` (${r.modelCount} models)` : '');
                toast(`OK${detail}.`, 'ok');
              })
            }) : null,
            !isNew && slot.id === 'llm' ? el('button', {
              type: 'button', class: 'btn', text: 'Ping API', 'data-focus-key': 'slot-ping',
              title: 'Send a tiny "Reply OK" prompt to verify custom endpoints without /models',
              onclick: e => withBusy(e.currentTarget, async () => {
                const url = current.persisted
                  ? '/api/providers/' + encodeURIComponent(slot.id) + '/entries/' + encodeURIComponent(current.id) + '/test'
                  : '/api/providers/' + encodeURIComponent(slot.id) + '/test';
                const r = await api('POST', url, { ping: true });
                toast(`Ping OK (${r.latencyMs}ms): "${r.sample || 'reply received'}"`, 'ok');
              })
            }) : null,
            !isNew ? el('button', {
              type: 'button', class: 'btn btn-danger', text: 'Clear secrets', 'data-focus-key': 'slot-clear', disabled: !hasVault,
              onclick: e => withBusy(e.currentTarget, async () => {
                const ok = await confirmAction({
                  title: `Clear stored secrets for “${current.label || current.id}”?`,
                  message: 'Removes the saved API key and bearer token for this profile only. Other profiles and URLs are kept.',
                  confirmLabel: 'Clear secrets'
                });
                if (!ok) return;
                state.providers = await api('DELETE', '/api/providers/' + encodeURIComponent(slot.id) + '/entries/' + encodeURIComponent(current.id) + '/secret?kind=all');
                render();
                toast('Secrets cleared.', 'ok');
              })
            }) : null,
            el('button', {
              type: 'button', class: 'btn btn-primary', text: isNew ? 'Add provider' : 'Save', 'data-focus-key': 'slot-save',
              onclick: e => withBusy(e.currentTarget, async () => {
                const patch = {
                  label: labelIn.value.trim() || pSel.value,
                  provider: pSel.value,
                  authMode: aSel.value,
                  baseUrl: base.value.trim(),
                  model: mod.value.trim()
                };
                if (isNew && idIn.value.trim()) patch.id = idIn.value.trim().toLowerCase();
                if (isNew) patch.activate = activateChk.checked;
                if (slot.supportsOptIn) patch.enabled = optIn.checked;
                if (slot.supportsTransport) { patch.transport = trSel.value; patch.mcpUrl = mcpUrl.value.trim(); patch.mcpTool = mcpTool.value.trim(); }
                if (slot.supportsVoice) patch.voiceId = voiceIn.value.trim();
                if (slot.id === 'llm') {
                  if (tempIn && tempIn.value !== '') patch.temperature = Number(tempIn.value);
                  if (maxTokIn && maxTokIn.value !== '') patch.maxTokens = Number(maxTokIn.value);
                  if (customHeadersIn) {
                    const rawH = customHeadersIn.value.trim();
                    if (!rawH) patch.customHeaders = {};
                    else {
                      let parsedH;
                      try { parsedH = JSON.parse(rawH); } catch { throw new Error('Custom headers must be valid JSON.'); }
                      patch.customHeaders = parsedH;
                    }
                  }
                }
                if (key.value.trim()) patch.apiKey = key.value.trim();
                if (tok.value.trim()) patch.authToken = tok.value.trim();
                const res = isNew
                  ? await api('POST', '/api/providers/' + encodeURIComponent(slot.id) + '/entries', patch)
                  : await api('PUT', '/api/providers/' + encodeURIComponent(slot.id) + '/entries/' + encodeURIComponent(current.id), patch);
                state.providers = res;
                const updatedSlot = res.slots?.find(x => x.id === slot.id);
                if (isNew) delete state.providerEditing[slot.id];
                else if (updatedSlot) state.providerEditing[slot.id] = current.id;
                refreshLlmIfNeeded();
                render();
                toast(isNew ? 'Provider added.' : 'Saved.', 'ok');
              })
            })
          ])
        ])
      ])
    ]);
    if (slot.id === 'audio') {
      return el('div', { style: 'display:flex;flex-direction:column;gap:14px' }, [card, buildModelsPane({ embedded: true })]);
    }
    return card;
  }

  function buildModelProgressEl(p) {
    if (!p || p.phase === 'idle') return null;
    const isErr = p.phase === 'error';
    const isDet = !isErr && Number.isFinite(p.percent);
    const pct = isDet ? Math.max(0, Math.min(100, Math.round(p.percent))) : null;
    const barAttrs = {
      class: 'model-progress-track',
      role: 'progressbar',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-label': p.message || 'Install progress'
    };
    if (isDet) barAttrs['aria-valuenow'] = String(pct);
    const fill = el('div', {
      class: 'model-progress-fill' + (isErr ? ' is-error' : (!isDet ? ' is-indeterminate' : '')),
      style: isDet ? `inline-size:${pct}%` : undefined
    });
    const metaRight = isErr ? 'Failed' : (isDet ? `${pct}%` : 'Working…');
    return el('div', { class: 'model-progress' }, [
      el('div', barAttrs, fill),
      el('div', { class: 'model-progress-meta' + (isErr ? ' is-error' : '') }, [
        el('span', { text: p.message || (isErr ? (p.error || 'Install failed.') : 'Installing…') }),
        el('span', { text: metaRight })
      ])
    ]);
  }

  function updateModelProgressSlot(id, progress) {
    const slot = document.querySelector(`[data-model-progress="${CSS.escape(id)}"]`);
    if (!slot) return;
    const node = buildModelProgressEl(progress);
    slot.replaceChildren(...(node ? [node] : []));
  }

  function startModelProgressPoll(id, { refreshOnDone = false } = {}) {
    const timers = (state.modelProgressTimers ||= {});
    const map = (state.modelProgress ||= {});
    if (timers[id]) return;
    const tick = async () => {
      try {
        const snap = await api('GET', '/api/models/' + encodeURIComponent(id) + '/progress');
        map[id] = snap;
        updateModelProgressSlot(id, snap);
        if (!snap.active) {
          clearInterval(timers[id]);
          delete timers[id];
          if (refreshOnDone) {
            state.models = await api('GET', '/api/models');
            if (state.view === 'settings' && (state.settingsTab === 'models' || state.settingsTab === 'audio')) render();
          }
        }
      } catch { /* ignore transient poll failure */ }
    };
    timers[id] = setInterval(tick, 450);
    tick();
  }

  function stopModelProgressPoll(id) {
    const timers = state.modelProgressTimers;
    if (timers?.[id]) {
      clearInterval(timers[id]);
      delete timers[id];
    }
  }

  function uploadModelWithProgress(url, file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.setRequestHeader('Authorization', 'Bearer ' + state.token);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.addEventListener('progress', ev => {
        if (ev.lengthComputable && typeof onProgress === 'function') {
          onProgress(ev.loaded, ev.total);
        }
      });
      xhr.addEventListener('load', () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error(data.error || `Upload failed (${xhr.status})`));
      });
      xhr.addEventListener('error', () => reject(new Error('Network error during model upload.')));
      xhr.addEventListener('abort', () => reject(new Error('Model upload cancelled.')));
      xhr.send(file);
    });
  }

  function buildModelsPane({ embedded = false } = {}) {
    const models = state.models?.models || [];
    const progressMap = (state.modelProgress ||= {});
    const effectiveCategory = models.length > 1 ? state.modelCategory : 'all';
    const vis = effectiveCategory === 'all' ? models : models.filter(m => m.category === effectiveCategory);
    const localIdIn = el('input', { id: 'model-local-id', type: 'text', class: 'mono', placeholder: 'Auto-generated from file name' });
    const localNameIn = el('input', { id: 'model-local-name', type: 'text', placeholder: 'Display name (optional)' });
    const localCatIn = el('select', { id: 'model-local-category' }, ['voice', 'music', 'sfx'].map(c => el('option', { value: c, text: c })));
    const localLicIn = el('input', { id: 'model-local-license', type: 'text', placeholder: 'Apache-2.0 / Custom local' });
    const localFileIn = el('input', {
      id: 'model-local-file',
      type: 'file',
      accept: '.onnx,.safetensors,.bin,.gguf,.pt,.pth,.ckpt,.npz,.zip,.tar,.gz,.tgz,.model',
      'aria-label': 'Upload model file from PC'
    });
    const localPickedLabel = el('span', { class: 'dim mono', style: 'font-size:11.5px', text: 'No file selected yet.' });
    const uploadProgressSlot = el('div', { 'data-model-progress': '__upload__' });
    let pickedLocalPath = null;
    let pickedUploadFile = null;
    const slugFromFile = raw => {
      const base = String(raw || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
      return {
        id: base.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64),
        name: base.replace(/[_-]+/g, ' ').trim().slice(0, 120)
      };
    };
    const formatSize = bytes => {
      const n = Number(bytes) || 0;
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
      return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    };
    const applySelectedMeta = rawName => {
      const s = slugFromFile(rawName);
      if (!localIdIn.value.trim() && s.id) localIdIn.value = s.id;
      if (!localNameIn.value.trim() && s.name) localNameIn.value = s.name;
    };
    localFileIn.addEventListener('change', () => {
      const f = localFileIn.files?.[0] || null;
      pickedUploadFile = f;
      pickedLocalPath = null;
      if (f) {
        applySelectedMeta(f.name);
        localPickedLabel.textContent = `Upload: ${f.name} (${formatSize(f.size)})`;
      } else {
        localPickedLabel.textContent = 'No file selected yet.';
      }
    });

    const idIn = el('input', { id: 'model-reg-id', type: 'text', class: 'mono', placeholder: 'my-voice-model' });
    const nameIn = el('input', { id: 'model-reg-name', type: 'text', placeholder: 'Display name' });
    const catIn = el('select', { id: 'model-reg-category' }, ['voice', 'music', 'sfx'].map(c => el('option', { value: c, text: c })));
    const urlIn = el('input', { id: 'model-reg-url', type: 'url', class: 'mono', placeholder: 'https://.../model.onnx' });
    const licIn = el('input', { id: 'model-reg-license', type: 'text', placeholder: 'Apache-2.0' });

    // Re-attach progress bar automatically if an install is already running in the background.
    for (const m of models) {
      if (!m.installed && (m.downloadKind === 'huggingface-bundle' || m.downloadKind === 'filmcraft-tts')) {
        api('GET', '/api/models/' + encodeURIComponent(m.id) + '/progress').then(snap => {
          if (snap?.active) {
            progressMap[m.id] = snap;
            updateModelProgressSlot(m.id, snap);
            startModelProgressPoll(m.id, { refreshOnDone: true });
          }
        }).catch(() => {});
      }
    }

    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [
          el(embedded ? 'h2' : 'h1', { text: embedded ? 'Local Audio & Voice Models' : 'Audio & Voice Models' }),
          el('p', { text: 'Only Kokoro-82M is built into the catalog (opt-in). Upload or add any custom model file directly from your PC.' })
        ]),
        models.length > 1
          ? el('div', { class: 'toolbar-row', role: 'group', 'aria-label': 'Filter models by category' }, [['all', 'All'], ['voice', 'Voice'], ['music', 'Music'], ['sfx', 'SFX']].map(([id, lbl]) => el('button', { type: 'button', class: 'c-pill', 'aria-pressed': String(state.modelCategory === id), 'data-focus-key': 'model-cat-' + id, text: lbl, onclick: () => { state.modelCategory = id; render(); } })))
          : null
      ]),
      el('div', { class: 'model-list' }, vis.length ? vis.map(m => {
        const directIn = m.downloadKind === 'external-repo' ? el('input', { type: 'url', class: 'mono', placeholder: 'Direct HTTPS file URL (optional)', 'aria-label': `Direct download URL for ${m.name}` }) : null;
        const metaText = m.downloadKind === 'local-file'
          ? `Added from PC${m.originalFileName ? ' · ' + m.originalFileName : ''}`
          : (m.downloadKind === 'huggingface-bundle'
            ? `${m.repoId || 'thewh1teagle/kokoro-onnx'} · ONNX int8 (English + Hindi voices)`
            : (m.downloadKind === 'filmcraft-tts' ? 'Optional FilmCraft Kokoro-82M pack' : 'Opt-in download'));
        const initialProg = buildModelProgressEl(progressMap[m.id]);
        return el('div', { class: 'model-row' }, [
          el('div', { class: 'model-top' }, [
            el('div', {}, [el('div', { style: 'font-weight:600', text: m.name }), el('div', { class: 'muted', style: 'font-size:12px', text: m.usage })]),
            el('div', { class: 'toolbar-row' }, [el('span', { class: 'tag', text: m.sizeLabel }), el('span', { class: 'tag ' + (m.installed ? 'ok' : ''), text: m.installed ? 'Installed' : 'Not installed' })])
          ]),
          el('div', { class: 'dim', style: 'font-size:11.5px', text: `${m.vramHint} · ${m.license}` }),
          m.downloadKind !== 'builtin' ? el('div', { class: 'model-ops' }, [
            directIn || el('span', { class: 'dim mono', style: 'flex:1', text: metaText }),
            m.downloadKind !== 'local-file' ? el('button', {
              type: 'button',
              class: 'btn small btn-primary',
              'data-focus-key': 'model-install-' + m.id,
              disabled: Boolean(m.installed || progressMap[m.id]?.active),
              text: m.installed ? 'Installed' : (progressMap[m.id]?.active ? 'Installing…' : 'Install'),
              onclick: e => withBusy(e.currentTarget, async () => {
                const startState = { active: true, phase: 'starting', percent: null, message: `Starting ${m.name} (${m.sizeLabel})…` };
                progressMap[m.id] = startState;
                updateModelProgressSlot(m.id, startState);
                startModelProgressPoll(m.id);
                try {
                  const res = await api('POST', '/api/models/' + encodeURIComponent(m.id) + '/install', directIn?.value.trim() ? { downloadUrl: directIn.value.trim() } : {});
                  stopModelProgressPoll(m.id);
                  progressMap[m.id] = { active: false, phase: 'installed', percent: 100, message: 'Installed' };
                  state.models = res?.models ? { schemaVersion: res.schemaVersion, modelsDir: res.modelsDir, models: res.models } : await api('GET', '/api/models');
                  render();
                  toast(`${m.name} installed.`, 'ok');
                } catch (err) {
                  stopModelProgressPoll(m.id);
                  const errState = { active: false, phase: 'error', percent: null, message: err.message || 'Install failed.', error: err.message };
                  progressMap[m.id] = errState;
                  updateModelProgressSlot(m.id, errState);
                  throw err;
                }
              })
            }) : null,
            el('button', {
              type: 'button',
              class: 'btn small btn-danger',
              'data-focus-key': 'model-uninstall-' + m.id,
              disabled: (m.builtin && !m.installed) || Boolean(progressMap[m.id]?.active),
              text: 'Uninstall',
              onclick: e => withBusy(e.currentTarget, async () => {
                const ok = await confirmAction({
                  title: `Uninstall ${m.name}?`,
                  message: m.builtin
                    ? `Deletes the installed model files for ${m.name}. You can install them again anytime.`
                    : 'Uninstalls this custom model entry and removes its copied or downloaded files.',
                  confirmLabel: 'Uninstall'
                });
                if (!ok) return;
                stopModelProgressPoll(m.id);
                delete progressMap[m.id];
                state.models = await api('DELETE', '/api/models/' + encodeURIComponent(m.id) + (!m.builtin ? '?entry=true' : ''));
                if ((state.models?.models?.length || 0) <= 1) state.modelCategory = 'all';
                render();
                toast(`${m.name} uninstalled.`, 'ok');
              })
            })
          ]) : null,
          el('div', { 'data-model-progress': m.id }, initialProg ? [initialProg] : [])
        ]);
      }) : [el('div', { class: 'model-row' }, el('span', { class: 'dim', text: 'No models in this category yet.' }))]),
      el('div', { class: 'settings-section', style: 'margin-top:16px' }, [
        el('div', {}, [
          el('h2', { class: 'settings-section-title', text: 'Add Custom Model from PC' }),
          el('p', { class: 'muted', style: 'font-size:12px;margin:4px 0 0', text: 'Supported weights & archives: .onnx, .safetensors, .bin, .gguf, .pt, .pth, .ckpt, .npz, .zip, .tar, .gz, .tgz, .model (up to 2 GiB).' })
        ]),
        el('div', { class: 'form-grid' }, [
          el('div', { class: 'field' }, [el('label', { for: 'model-local-id', text: 'Model ID' }), localIdIn]),
          el('div', { class: 'field' }, [el('label', { for: 'model-local-name', text: 'Display name' }), localNameIn]),
          el('div', { class: 'field' }, [el('label', { for: 'model-local-category', text: 'Category' }), localCatIn]),
          el('div', { class: 'field' }, [el('label', { for: 'model-local-license', text: 'License' }), localLicIn]),
          el('div', { class: 'field full' }, [
            el('label', { for: 'model-local-file', text: 'Model file from PC' }),
            el('div', { class: 'model-ops' }, [
              localFileIn,
              desktop?.pickModelFile ? el('button', {
                type: 'button',
                class: 'btn small',
                text: 'Browse PC file…',
                'data-focus-key': 'model-local-browse',
                onclick: e => withBusy(e.currentTarget, async () => {
                  const chosen = await desktop.pickModelFile();
                  if (!chosen) return;
                  pickedLocalPath = chosen;
                  pickedUploadFile = null;
                  localFileIn.value = '';
                  const base = chosen.split(/[\\/]/).pop();
                  applySelectedMeta(base);
                  localPickedLabel.textContent = `Local file: ${base}`;
                })
              }) : null
            ]),
            localPickedLabel,
            uploadProgressSlot
          ])
        ]),
        el('div', { style: 'display:flex;justify-content:flex-end;margin-top:8px' }, el('button', {
          type: 'button',
          class: 'btn btn-primary small',
          text: 'Add custom model',
          'data-focus-key': 'model-local-add',
          onclick: e => withBusy(e.currentTarget, async () => {
            if (pickedLocalPath) {
              updateModelProgressSlot('__upload__', { active: true, phase: 'starting', percent: null, message: 'Copying local file into model store…' });
              try {
                state.models = await api('POST', '/api/models/import-file', {
                  id: localIdIn.value.trim(),
                  name: localNameIn.value.trim(),
                  category: localCatIn.value,
                  license: localLicIn.value.trim(),
                  filePath: pickedLocalPath
                });
                render();
                toast('Custom model imported from PC.', 'ok');
              } catch (err) {
                updateModelProgressSlot('__upload__', { active: false, phase: 'error', percent: null, message: err.message });
                throw err;
              }
              return;
            }
            if (pickedUploadFile) {
              const qs = new URLSearchParams({
                id: localIdIn.value.trim(),
                name: localNameIn.value.trim(),
                filename: pickedUploadFile.name,
                category: localCatIn.value,
                license: localLicIn.value.trim()
              });
              updateModelProgressSlot('__upload__', { active: true, phase: 'downloading', percent: 0, message: `Uploading ${pickedUploadFile.name}…` });
              try {
                state.models = await uploadModelWithProgress('/api/models/upload?' + qs.toString(), pickedUploadFile, (loaded, total) => {
                  const pct = Math.min(99, Math.round((loaded / total) * 100));
                  updateModelProgressSlot('__upload__', {
                    active: true,
                    phase: 'downloading',
                    percent: pct,
                    message: `Uploading ${formatSize(loaded)} / ${formatSize(total)}`
                  });
                });
                render();
                toast('Custom model uploaded.', 'ok');
              } catch (err) {
                updateModelProgressSlot('__upload__', { active: false, phase: 'error', percent: null, message: err.message });
                throw err;
              }
              return;
            }
            throw new Error('Select or browse a model file from your PC first.');
          })
        }))
      ]),
      el('details', { class: 'trace-row', style: 'margin-top:12px' }, [
        el('summary', { style: 'color:var(--text-2);font-weight:500', text: '+ Or register custom HTTPS download URL' }),
        el('div', { class: 'trace-body', style: 'font-family:var(--font-ui);white-space:normal' }, [
          el('div', { class: 'form-grid' }, [
            el('div', { class: 'field' }, [el('label', { for: 'model-reg-id', text: 'ID' }), idIn]),
            el('div', { class: 'field' }, [el('label', { for: 'model-reg-name', text: 'Name' }), nameIn]),
            el('div', { class: 'field' }, [el('label', { for: 'model-reg-category', text: 'Category' }), catIn]),
            el('div', { class: 'field' }, [el('label', { for: 'model-reg-license', text: 'License' }), licIn]),
            el('div', { class: 'field full' }, [el('label', { for: 'model-reg-url', text: 'Direct HTTPS URL' }), urlIn])
          ]),
          el('div', { style: 'display:flex;justify-content:flex-end;margin-top:12px' }, el('button', {
            type: 'button', class: 'btn btn-primary small', text: 'Add URL model', 'data-focus-key': 'model-reg-add',
            onclick: e => withBusy(e.currentTarget, async () => {
              state.models = await api('POST', '/api/models', { id: idIn.value.trim(), name: nameIn.value.trim(), category: catIn.value, downloadUrl: urlIn.value.trim(), license: licIn.value.trim() });
              render();
              toast('Added.', 'ok');
            })
          }))
        ])
      ])
    ]);
  }

  function buildEnginesPane() {
    const d = state.doctor; const rows = [];
    if (d) {
      for (const c of d.checks || []) rows.push({ name: c.name, ok: Boolean(c.available), ver: c.version || '—' });
      if (d.npmPackages?.motionRender) rows.push({ name: 'motion-render', ok: Boolean(d.npmPackages.motionRender.installed), ver: d.npmPackages.motionRender.version || '—' });
      const mrBrowser = d.motionRenderBrowser || d.hyperframesBrowser;
      if (mrBrowser) rows.push({ name: 'motion-render Browser', ok: Boolean(mrBrowser.prepared), ver: mrBrowser.source || 'not prepared' });
      if (d.craft?.effectcraft) rows.push({ name: 'EffectCraft CLI', ok: Boolean(d.craft.effectcraft.installed), ver: d.craft.effectcraft.version || '—' });
      if (d.craft?.filmcraft) rows.push({ name: 'FilmCraft CLI', ok: Boolean(d.craft.filmcraft.installed), ver: d.craft.filmcraft.version || '—' });
    }
    return el('div', { class: 'settings-card' }, [
      el('div', { class: 'settings-head' }, [
        el('div', {}, [el('h1', { text: 'Engines & Diagnostics' }), el('p', { text: 'Craft-only local toolchain status.' })]),
        el('button', {
          type: 'button', class: 'btn', text: 'Re-run check', 'data-focus-key': 'doctor-rerun',
          onclick: e => withBusy(e.currentTarget, async () => {
            state.doctor = await api('GET', '/api/doctor');
            state.doctorError = null;
            syncChrome(); render();
            toast('Updated.', 'ok');
          })
        })
      ]),
      d
        ? el('div', { class: 'table-wrap' }, el('table', {}, [el('thead', {}, el('tr', {}, ['Component', 'Status', 'Version'].map(h => el('th', { text: h })))), el('tbody', {}, rows.map(r => el('tr', {}, [el('td', { style: 'font-weight:500', text: r.name }), el('td', {}, el('span', { class: 'tag ' + (r.ok ? 'ok' : 'err'), text: r.ok ? 'Ready' : 'Missing' })), el('td', { class: 'mono dim', text: r.ver })])))]))
        : el('div', { class: 'empty-state', text: state.doctorError ? `Diagnostics check failed: ${state.doctorError}` : 'Probing engines…' })
    ]);
  }

  function applyCmdSelection() {
    const buttons = cmdList.querySelectorAll('button[role="option"]');
    let active = null;
    for (let i = 0; i < buttons.length; i++) {
      const on = i === state.cmdIndex;
      buttons[i].setAttribute('aria-selected', String(on));
      buttons[i].classList.toggle('selected', on);
      if (on) active = buttons[i];
    }
    if (active) {
      cmdSearch.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest' });
    } else {
      cmdSearch.removeAttribute('aria-activedescendant');
    }
  }
  function runCmdItem(item) {
    if (!item) return;
    if (cmdDialog.open) cmdDialog.close();
    runAction(() => item.run())();
  }
  function openPalette() {
    if (!state.token) return;
    cmdSearch.value = '';
    renderCmds('', true);
    if (!cmdDialog.open) cmdDialog.showModal();
    cmdSearch.focus();
  }
  function renderCmds(q, resetIndex = false) {
    const n = q.trim().toLowerCase();
    const items = [
      { label: 'New thread', hint: 'Ctrl+N', run: () => createNewThread() },
      { label: 'New project', hint: 'Project', run: () => openDialog(npDialog) },
      { label: 'Toggle Preview drawer', hint: 'Ctrl+P', run: () => { state.view = 'studio'; setDrawerTab(state.drawerTab ? null : 'preview'); } },
      { label: 'Toggle light / dark theme', hint: 'Theme', run: () => { setTheme(document.body.dataset.theme === 'dark' ? 'light' : 'dark'); } },
      { label: 'Projects', hint: 'View', run: () => { state.view = 'projects'; syncChrome(); render(); } },
      { label: 'IR Editor', hint: 'View', run: () => { state.view = 'workbench'; syncChrome(); render(); } },
      { label: 'Settings: General', hint: 'Ctrl+,', run: () => openSettings('general') },
      { label: 'Settings: Providers', hint: 'Settings', run: () => openSettings('llm') },
      { label: 'Settings: Audio Models', hint: 'Settings', run: () => openSettings('models') },
      { label: 'Settings: Skills & MCP', hint: 'MCP', run: () => openSettings('mcp') },
      { label: 'Settings: Engines', hint: '/doctor', run: () => openSettings('engines') },
      { label: 'Settings: About & Storage', hint: 'Info', run: () => openSettings('about') },
      { label: 'Settings: Keyboard Shortcuts', hint: 'Keys', run: () => openSettings('shortcuts') },
      ...(state.overview?.projects || []).map(p => ({ label: `Open ${p.name || p.id}`, hint: p.id, run: async () => { await switchProjectContext(p.id); state.view = 'studio'; syncChrome(); render(); } }))
    ].filter(x => !n || x.label.toLowerCase().includes(n) || x.hint.toLowerCase().includes(n));
    state.cmdItems = items;
    state.cmdIndex = resetIndex ? 0 : Math.max(0, Math.min(state.cmdIndex, items.length - 1));
    cmdList.replaceChildren(...items.map((x, i) => el('li', { role: 'presentation' }, el('button', {
      type: 'button', role: 'option', id: 'cmd-opt-' + i, 'aria-selected': 'false', tabindex: '-1',
      onmousemove: () => { if (state.cmdIndex !== i) { state.cmdIndex = i; applyCmdSelection(); } },
      onclick: () => runCmdItem(x)
    }, [el('span', { text: x.label }), el('span', { class: 'mono dim', text: x.hint })]))));
    applyCmdSelection();
  }
  cmdSearch.addEventListener('input', () => renderCmds(cmdSearch.value, true));
  cmdSearch.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    const count = state.cmdItems.length;
    if (e.key === 'ArrowDown' && count) { e.preventDefault(); state.cmdIndex = (state.cmdIndex + 1) % count; applyCmdSelection(); }
    else if (e.key === 'ArrowUp' && count) { e.preventDefault(); state.cmdIndex = (state.cmdIndex - 1 + count) % count; applyCmdSelection(); }
    else if (e.key === 'Enter') { e.preventDefault(); runCmdItem(state.cmdItems[state.cmdIndex]); }
  });
  cmdDialog.addEventListener('close', () => { cmdSearch.removeAttribute('aria-activedescendant'); state.cmdIndex = 0; });

  // Global wiring
  const sidebarEl = document.getElementById('sidebar');
  const sbResizer = document.getElementById('sb-resizer');
  const sbScrim = document.getElementById('sb-scrim');
  const mobileQuery = window.matchMedia('(max-width: 900px)');
  function syncMobileChrome() {
    const mobile = mobileQuery.matches;
    if (sidebarEl) sidebarEl.inert = !state.sidebarOpen;
    if (sbScrim) sbScrim.hidden = !(mobile && state.sidebarOpen);
    shell.classList.toggle('sb-mobile', mobile);
  }
  document.getElementById('sb-collapse-btn').addEventListener('click', () => { state.sidebarOpen = false; syncChrome(); sbOpenBtn.focus(); });
  document.getElementById('sb-open-btn').addEventListener('click', () => { state.sidebarOpen = true; syncChrome(); document.getElementById('sb-collapse-btn')?.focus(); });
  if (sbScrim) sbScrim.addEventListener('click', () => { state.sidebarOpen = false; syncChrome(); });
  if (sbResizer && sidebarEl) {
    const MIN_SB = 200, MAX_SB = 420;
    const setSidebarWidth = (width, persist = false) => {
      state.sidebarW = clampNumber(width, MIN_SB, MAX_SB, state.sidebarW);
      applyLayoutVars();
      sbResizer.setAttribute('aria-valuenow', String(Math.round(state.sidebarW)));
      if (persist) persistWidth(SIDEBAR_W_KEY, state.sidebarW);
    };
    sbResizer.addEventListener('pointerdown', e => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault(); sbResizer.classList.add('dragging');
      try { sbResizer.setPointerCapture(e.pointerId); } catch {}
      const startX = e.clientX, startW = state.sidebarW;
      const move = ev => setSidebarWidth(startW + (ev.clientX - startX));
      const up = () => {
        sbResizer.classList.remove('dragging');
        sbResizer.removeEventListener('pointermove', move);
        sbResizer.removeEventListener('pointerup', up);
        sbResizer.removeEventListener('pointercancel', up);
        persistWidth(SIDEBAR_W_KEY, state.sidebarW);
      };
      sbResizer.addEventListener('pointermove', move);
      sbResizer.addEventListener('pointerup', up);
      sbResizer.addEventListener('pointercancel', up);
    });
    sbResizer.addEventListener('keydown', e => {
      const step = e.shiftKey ? 48 : 16;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        setSidebarWidth(state.sidebarW + (e.key === 'ArrowRight' ? step : -step), true);
      } else if (e.key === 'Home') { e.preventDefault(); setSidebarWidth(MIN_SB, true); }
      else if (e.key === 'End') { e.preventDefault(); setSidebarWidth(MAX_SB, true); }
    });
  }
  if (typeof mobileQuery.addEventListener === 'function') {
    mobileQuery.addEventListener('change', ev => {
      // On phones/tablets the sidebar starts closed so the thread stays readable.
      if (ev.matches) { state.sidebarOpen = false; }
      syncChrome();
    });
    if (mobileQuery.matches) state.sidebarOpen = false;
  } else if (mobileQuery.matches) {
    state.sidebarOpen = false;
  }

  document.getElementById('home-brand-btn').addEventListener('click', () => { state.view = 'studio'; syncChrome(); render(); });
  document.getElementById('sb-new-thread-btn').addEventListener('click', runAction(() => createNewThread()));
  document.getElementById('sb-search-btn').addEventListener('click', openPalette);
  document.getElementById('theme-toggle-btn').addEventListener('click', () => {
    setTheme(document.body.dataset.theme === 'dark' ? 'light' : 'dark');
    if (state.view === 'settings' && state.settingsTab === 'general') render();
  });
  if (sbProjSelect) {
    sbProjSelect.addEventListener('change', e => {
      const value = e.target.value;
      runAction(async () => {
        await switchProjectContext(value);
        syncChrome();
        render();
      })();
    });
  }
  if (settingsCloseBtn) settingsCloseBtn.addEventListener('click', closeSettings);
  for (const b of document.querySelectorAll('[data-nav]')) {
    b.addEventListener('click', () => {
      const target = b.dataset.nav;
      if (target === 'settings') {
        toggleSettings();
        return;
      }
      state.view = target;
      if (state.view !== 'studio') stopPlayback();
      if (mobileQuery.matches) state.sidebarOpen = false;
      syncChrome(); render();
    });
  }
  for (const p of drawerPills.querySelectorAll('[data-drawer]')) {
    p.addEventListener('click', () => { setDrawerTab(state.drawerTab === p.dataset.drawer ? null : p.dataset.drawer); });
  }
  authStatusBtn.addEventListener('click', () => openDialog(unlockDialog));
  window.addEventListener('beforeunload', e => {
    if (state.workbenchDirty) { e.preventDefault(); e.returnValue = ''; }
  });
  document.getElementById('np-cancel-btn').addEventListener('click', () => npDialog.close());
  const peDialog = document.getElementById('project-edit-dialog');
  const peForm = document.getElementById('project-edit-form');
  document.getElementById('pe-cancel-btn')?.addEventListener('click', () => peDialog?.close());
  peForm?.addEventListener('submit', e => {
    e.preventDefault();
    const saveBtn = document.getElementById('pe-save-btn');
    withBusy(saveBtn, async () => {
      const id = document.getElementById('pe-id').value;
      const patch = {
        name: document.getElementById('pe-name').value.trim(),
        objective: document.getElementById('pe-objective').value.trim(),
        width: Number(document.getElementById('pe-width').value),
        height: Number(document.getElementById('pe-height').value),
        fps: Number(document.getElementById('pe-fps').value),
        totalDurationFrames: Number(document.getElementById('pe-frames').value)
      };
      const accent = document.getElementById('pe-accent').value.trim();
      const background = document.getElementById('pe-bg').value.trim();
      if (accent || background) patch.brandColors = { ...(accent ? { accent } : {}), ...(background ? { background } : {}) };
      const res = await api('PATCH', '/api/projects/' + encodeURIComponent(id), patch);
      peDialog.close();
      state.overview = await api('GET', '/api/overview');
      if (state.activeProjectId === id && res.project) {
        state.activeProject = res.project;
        if (!state.workbenchDirty) state.workbenchText = JSON.stringify(res.project, null, 2);
      }
      syncChrome(); render();
      toast(`Updated ${id}.`, 'ok');
    });
  });
  npForm.addEventListener('submit', e => {
    e.preventDefault();
    const submitBtn = npForm.querySelector('button[type="submit"]');
    const runCreate = async () => {
      const fd = new FormData(npForm);
      const created = await api('POST', '/api/projects', { id: String(fd.get('id') || '').trim(), name: String(fd.get('name') || '').trim(), templateId: String(fd.get('templateId') || 'blank') });
      npDialog.close(); npForm.reset(); state.overview = await api('GET', '/api/overview');
      await selectProject(created.id, false); state.view = 'studio'; state.drawerTab = 'preview'; syncChrome(); render(); toast(`Created ${created.id}.`, 'ok');
    };
    withBusy(submitBtn, runCreate);
  });
  unlockForm.addEventListener('submit', e => {
    e.preventDefault(); const t = unlockInput.value.trim(); if (!t) return;
    const remember = Boolean(document.getElementById('unlock-remember')?.checked);
    clearStoredBrowserToken();
    if (remember) localStorage.setItem(TOKEN_KEY, t);
    else sessionStorage.setItem(TOKEN_KEY, t);
    state.token = t; unlockInput.value = ''; unlockDialog.close(); bootstrap();
  });
  document.addEventListener('keydown', e => {
    const active = document.activeElement;
    const tag = (active?.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(active?.isContentEditable);
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'k') { e.preventDefault(); openPalette(); }
    else if (mod && key === ',') { e.preventDefault(); toggleSettings(); }
    else if (e.key === 'Escape' && state.view === 'settings' && !document.querySelector('dialog[open]')) { e.preventDefault(); closeSettings(); }
    else if (mod && key === 'n') { e.preventDefault(); runAction(() => createNewThread())(); }
    else if (mod && key === 'b') { e.preventDefault(); state.sidebarOpen = !state.sidebarOpen; syncChrome(); }
    else if (mod && key === 'p' && state.view === 'studio' && !e.shiftKey && !e.altKey) { e.preventDefault(); setDrawerTab(state.drawerTab ? null : 'preview'); }
    else if (key === 'n' && !typing && !e.repeat && !mod && !e.altKey && state.view === 'studio' && state.drawerTab === 'preview' && !document.querySelector('dialog[open]')) {
      e.preventDefault(); stopPlayback(); state.annotating = !state.annotating; render();
    }
    else if (e.code === 'Space' && !typing && !e.repeat && !mod && !e.altKey && state.view === 'studio' && state.drawerTab === 'preview' && !document.querySelector('dialog[open]')) {
      const interactive = ['button', 'a', 'summary', 'input', 'textarea', 'select'].includes(tag) || active?.getAttribute?.('role') === 'button';
      if (interactive) return;
      e.preventDefault(); togglePlayback();
    }
  });
  if (desktop?.onMenuAction) {
    desktop.onMenuAction(a => {
      runAction(async () => {
        if (a === 'command-palette') openPalette();
        else if (a === 'new-chat') await createNewThread();
        else if (a === 'new-project') openDialog(npDialog);
        else if (a === 'view-providers') openSettings('llm');
        else if (a === 'view-models') openSettings('models');
        else if (a === 'run-doctor') openSettings('engines');
      })();
    });
  }
  rqControl = mountRenderQueueButton({ api, getProjectId: () => state.activeProjectId || '', isUnlocked: () => Boolean(state.token), toast });
  mgControl = mountMcpGovernanceButton({ api, getProjectId: () => state.activeProjectId || '', isUnlocked: () => Boolean(state.token), toast });
  vsControl = mountVoiceStudioButton({ api, getProjectId: () => state.activeProjectId || '', isUnlocked: () => Boolean(state.token) });
  pwControl = mountProductionWorkspaceButton({ api, getProjectId: () => state.activeProjectId || '', isUnlocked: () => Boolean(state.token), toast });
  bootstrap();
})();
