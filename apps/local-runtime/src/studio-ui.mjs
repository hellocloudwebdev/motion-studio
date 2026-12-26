// Self-contained, offline-first Motion Studio frontend UI served by
// apps/local-runtime on GET /, /settings, and /models.
// Zero external CDN dependencies, zero embedded secrets, token stored strictly
// in sessionStorage, Operate-mode visual craft (flat charcoal studio surfaces,
// hairline borders, crisp inline SVG icons, high contrast >= 4.5:1, keyboard
// focus rings, tabular numerals, responsive sidebar layout).

export function renderStudioUiHtml({ initialView = 'overview' } = {}) {
  const safeView = ['overview', 'workbench', 'providers', 'models'].includes(initialView) ? initialView : 'overview';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Motion Studio</title>
<style>
  :root {
    --bg: #0e1116;
    --sidebar: #11161d;
    --surface: #151a22;
    --control: #1c232f;
    --line: #273140;
    --text: #eef2f6;
    --muted: #98a6b8;
    --accent: #38bdf8;
    --accent-ink: #061824;
    --ok: #22c55e;
    --warn: #f59e0b;
    --err: #ef4444;
    color-scheme: dark;
  }
  * { box-sizing: border-box; }
  ::selection { background: rgba(56,189,248,.28); color: var(--text); }
  ::-webkit-scrollbar { width: 10px; height: 10px; }
  ::-webkit-scrollbar-track { background: var(--bg); }
  ::-webkit-scrollbar-thumb { background: #2c3749; border-radius: 6px; border: 2px solid var(--bg); }
  body {
    margin: 0;
    font: 14px/1.5 'Segoe UI', system-ui, -apple-system, sans-serif;
    background: var(--bg);
    color: var(--text);
    -webkit-font-smoothing: antialiased;
    min-height: 100vh;
  }
  .app {
    display: grid;
    grid-template-columns: 232px 1fr;
    min-height: 100vh;
  }
  aside {
    background: var(--sidebar);
    border-right: 1px solid var(--line);
    padding: 20px 14px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 8px;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.015em;
  }
  .brand svg { color: var(--accent); flex-shrink: 0; }
  nav { display: flex; flex-direction: column; gap: 4px; }
  .nav-btn {
    width: 100%;
    justify-content: flex-start;
    background: transparent;
    border: 1px solid transparent;
    color: var(--muted);
    padding: 9px 10px;
    border-radius: 6px;
    font-weight: 500;
  }
  .nav-btn:hover { background: var(--surface); color: var(--text); border-color: transparent; }
  .nav-btn[aria-current="page"] {
    background: var(--surface);
    color: var(--text);
    border-color: var(--line);
  }
  .side-foot {
    margin-top: auto;
    padding: 12px 8px 0;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .main {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  header {
    padding: 18px 28px;
    border-bottom: 1px solid var(--line);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    background: var(--bg);
  }
  h1 { margin: 0; font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
  .auth-bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .content { padding: 24px 28px 56px; max-width: 1120px; width: 100%; }
  .lead { margin: 0 0 20px; color: var(--muted); max-width: 68ch; }
  .mono { font-family: ui-monospace, 'Cascadia Code', Consolas, monospace; font-size: 12px; }
  .num { font-variant-numeric: tabular-nums; }
  input, select, textarea, button {
    font: inherit;
    color: var(--text);
    background: var(--control);
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 8px 10px;
    transition: border-color 140ms ease, background-color 140ms ease;
  }
  textarea { resize: vertical; min-height: 220px; width: 100%; line-height: 1.45; }
  input:focus-visible, select:focus-visible, textarea:focus-visible, button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
    border-color: var(--accent);
  }
  button {
    cursor: pointer;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
  button:hover { background: #232c3b; border-color: #3a495f; }
  button.primary { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); font-weight: 600; }
  button.primary:hover { background: #60ccf9; }
  button.danger { color: #fca5a5; }
  button.danger:hover { background: rgba(239,68,68,.12); border-color: rgba(239,68,68,.4); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .banner {
    margin-bottom: 18px;
    padding: 10px 14px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--muted);
  }
  .banner.ok { border-color: rgba(34,197,94,.45); color: #bbf7d0; }
  .banner.err { border-color: rgba(239,68,68,.5); color: #fecaca; }
  .panel {
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    overflow: hidden;
  }
  .row {
    padding: 18px 20px;
    border-top: 1px solid var(--line);
  }
  .row:first-child { border-top: 0; }
  .row-head {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: flex-start;
    justify-content: space-between;
    margin-bottom: 12px;
  }
  .row-title { margin: 0; font-size: 15px; font-weight: 600; }
  .row-desc { margin: 3px 0 0; color: var(--muted); max-width: 68ch; }
  .badges { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    border-radius: 999px;
    border: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--warn); }
  .dot.ok { background: var(--ok); }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 12px;
  }
  .field { display: flex; flex-direction: column; gap: 5px; }
  .field label { font-size: 12px; color: var(--muted); display: flex; justify-content: space-between; gap: 8px; }
  .field input, .field select { width: 100%; }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px dashed #222b38;
  }
  .btn-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .check { display: inline-flex; align-items: center; gap: 8px; color: var(--text); cursor: pointer; }
  .check input { width: auto; accent-color: var(--accent); }
  .tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 16px; }
  .tab { background: transparent; color: var(--muted); border: 1px solid transparent; padding: 6px 12px; }
  .tab:hover { color: var(--text); background: var(--surface); }
  .tab[aria-pressed="true"] { color: var(--text); background: var(--surface); border-color: var(--line); }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 11px 16px; border-top: 1px solid var(--line); vertical-align: top; }
  th { border-top: 0; font-size: 12px; font-weight: 500; color: var(--muted); }
  .empty {
    padding: 40px 24px;
    border: 1px dashed var(--line);
    border-radius: 8px;
    text-align: center;
    color: var(--muted);
    background: var(--surface);
  }
  .output-pre {
    margin: 14px 0 0;
    padding: 14px;
    background: #0b0e13;
    border: 1px solid var(--line);
    border-radius: 6px;
    overflow: auto;
    max-height: 360px;
    color: #cbd5e1;
  }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  @media (max-width: 820px) {
    .app { grid-template-columns: 1fr; }
    aside { border-right: 0; border-bottom: 1px solid var(--line); padding: 14px; }
    nav { flex-direction: row; flex-wrap: wrap; }
    .nav-btn { width: auto; }
    .side-foot { display: none; }
    header, .content { padding-left: 16px; padding-right: 16px; }
  }
</style>
</head>
<body data-initial-view="${safeView}">
<div class="app">
  <aside>
    <div class="brand">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 9 15 12 10 15 10 9"/></svg>
      Motion Studio
    </div>
    <nav aria-label="Workspace">
      <button type="button" class="nav-btn" data-view="overview" aria-current="false">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
        Projects
      </button>
      <button type="button" class="nav-btn" data-view="workbench" aria-current="false">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
        IR Workbench
      </button>
      <button type="button" class="nav-btn" data-view="providers" aria-current="false">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        Providers &amp; Keys
      </button>
      <button type="button" class="nav-btn" data-view="models" aria-current="false">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
        Audio Models
      </button>
    </nav>
    <div class="side-foot">
      <span class="mono">127.0.0.1 loopback</span>
      <span id="backend-label" class="mono">Locked</span>
    </div>
  </aside>

  <div class="main">
    <header>
      <h1 id="view-title">Projects</h1>
      <form class="auth-bar" id="auth-form">
        <label for="runtime-token" class="mono" style="color:var(--muted)">Token</label>
        <input id="runtime-token" type="password" placeholder="MOTION_STUDIO_TOKEN" autocomplete="off" style="width:220px" />
        <button type="submit" class="primary">Unlock</button>
        <button type="button" id="lock-btn" hidden>Lock</button>
      </form>
    </header>
    <div class="content">
      <div id="status-banner" class="banner" role="status" aria-live="polite" hidden></div>
      <main id="content">
        <div class="empty">Enter your <span class="mono">MOTION_STUDIO_TOKEN</span> to unlock your local Motion Studio workspace, provider settings, and optional audio model manager.</div>
      </main>
    </div>
  </div>
</div>

<script>
(() => {
  const TOKEN_KEY = 'ms_runtime_token';
  const VIEW_TITLES = {
    overview: 'Projects',
    workbench: 'IR Workbench',
    providers: 'Providers & API Settings',
    models: 'Optional Audio & Music Models'
  };
  let activeView = document.body.dataset.initialView || 'overview';
  let providerGroup = 'all';
  let modelCategory = 'all';
  let cache = { overview: null, providers: null, models: null };
  let workbenchText = '';

  const authForm = document.getElementById('auth-form');
  const tokenInput = document.getElementById('runtime-token');
  const lockBtn = document.getElementById('lock-btn');
  const banner = document.getElementById('status-banner');
  const content = document.getElementById('content');
  const viewTitle = document.getElementById('view-title');
  const backendLabel = document.getElementById('backend-label');

  const getToken = () => sessionStorage.getItem(TOKEN_KEY) || '';
  function showBanner(msg, kind) {
    banner.hidden = false;
    banner.className = 'banner' + (kind ? ' ' + kind : '');
    banner.textContent = msg;
  }
  function clearBanner() { banner.hidden = true; }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected') node[k] = Boolean(v);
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

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: {
        'Authorization': 'Bearer ' + getToken(),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
    return data;
  }

  function syncNav() {
    viewTitle.textContent = VIEW_TITLES[activeView] || 'Motion Studio';
    for (const btn of document.querySelectorAll('.nav-btn')) {
      btn.setAttribute('aria-current', btn.dataset.view === activeView ? 'page' : 'false');
    }
  }

  async function refreshAll() {
    try {
      const [overview, providers, models] = await Promise.all([
        api('GET', '/api/overview'),
        api('GET', '/api/providers'),
        api('GET', '/api/models')
      ]);
      cache = { overview, providers, models };
      lockBtn.hidden = false;
      backendLabel.textContent = 'Vault: ' + (providers.secretBackend || 'local');
      clearBanner();
      renderView();
    } catch (error) {
      sessionStorage.removeItem(TOKEN_KEY);
      lockBtn.hidden = true;
      backendLabel.textContent = 'Locked';
      showBanner(error.message, 'err');
      content.replaceChildren(el('div', { class: 'empty', text: 'Authentication failed. Check MOTION_STUDIO_TOKEN and unlock again.' }));
    }
  }

  function renderView() {
    syncNav();
    if (!getToken() || !cache.overview) {
      content.replaceChildren(el('div', { class: 'empty', text: 'Enter your MOTION_STUDIO_TOKEN above to unlock your local studio.' }));
      return;
    }
    if (activeView === 'overview') return renderOverview();
    if (activeView === 'workbench') return renderWorkbench();
    if (activeView === 'providers') return renderProviders();
    if (activeView === 'models') return renderModels();
  }

  function renderOverview() {
    const ov = cache.overview;
    const projects = ov.projects || [];
    const lead = el('p', { class: 'lead', text: 'Runtime v' + (ov.version || '1.0.0-alpha.1') + ' on ' + ov.platform + ' (' + ov.node + '). Open any project in the IR Workbench to validate, route, or inspect QA.' });
    const panel = el('div', { class: 'panel' });
    if (!projects.length) {
      content.replaceChildren(lead, el('div', { class: 'empty', text: 'No project.json files found under projects/. Create a project via the CLI or MCP server.' }));
      return;
    }
    const table = el('table', {}, [
      el('thead', {}, el('tr', {}, [
        el('th', { text: 'Project' }),
        el('th', { text: 'Scenes' }),
        el('th', { text: 'Duration' }),
        el('th', { text: 'Delivery' }),
        el('th', { text: 'Action' })
      ])),
      el('tbody', {}, projects.map(p => el('tr', {}, [
        el('td', {}, [el('div', { style: 'font-weight:600', text: p.name || p.id }), el('div', { class: 'mono', style: 'color:var(--muted)', text: p.id })]),
        el('td', { class: 'num', text: String(p.sceneCount ?? 0) }),
        el('td', { class: 'num', text: p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—' }),
        el('td', {}, el('span', { class: 'badge' }, [el('span', { class: 'dot' + (p.deliveryStatus === 'accepted' ? ' ok' : '') }), p.deliveryStatus || 'not delivered'])),
        el('td', {}, el('button', { type: 'button', text: 'Inspect', onclick: async () => {
          try {
            const full = await api('GET', '/api/projects/' + encodeURIComponent(p.id));
            workbenchText = JSON.stringify(full.project, null, 2);
            activeView = 'workbench';
            renderView();
          } catch (err) { showBanner(err.message, 'err'); }
        }}))
      ])))
    ]);
    panel.appendChild(table);
    content.replaceChildren(lead, panel);
  }

  function renderWorkbench() {
    const lead = el('p', { class: 'lead', text: 'Paste or load a Canonical Video IR JSON document to run live schema validation, engine routing, or deterministic QA checks.' });
    const textarea = el('textarea', { class: 'mono', placeholder: '{ "schemaVersion": "1.0.0", "project": { ... }, "scenes": [ ... ] }', 'aria-label': 'Canonical Video IR JSON' });
    textarea.value = workbenchText || '{\\n  "project": { "id": "sample" }\\n}';
    textarea.addEventListener('input', () => { workbenchText = textarea.value; });
    const out = el('pre', { class: 'output-pre mono', hidden: true });
    const runCheck = async endpoint => {
      try {
        const project = JSON.parse(textarea.value);
        const result = await api('POST', endpoint, { project });
        out.hidden = false;
        out.textContent = JSON.stringify(result, null, 2);
        showBanner(endpoint + ' completed.', 'ok');
      } catch (err) {
        showBanner(err.message, 'err');
      }
    };
    const panel = el('div', { class: 'panel' }, el('div', { class: 'row' }, [
      textarea,
      el('div', { class: 'actions' }, [
        el('span', { class: 'mono', style: 'color:var(--muted)', text: 'Live loopback execution' }),
        el('div', { class: 'btn-row' }, [
          el('button', { type: 'button', text: 'Validate', onclick: () => runCheck('/api/validate') }),
          el('button', { type: 'button', text: 'Route Scenes', onclick: () => runCheck('/api/route') }),
          el('button', { type: 'button', class: 'primary', text: 'Run QA', onclick: () => runCheck('/api/qa') })
        ])
      ]),
      out
    ]));
    content.replaceChildren(lead, panel);
  }

  function renderProviders() {
    const slots = cache.providers?.slots || [];
    const lead = el('p', { class: 'lead', text: 'Configure built-in and custom endpoints for every AI and media capability. Keys are stored only in your local secret store and never returned to this page.' });
    const tabs = el('div', { class: 'tabs', role: 'toolbar', 'aria-label': 'Filter provider slots' },
      [['all', 'All (' + slots.length + ')'], ['ai', 'AI & Web Search'], ['images', 'Images'], ['video', 'Video'], ['audio', 'Audio & MCP']].map(([id, label]) =>
        el('button', { type: 'button', class: 'tab', 'aria-pressed': String(providerGroup === id), text: label, onclick: () => { providerGroup = id; renderProviders(); } })
      )
    );
    const visible = providerGroup === 'all' ? slots : slots.filter(s => s.group === providerGroup);
    const list = el('div', { class: 'panel' }, visible.map(buildProviderRow));
    content.replaceChildren(lead, tabs, list);
  }

  function buildProviderRow(slot) {
    const section = el('section', { class: 'row', 'data-slot': slot.id });
    section.appendChild(el('div', { class: 'row-head' }, [
      el('div', {}, [
        el('h2', { class: 'row-title', text: slot.label }),
        el('p', { class: 'row-desc', text: slot.description })
      ]),
      el('div', { class: 'badges' }, [
        el('span', { class: 'badge' }, [el('span', { class: 'dot' + (slot.hasApiKey ? ' ok' : '') }), 'API key: ' + (slot.hasApiKey ? slot.apiKeySource : 'unset')]),
        el('span', { class: 'badge' }, [el('span', { class: 'dot' + (slot.hasAuthToken ? ' ok' : '') }), 'Bearer: ' + (slot.hasAuthToken ? slot.authTokenSource : 'unset')])
      ])
    ]));

    const providerSel = el('select', {}, slot.providers.map(p => el('option', { value: p, selected: p === slot.provider, text: p })));
    const authSel = el('select', {}, ['auto', 'api-key', 'bearer', 'none'].map(m => el('option', { value: m, selected: m === slot.authMode, text: m })));
    const baseInput = el('input', { type: 'url', class: 'mono', value: slot.baseUrl || '', placeholder: 'https://...' });
    const modelInput = el('input', { type: 'text', class: 'mono', value: slot.model || '', placeholder: 'model identifier (optional)' });
    const apiKeyInput = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasApiKey ? 'Stored — enter to replace' : 'Enter ' + slot.apiKeySecretName });
    const tokenInputField = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasAuthToken ? 'Stored — enter to replace' : 'Enter ' + slot.authTokenSecretName });

    const grid = el('div', { class: 'grid' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Provider' }), providerSel]),
      el('div', { class: 'field' }, [el('label', { text: 'Auth mode' }), authSel]),
      el('div', { class: 'field' }, [el('label', { text: 'Base URL (HTTPS or loopback)' }), baseInput]),
      el('div', { class: 'field' }, [el('label', { text: 'Model' }), modelInput]),
      el('div', { class: 'field' }, [el('label', {}, ['API Key', el('span', { class: 'mono', text: slot.apiKeySecretName })]), apiKeyInput]),
      el('div', { class: 'field' }, [el('label', {}, ['Auth / Bearer Token', el('span', { class: 'mono', text: slot.authTokenSecretName })]), tokenInputField])
    ]);

    let transportSel, mcpUrlInput, mcpToolInput, voiceInput, enabledInput;
    if (slot.supportsTransport) {
      transportSel = el('select', {}, ['api', 'mcp'].map(t => el('option', { value: t, selected: t === slot.transport, text: t })));
      mcpUrlInput = el('input', { type: 'url', class: 'mono', value: slot.mcpUrl || '', placeholder: 'https://mcp.example.com/mcp' });
      mcpToolInput = el('input', { type: 'text', class: 'mono', value: slot.mcpTool || 'text_to_speech' });
      grid.appendChild(el('div', { class: 'field' }, [el('label', { text: 'Transport' }), transportSel]));
      grid.appendChild(el('div', { class: 'field' }, [el('label', { text: 'MCP URL' }), mcpUrlInput]));
      grid.appendChild(el('div', { class: 'field' }, [el('label', { text: 'MCP Tool Name' }), mcpToolInput]));
    }
    if (slot.supportsVoice) {
      voiceInput = el('input', { type: 'text', class: 'mono', value: slot.voiceId || '', placeholder: 'Optional voice ID (server default if empty)' });
      grid.appendChild(el('div', { class: 'field' }, [el('label', { text: 'Default Voice ID' }), voiceInput]));
    }
    section.appendChild(grid);
    if (slot.supportsOptIn) enabledInput = el('input', { type: 'checkbox', checked: Boolean(slot.enabled) });

    const saveBtn = el('button', { type: 'button', class: 'primary', text: 'Save', onclick: async () => {
      saveBtn.disabled = true;
      try {
        const patch = { provider: providerSel.value, authMode: authSel.value, baseUrl: baseInput.value.trim(), model: modelInput.value.trim() };
        if (slot.supportsOptIn) patch.enabled = enabledInput.checked;
        if (slot.supportsTransport) { patch.transport = transportSel.value; patch.mcpUrl = mcpUrlInput.value.trim(); patch.mcpTool = mcpToolInput.value.trim(); }
        if (slot.supportsVoice) patch.voiceId = voiceInput.value.trim();
        if (apiKeyInput.value.trim()) patch.apiKey = apiKeyInput.value.trim();
        if (tokenInputField.value.trim()) patch.authToken = tokenInputField.value.trim();
        cache.providers = await api('PUT', '/api/providers', { slots: { [slot.id]: patch } });
        renderProviders();
        showBanner('Saved ' + slot.label + '.', 'ok');
      } catch (err) { showBanner(slot.label + ': ' + err.message, 'err'); saveBtn.disabled = false; }
    }});

    const hasVaultSecret = (slot.apiKeySource && slot.apiKeySource !== 'env') || (slot.authTokenSource && slot.authTokenSource !== 'env');
    const clearBtn = el('button', { type: 'button', class: 'danger', text: 'Clear stored secrets', disabled: !hasVaultSecret, onclick: async () => {
      try {
        cache.providers = await api('DELETE', '/api/providers/' + encodeURIComponent(slot.id) + '/secret?kind=all');
        renderProviders();
        showBanner('Cleared stored secrets for ' + slot.label + '.', 'ok');
      } catch (err) { showBanner(err.message, 'err'); }
    }});

    section.appendChild(el('div', { class: 'actions' }, [
      slot.supportsOptIn ? el('label', { class: 'check' }, [enabledInput, 'Enable external calls (opt-in)']) : el('span', { class: 'mono', style: 'color:var(--muted)', text: 'Configured via local secret store / env' }),
      el('div', { class: 'btn-row' }, [clearBtn, saveBtn])
    ]));
    return section;
  }

  function renderModels() {
    const models = cache.models?.models || [];
    const lead = el('p', { class: 'lead', text: 'No large voice or music models are installed by default. Pick only the model that matches your hardware and license needs, or register your own direct HTTPS download URL.' });
    const tabs = el('div', { class: 'tabs', role: 'toolbar', 'aria-label': 'Filter audio models' },
      [['all', 'All (' + models.length + ')'], ['music', 'Music'], ['sfx', 'SFX & Ambience'], ['voice', 'Optional Voice']].map(([id, label]) =>
        el('button', { type: 'button', class: 'tab', 'aria-pressed': String(modelCategory === id), text: label, onclick: () => { modelCategory = id; renderModels(); } })
      )
    );
    const visible = modelCategory === 'all' ? models : models.filter(m => m.category === modelCategory);
    const list = el('div', { class: 'panel' }, visible.map(buildModelRow));

    const idIn = el('input', { type: 'text', class: 'mono', placeholder: 'my-music-model' });
    const nameIn = el('input', { type: 'text', placeholder: 'My Music Model' });
    const catIn = el('select', {}, ['music', 'sfx', 'voice'].map(c => el('option', { value: c, text: c })));
    const urlIn = el('input', { type: 'url', class: 'mono', placeholder: 'https://.../model.safetensors' });
    const usageIn = el('input', { type: 'text', placeholder: 'Short instrumental beds' });
    const licIn = el('input', { type: 'text', placeholder: 'Apache-2.0 / custom license' });
    const addForm = el('div', { class: 'panel', style: 'margin-top:20px' }, el('div', { class: 'row' }, [
      el('h2', { class: 'row-title', style: 'margin-bottom:12px', text: 'Add custom model download' }),
      el('div', { class: 'grid' }, [
        el('div', { class: 'field' }, [el('label', { text: 'Model ID' }), idIn]),
        el('div', { class: 'field' }, [el('label', { text: 'Display name' }), nameIn]),
        el('div', { class: 'field' }, [el('label', { text: 'Category' }), catIn]),
        el('div', { class: 'field' }, [el('label', { text: 'Direct HTTPS URL' }), urlIn]),
        el('div', { class: 'field' }, [el('label', { text: 'Usage fit' }), usageIn]),
        el('div', { class: 'field' }, [el('label', { text: 'License note' }), licIn])
      ]),
      el('div', { class: 'actions' }, [
        el('span', { class: 'mono', style: 'color:var(--muted)', text: 'Downloads save to ' + (cache.models?.modelsDir || '~/.motion-studio-models') }),
        el('button', { type: 'button', class: 'primary', text: 'Add Model', onclick: async () => {
          try {
            cache.models = await api('POST', '/api/models', { id: idIn.value.trim(), name: nameIn.value.trim(), category: catIn.value, downloadUrl: urlIn.value.trim(), usage: usageIn.value.trim(), license: licIn.value.trim() });
            renderModels();
            showBanner('Added custom model "' + idIn.value.trim() + '".', 'ok');
          } catch (err) { showBanner(err.message, 'err'); }
        }})
      ])
    ]));
    content.replaceChildren(lead, tabs, list, addForm);
  }

  function buildModelRow(m) {
    const directInput = m.downloadKind === 'external-repo'
      ? el('input', { type: 'url', class: 'mono', placeholder: 'Optional direct HTTPS file URL to download', style: 'max-width:340px' })
      : null;
    const dlBtn = m.downloadKind !== 'builtin' && !m.installed
      ? el('button', { type: 'button', class: 'primary', text: 'Download', onclick: async () => {
          dlBtn.disabled = true;
          try {
            await api('POST', '/api/models/' + encodeURIComponent(m.id) + '/download', directInput && directInput.value.trim() ? { downloadUrl: directInput.value.trim() } : {});
            cache.models = await api('GET', '/api/models');
            renderModels();
            showBanner('Downloaded ' + m.name + '.', 'ok');
          } catch (err) { showBanner(err.message, 'err'); dlBtn.disabled = false; }
        }})
      : null;
    const rmBtn = m.downloadKind !== 'builtin' && (m.installed || !m.builtin)
      ? el('button', { type: 'button', class: 'danger', text: m.installed ? 'Remove' : 'Delete entry', onclick: async () => {
          try {
            cache.models = await api('DELETE', '/api/models/' + encodeURIComponent(m.id) + (!m.builtin ? '?entry=true' : ''));
            renderModels();
            showBanner('Removed ' + m.name + '.', 'ok');
          } catch (err) { showBanner(err.message, 'err'); }
        }})
      : null;

    return el('section', { class: 'row', 'data-model': m.id }, [
      el('div', { class: 'row-head' }, [
        el('div', {}, [
          el('h2', { class: 'row-title', text: m.name }),
          el('p', { class: 'row-desc', text: m.usage })
        ]),
        el('div', { class: 'badges' }, [
          el('span', { class: 'badge', text: m.category }),
          el('span', { class: 'badge', text: m.sizeLabel }),
          el('span', { class: 'badge' }, [el('span', { class: 'dot' + (m.installed ? ' ok' : '') }), m.installed ? 'Installed' : 'Not installed'])
        ])
      ]),
      el('div', { style: 'display:flex;flex-wrap:wrap;gap:16px;font-size:12px;color:var(--muted)' }, [
        el('span', { text: 'Hardware: ' + m.vramHint }),
        el('span', { text: 'License: ' + m.license }),
        m.sourceUrl ? el('a', { href: m.sourceUrl, target: '_blank', rel: 'noreferrer', text: 'Source model card' }) : null
      ]),
      (dlBtn || rmBtn || directInput) ? el('div', { class: 'actions' }, [
        directInput || el('span', { class: 'mono', style: 'color:var(--muted)', text: m.sha256 ? 'sha256: ' + m.sha256.slice(0, 16) + '...' : (m.downloadKind === 'filmcraft-tts' ? 'Optional FilmCraft package' : 'Opt-in download') }),
        el('div', { class: 'btn-row' }, [rmBtn, dlBtn])
      ]) : null
    ]);
  }

  authForm.addEventListener('submit', e => {
    e.preventDefault();
    const val = tokenInput.value.trim();
    if (!val) { showBanner('Enter your MOTION_STUDIO_TOKEN first.', 'err'); return; }
    sessionStorage.setItem(TOKEN_KEY, val);
    tokenInput.value = '';
    refreshAll();
  });

  lockBtn.addEventListener('click', () => {
    sessionStorage.removeItem(TOKEN_KEY);
    cache = { overview: null, providers: null, models: null };
    lockBtn.hidden = true;
    backendLabel.textContent = 'Locked';
    renderView();
    showBanner('Session locked.', '');
  });

  for (const btn of document.querySelectorAll('.nav-btn')) {
    btn.addEventListener('click', () => { activeView = btn.dataset.view; renderView(); });
  }

  syncNav();
  if (getToken()) refreshAll();
})();
</script>
</body>
</html>
`;
}
