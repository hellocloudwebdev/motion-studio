// Self-contained, offline-first loopback Provider Settings UI served by
// apps/local-runtime on GET / and GET /settings. Contains zero secrets, zero
// external fonts/CDNs, and stores the operator bearer token in sessionStorage
// only. Follows Operate-mode design hygiene (high contrast, semantic HTML,
// keyboard focus rings, hairline borders, crisp inline SVG icons).

export function renderProvidersUiHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Motion Studio — Provider Settings</title>
<style>
  :root {
    --bg: #0e1116;
    --surface: #151a22;
    --control: #1c232f;
    --line: #283242;
    --text: #eef2f6;
    --muted: #98a6b8;
    --accent: #38bdf8;
    --accent-ink: #071926;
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
  }
  .shell {
    max-width: 1080px;
    margin: 0 auto;
    padding: 32px 24px 64px;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    align-items: flex-end;
    justify-content: space-between;
    padding-bottom: 20px;
    border-bottom: 1px solid var(--line);
  }
  h1 {
    margin: 0;
    font-size: 24px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .subtitle {
    margin: 6px 0 0;
    color: var(--muted);
    max-width: 65ch;
  }
  .auth-bar {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .mono { font-family: ui-monospace, 'Cascadia Code', Consolas, monospace; font-size: 12px; }
  input, select, button {
    font: inherit;
    color: var(--text);
    background: var(--control);
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 8px 10px;
    transition: border-color 140ms ease, background-color 140ms ease;
  }
  input:focus-visible, select:focus-visible, button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
    border-color: var(--accent);
  }
  button {
    cursor: pointer;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  button:hover { background: #232c3b; border-color: #3a495f; }
  button.primary {
    background: var(--accent);
    color: var(--accent-ink);
    border-color: var(--accent);
    font-weight: 600;
  }
  button.primary:hover { background: #60ccf9; }
  button.danger { color: #fca5a5; }
  button.danger:hover { background: rgba(239,68,68,.12); border-color: rgba(239,68,68,.4); }
  button:disabled { opacity: 0.55; cursor: not-allowed; }
  .tabs {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin: 20px 0 18px;
  }
  .tab {
    background: transparent;
    color: var(--muted);
    border: 1px solid transparent;
    padding: 6px 12px;
    border-radius: 6px;
  }
  .tab:hover { color: var(--text); background: var(--surface); }
  .tab[aria-pressed="true"] {
    color: var(--text);
    background: var(--surface);
    border-color: var(--line);
  }
  .banner {
    margin: 16px 0 0;
    padding: 10px 14px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--muted);
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .banner.ok { border-color: rgba(34,197,94,.45); color: #bbf7d0; }
  .banner.err { border-color: rgba(239,68,68,.5); color: #fecaca; }
  .slot-list {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    overflow: hidden;
  }
  .slot {
    padding: 20px;
    border-top: 1px solid var(--line);
  }
  .slot:first-child { border-top: 0; }
  .slot-head {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: flex-start;
    justify-content: space-between;
    margin-bottom: 14px;
  }
  .slot-title { margin: 0; font-size: 16px; font-weight: 600; }
  .slot-desc { margin: 3px 0 0; color: var(--muted); max-width: 65ch; }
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
  .field.wide { grid-column: 1 / -1; }
  .field label {
    font-size: 12px;
    color: var(--muted);
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }
  .field input, .field select { width: 100%; }
  .slot-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px dashed #222b38;
  }
  .check { display: inline-flex; align-items: center; gap: 8px; color: var(--text); cursor: pointer; }
  .check input { width: auto; accent-color: var(--accent); }
  .btn-row { display: flex; gap: 8px; flex-wrap: wrap; }
  .empty {
    padding: 40px 24px;
    border: 1px dashed var(--line);
    border-radius: 8px;
    text-align: center;
    color: var(--muted);
    background: var(--surface);
  }
  footer {
    margin-top: 24px;
    color: var(--muted);
    font-size: 12px;
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
</head>
<body>
<div class="shell">
  <header>
    <div>
      <h1>Provider Settings</h1>
      <p class="subtitle">Configure built-in and custom endpoints for AI planning, image and video generation/search, audio narration (API or MCP), and web research. Keys are stored only in your local secret store and never echoed back.</p>
    </div>
    <form class="auth-bar" id="auth-form">
      <label for="runtime-token" class="mono" style="color:var(--muted)">Token</label>
      <input id="runtime-token" type="password" placeholder="MOTION_STUDIO_TOKEN" autocomplete="off" style="width:220px" />
      <button type="submit" class="primary">Unlock</button>
      <button type="button" id="lock-btn" hidden>Lock</button>
    </form>
  </header>

  <div id="status-banner" class="banner" role="status" aria-live="polite" hidden></div>

  <div class="tabs" id="group-tabs" role="toolbar" aria-label="Filter provider categories" hidden>
    <button type="button" class="tab" data-group="all" aria-pressed="true">All (7)</button>
    <button type="button" class="tab" data-group="ai" aria-pressed="false">AI &amp; Web Search</button>
    <button type="button" class="tab" data-group="images" aria-pressed="false">Images</button>
    <button type="button" class="tab" data-group="video" aria-pressed="false">Video</button>
    <button type="button" class="tab" data-group="audio" aria-pressed="false">Audio &amp; MCP</button>
  </div>

  <main id="content">
    <div class="empty">Enter your <span class="mono">MOTION_STUDIO_TOKEN</span> to load and edit local provider settings over loopback (<span class="mono">127.0.0.1</span>).</div>
  </main>

  <footer>
    <span>Bound strictly to loopback (<span class="mono">127.0.0.1</span>). Token lives in session memory only.</span>
    <span id="backend-label" class="mono"></span>
  </footer>
</div>

<script>
(() => {
  const TOKEN_KEY = 'ms_runtime_token';
  let activeGroup = 'all';
  let currentSlots = [];

  const authForm = document.getElementById('auth-form');
  const tokenInput = document.getElementById('runtime-token');
  const lockBtn = document.getElementById('lock-btn');
  const banner = document.getElementById('status-banner');
  const tabs = document.getElementById('group-tabs');
  const content = document.getElementById('content');
  const backendLabel = document.getElementById('backend-label');

  function getToken() { return sessionStorage.getItem(TOKEN_KEY) || ''; }
  function showBanner(msg, kind) {
    banner.hidden = false;
    banner.className = 'banner' + (kind ? ' ' + kind : '');
    banner.textContent = msg;
  }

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
      if (child) node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: {
        'Authorization': 'Bearer ' + getToken(),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
    return data;
  }

  async function loadProviders() {
    try {
      const data = await api('GET', '/api/providers');
      currentSlots = data.slots || [];
      backendLabel.textContent = 'Secret store: ' + (data.secretBackend || 'local');
      tabs.hidden = false;
      lockBtn.hidden = false;
      renderSlots();
      showBanner('Connected. Loaded ' + currentSlots.length + ' provider slots.', 'ok');
    } catch (error) {
      sessionStorage.removeItem(TOKEN_KEY);
      tabs.hidden = true;
      lockBtn.hidden = true;
      showBanner(error.message, 'err');
      content.replaceChildren(el('div', { class: 'empty', text: 'Authentication failed. Check MOTION_STUDIO_TOKEN and try again.' }));
    }
  }

  function renderSlots() {
    const visible = activeGroup === 'all' ? currentSlots : currentSlots.filter(s => s.group === activeGroup);
    if (!visible.length) {
      content.replaceChildren(el('div', { class: 'empty', text: 'No provider slots in this category.' }));
      return;
    }
    const list = el('div', { class: 'slot-list' });
    for (const slot of visible) list.appendChild(buildSlotRow(slot));
    content.replaceChildren(list);
  }

  function buildSlotRow(slot) {
    const section = el('section', { class: 'slot', 'data-slot': slot.id });
    const hasCred = slot.hasApiKey || slot.hasAuthToken || slot.authMode === 'none';
    const badges = el('div', { class: 'badges' }, [
      el('span', { class: 'badge' }, [
        el('span', { class: 'dot' + (slot.hasApiKey ? ' ok' : '') }),
        'API key: ' + (slot.hasApiKey ? slot.apiKeySource : 'unset')
      ]),
      el('span', { class: 'badge' }, [
        el('span', { class: 'dot' + (slot.hasAuthToken ? ' ok' : '') }),
        'Bearer: ' + (slot.hasAuthToken ? slot.authTokenSource : 'unset')
      ])
    ]);
    section.appendChild(el('div', { class: 'slot-head' }, [
      el('div', {}, [
        el('h2', { class: 'slot-title', text: slot.label }),
        el('p', { class: 'slot-desc', text: slot.description })
      ]),
      badges
    ]));

    const providerSel = el('select', { 'aria-label': slot.label + ' provider' },
      slot.providers.map(p => el('option', { value: p, selected: p === slot.provider, text: p }))
    );
    const authSel = el('select', { 'aria-label': slot.label + ' auth mode' },
      ['auto', 'api-key', 'bearer', 'none'].map(m => el('option', { value: m, selected: m === slot.authMode, text: m }))
    );
    const baseInput = el('input', { type: 'url', class: 'mono', value: slot.baseUrl || '', placeholder: 'https://...' });
    const modelInput = el('input', { type: 'text', class: 'mono', value: slot.model || '', placeholder: 'model identifier (optional)' });
    const apiKeyInput = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasApiKey ? 'Stored — enter to replace' : 'Enter API key (' + slot.apiKeySecretName + ')' });
    const tokenInputField = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasAuthToken ? 'Stored — enter to replace' : 'Enter bearer token (' + slot.authTokenSecretName + ')' });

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
      transportSel = el('select', { 'aria-label': slot.label + ' transport' },
        ['api', 'mcp'].map(t => el('option', { value: t, selected: t === slot.transport, text: t }))
      );
      mcpUrlInput = el('input', { type: 'url', class: 'mono', value: slot.mcpUrl || '', placeholder: 'https://mcp.example.com/mcp' });
      mcpToolInput = el('input', { type: 'text', class: 'mono', value: slot.mcpTool || 'text_to_speech', placeholder: 'text_to_speech' });
      grid.appendChild(el('div', { class: 'field' }, [el('label', { text: 'Transport' }), transportSel]));
      grid.appendChild(el('div', { class: 'field' }, [el('label', { text: 'MCP URL (when transport = mcp)' }), mcpUrlInput]));
      grid.appendChild(el('div', { class: 'field' }, [el('label', { text: 'MCP Tool Name' }), mcpToolInput]));
    }
    if (slot.supportsVoice) {
      voiceInput = el('input', { type: 'text', class: 'mono', value: slot.voiceId || '', placeholder: 'Optional voice ID (server default if empty)' });
      grid.appendChild(el('div', { class: 'field' }, [el('label', { text: 'Default Voice ID' }), voiceInput]));
    }
    section.appendChild(grid);

    if (slot.supportsOptIn) {
      enabledInput = el('input', { type: 'checkbox', checked: Boolean(slot.enabled) });
    }
    const saveBtn = el('button', { type: 'button', class: 'primary', text: 'Save' });
    const clearBtn = el('button', { type: 'button', class: 'danger', text: 'Clear stored secrets', disabled: !(slot.apiKeySource && slot.apiKeySource !== 'env') && !(slot.authTokenSource && slot.authTokenSource !== 'env') });

    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      try {
        const patch = {
          provider: providerSel.value,
          authMode: authSel.value,
          baseUrl: baseInput.value.trim(),
          model: modelInput.value.trim()
        };
        if (slot.supportsOptIn) patch.enabled = enabledInput.checked;
        if (slot.supportsTransport) {
          patch.transport = transportSel.value;
          patch.mcpUrl = mcpUrlInput.value.trim();
          patch.mcpTool = mcpToolInput.value.trim();
        }
        if (slot.supportsVoice) patch.voiceId = voiceInput.value.trim();
        if (apiKeyInput.value.trim()) patch.apiKey = apiKeyInput.value.trim();
        if (tokenInputField.value.trim()) patch.authToken = tokenInputField.value.trim();
        const updated = await api('PUT', '/api/providers', { slots: { [slot.id]: patch } });
        currentSlots = updated.slots || [];
        renderSlots();
        showBanner('Saved ' + slot.label + ' settings.', 'ok');
      } catch (error) {
        showBanner(slot.label + ': ' + error.message, 'err');
        saveBtn.disabled = false;
      }
    });

    clearBtn.addEventListener('click', async () => {
      clearBtn.disabled = true;
      try {
        const updated = await api('DELETE', '/api/providers/' + encodeURIComponent(slot.id) + '/secret?kind=all');
        currentSlots = updated.slots || [];
        renderSlots();
        showBanner('Cleared stored secrets for ' + slot.label + '.', 'ok');
      } catch (error) {
        showBanner(slot.label + ': ' + error.message, 'err');
        clearBtn.disabled = false;
      }
    });

    const left = slot.supportsOptIn
      ? el('label', { class: 'check' }, [enabledInput, 'Enable external calls (opt-in)'])
      : el('span', { class: 'mono', style: 'color:var(--muted)', text: hasCred ? 'Ready' : 'Credentials required before calling' });

    section.appendChild(el('div', { class: 'slot-actions' }, [left, el('div', { class: 'btn-row' }, [clearBtn, saveBtn])]));
    return section;
  }

  authForm.addEventListener('submit', e => {
    e.preventDefault();
    const val = tokenInput.value.trim();
    if (!val) { showBanner('Enter your MOTION_STUDIO_TOKEN first.', 'err'); return; }
    sessionStorage.setItem(TOKEN_KEY, val);
    tokenInput.value = '';
    loadProviders();
  });

  lockBtn.addEventListener('click', () => {
    sessionStorage.removeItem(TOKEN_KEY);
    currentSlots = [];
    tabs.hidden = true;
    lockBtn.hidden = true;
    backendLabel.textContent = '';
    content.replaceChildren(el('div', { class: 'empty', text: 'Locked. Enter MOTION_STUDIO_TOKEN to access provider settings.' }));
    showBanner('Session token cleared.', '');
  });

  tabs.addEventListener('click', e => {
    const btn = e.target.closest('button[data-group]');
    if (!btn) return;
    activeGroup = btn.getAttribute('data-group');
    for (const tab of tabs.querySelectorAll('button[data-group]')) {
      tab.setAttribute('aria-pressed', String(tab === btn));
    }
    renderSlots();
  });

  if (getToken()) loadProviders();
})();
</script>
</body>
</html>
`;
}
