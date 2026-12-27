// Motion Studio unified desktop & loopback app client.
// Zero external dependencies, zero innerHTML on untrusted content, strict
// IME-safe Enter handling, native <dialog> + Range slider scrubbing, and
// transparent desktop auto-auth via window.motionStudioDesktop preload bridge.

(() => {
  const TOKEN_KEY = 'ms_runtime_token';
  const desktop = window.motionStudioDesktop || null;
  if (desktop) {
    document.body.classList.add('desktop', desktop.platform === 'darwin' ? 'desktop-mac' : 'desktop-win');
  }

  // Fallback for browsers without <dialog closedby="any">
  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', e => { pressedOutside = outside(e, dialog); });
      dialog.addEventListener('pointerup', e => { if (pressedOutside && outside(e, dialog)) dialog.close(); });
    }
  }

  const state = {
    token: desktop ? '' : (sessionStorage.getItem(TOKEN_KEY) || ''),
    view: document.body.dataset.initialView || 'studio',
    inspectorOpen: true,
    inspectorTab: 'preview',
    providerGroup: 'all',
    modelCategory: 'all',
    overview: null,
    doctor: null,
    templates: [],
    providers: null,
    models: null,
    llmModels: [],
    commands: [],
    sessions: [],
    activeSessionId: null,
    activeSession: null,
    activeProjectId: null,
    activeProject: null,
    activeArtifacts: [],
    activeQa: null,
    selectedSceneIdx: 0,
    selectedMediaRel: null,
    workbenchText: '',
    workbenchResult: '',
    streaming: false,
    streamText: '',
    streamReasoning: '',
    streamTools: [],
    slashOpen: false,
    slashMatches: [],
    slashIdx: 0
  };

  const root = document.getElementById('workspace-root');
  const banner = document.getElementById('status-banner');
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

  function svgIcon(paths, size = 14) {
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

  const ICONS = {
    plus: ['M12 5v14', 'M5 12h14'],
    trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6'],
    fork: ['M6 3v12', 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M18 9a9 9 0 0 1-9 9'],
    play: ['M6 4l14 8-14 8V4z'],
    stop: ['M6 6h12v12H6z'],
    folder: ['M3 7h5l2 2h11v10H3z'],
    shield: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z'],
    send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z']
  };

  let bannerTimer = null;
  function showBanner(message, kind = '') {
    clearTimeout(bannerTimer);
    banner.hidden = false;
    banner.className = 'toast-banner' + (kind ? ' ' + kind : '');
    banner.replaceChildren(
      el('span', { text: message }),
      el('button', { type: 'button', class: 'ghost-btn small', text: 'Dismiss', onclick: () => { banner.hidden = true; } })
    );
    if (kind === 'ok') bannerTimer = setTimeout(() => { banner.hidden = true; }, 4500);
  }

  function formatBytes(n) {
    if (!Number.isFinite(n)) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function formatTimecode(frame, fpsNum = 30, fpsDen = 1) {
    const secs = Math.max(0, (Number(frame) || 0) * fpsDen / (fpsNum || 30));
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    const f = Math.round((Number(frame) || 0) % (fpsNum || 30));
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
  }

  function appendInlineMarkdown(parent, line) {
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let match;
    while ((match = tokenRe.exec(line)) !== null) {
      if (match.index > last) parent.appendChild(document.createTextNode(line.slice(last, match.index)));
      const tok = match[0];
      if (tok.startsWith('**')) parent.appendChild(el('strong', { text: tok.slice(2, -2) }));
      else parent.appendChild(el('code', { text: tok.slice(1, -1) }));
      last = tokenRe.lastIndex;
    }
    if (last < line.length) parent.appendChild(document.createTextNode(line.slice(last)));
  }

  function renderSafeMarkdown(text) {
    const frag = document.createDocumentFragment();
    const lines = String(text || '').split(/\r?\n/);
    let inFence = false;
    let fenceBuf = [];
    let listEl = null;

    const flushList = () => {
      if (listEl) { frag.appendChild(listEl); listEl = null; }
    };

    for (const line of lines) {
      if (line.trim().startsWith('```')) {
        flushList();
        if (inFence) {
          frag.appendChild(el('pre', {}, el('code', { text: fenceBuf.join('\n') })));
          fenceBuf = [];
          inFence = false;
        } else {
          inFence = true;
        }
        continue;
      }
      if (inFence) { fenceBuf.push(line); continue; }
      const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
      if (bullet) {
        if (!listEl) listEl = el('ul');
        const li = el('li');
        appendInlineMarkdown(li, bullet[1]);
        listEl.appendChild(li);
        continue;
      }
      flushList();
      if (!line.trim()) continue;
      const p = el('p');
      appendInlineMarkdown(p, line);
      frag.appendChild(p);
    }
    if (inFence && fenceBuf.length) frag.appendChild(el('pre', {}, el('code', { text: fenceBuf.join('\n') })));
    flushList();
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

  function syncChrome() {
    for (const tab of document.querySelectorAll('.nav-tab')) {
      tab.setAttribute('aria-current', tab.dataset.view === state.view ? 'page' : 'false');
    }
    const projects = state.overview?.projects || [];
    projectSelect.replaceChildren(
      el('option', { value: '', text: 'No project' }),
      ...projects.map(p => el('option', { value: p.id, text: `${p.name || p.id}`, selected: p.id === state.activeProjectId }))
    );
    const llm = state.providers?.slots?.find(s => s.id === 'llm');
    vaultStatus.textContent = 'Vault: ' + (state.providers?.secretBackend || 'locked');
    modelStatus.textContent = llm ? `${llm.provider} / ${state.activeSession?.model || llm.model || 'unset'}` : 'Model: —';
    const usage = state.activeSession?.usage;
    usageStatus.textContent = usage ? `Tokens: ${(usage.inputTokens || 0) + (usage.outputTokens || 0)}` : 'Tokens: 0';
    versionStatus.textContent = 'v' + (state.overview?.version || '1.0.0-alpha.1');
    if (state.doctor) {
      const avail = (state.doctor.checks || []).filter(c => c.available).length;
      const missing = (state.doctor.missing || []).length;
      engineStatus.textContent = missing ? `Engines: ${avail} ok, ${missing} missing` : `Engines: ${avail} ready`;
    }
  }

  async function bootstrap() {
    try {
      if (desktop && typeof desktop.getRuntimeConnection === 'function') {
        const info = await desktop.getRuntimeConnection();
        state.token = info.token;
      }
      if (!state.token) {
        connDot.className = 'status-dot';
        connLabel.textContent = 'Locked';
        authStatusBtn.hidden = false;
        if (!unlockDialog.open) unlockDialog.showModal();
        render();
        return;
      }

      // Establish HttpOnly media cookie so <video>/<img> stream smoothly with HTTP Range.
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
      connDot.className = 'status-dot ok';
      connLabel.textContent = 'Ready';
      authStatusBtn.hidden = true;

      npTemplate.replaceChildren(
        el('option', { value: 'blank', text: 'Blank Canvas (1920×1080)' }),
        ...state.templates.map(t => el('option', { value: t.id, text: `${t.name} (${t.width}×${t.height}, ${t.sceneCount} scenes)` }))
      );

      if (!state.activeSessionId && state.sessions.length) {
        await selectSession(state.sessions[0].id, false);
      }
      if (!state.activeProjectId && overview.projects?.length) {
        await selectProject(overview.projects[0].id, false);
      }

      syncChrome();
      render();

      // Background non-blocking fetches for doctor & live provider models
      api('GET', '/api/doctor').then(d => { state.doctor = d; syncChrome(); }).catch(() => {});
      refreshLlmModels();
    } catch (err) {
      connDot.className = 'status-dot err';
      connLabel.textContent = 'Auth error';
      if (!desktop) {
        sessionStorage.removeItem(TOKEN_KEY);
        state.token = '';
        authStatusBtn.hidden = false;
        if (!unlockDialog.open) unlockDialog.showModal();
      }
      showBanner(err.message, 'err');
      render();
    }
  }

  async function refreshLlmModels() {
    try {
      const res = await api('GET', '/api/chat/models');
      state.llmModels = res.models || [];
      if (state.view === 'studio') syncChrome();
    } catch {}
  }

  async function selectProject(projectId, rerender = true) {
    if (!projectId) {
      state.activeProjectId = null;
      state.activeProject = null;
      state.activeArtifacts = [];
      state.activeQa = null;
      state.selectedMediaRel = null;
      state.selectedSceneIdx = 0;
      syncChrome();
      if (rerender) render();
      return;
    }
    const [full, arts] = await Promise.all([
      api('GET', '/api/projects/' + encodeURIComponent(projectId)),
      api('GET', '/api/projects/' + encodeURIComponent(projectId) + '/artifacts')
    ]);
    state.activeProjectId = projectId;
    state.activeProject = full.project;
    state.workbenchText = JSON.stringify(full.project, null, 2);
    state.activeArtifacts = arts.artifacts || [];
    state.selectedSceneIdx = 0;
    const firstVideo = state.activeArtifacts.find(a => a.kind === 'video');
    state.selectedMediaRel = firstVideo ? firstVideo.relPath : null;
    state.activeQa = null;
    syncChrome();
    if (rerender) render();
  }

  async function selectSession(sessionId, rerender = true) {
    if (!sessionId) {
      state.activeSessionId = null;
      state.activeSession = null;
      if (rerender) render();
      return;
    }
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
    const res = await api('POST', '/api/chat/sessions', {
      projectId: state.activeProjectId || null,
      mode: 'build',
      permissionMode: 'ask'
    });
    state.activeSession = res.session;
    state.activeSessionId = res.session.id;
    state.sessions = (await api('GET', '/api/chat/sessions')).sessions || [];
    return res.session;
  }

  async function refreshSessions() {
    const res = await api('GET', '/api/chat/sessions');
    state.sessions = res.sessions || [];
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
    await refreshSessions();
    syncChrome();
    render();
    document.getElementById('chat-composer-input')?.focus();
  }

  async function handleSlashCommand(raw) {
    const match = /^\/([a-z][a-z0-9-]{0,31})(?:\s+([\s\S]*))?$/.exec(raw.trim());
    if (!match) return false;
    const name = match[1].toLowerCase();
    const arg = (match[2] || '').trim();
    const cmd = state.commands.find(c => c.name === name);
    if (!cmd) return false;

    if (cmd.kind === 'mode') {
      const s = await ensureSession();
      const updated = await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { mode: cmd.value });
      state.activeSession = updated.session;
      showBanner(`Switched to ${cmd.value.toUpperCase()} mode.`, 'ok');
      render();
      return true;
    }
    if (cmd.kind === 'permission') {
      const s = await ensureSession();
      const updated = await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { permissionMode: cmd.value });
      state.activeSession = updated.session;
      showBanner(`Permission mode set to ${cmd.value}.`, 'ok');
      render();
      return true;
    }
    if (cmd.kind === 'view') {
      state.view = cmd.view;
      syncChrome();
      render();
      return true;
    }
    if (cmd.kind === 'action') {
      if (cmd.action === 'compact' && state.activeSession) {
        const res = await api('POST', '/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/compact');
        state.activeSession = res.session;
        showBanner(`Compacted session (${res.before} → ${res.after} messages).`, 'ok');
        render();
        return true;
      }
      if (cmd.action === 'fork' && state.activeSession) {
        const res = await api('POST', '/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/fork', {});
        await refreshSessions();
        state.activeSession = res.session;
        state.activeSessionId = res.session.id;
        showBanner(`Forked session "${res.session.title}".`, 'ok');
        render();
        return true;
      }
      if (cmd.action === 'doctor') {
        const d = await api('GET', '/api/doctor');
        state.doctor = d;
        syncChrome();
        const ready = (d.checks || []).filter(c => c.available).map(c => c.name).join(', ');
        showBanner(`Doctor ready: ${ready || 'none'} · Missing: ${(d.missing || []).join(', ') || 'none'}.`, d.missing?.length ? '' : 'ok');
        return true;
      }
      if (cmd.action === 'help') {
        showBanner(state.commands.map(c => '/' + c.name).join('  '), '');
        return true;
      }
    }
    if (cmd.kind === 'prompt') {
      const prompt = cmd.template + (arg ? arg : '');
      await sendChatMessage(prompt);
      return true;
    }
    return false;
  }

  async function runNdjsonTurn(url, payload) {
    const s = state.activeSession;
    state.streaming = true;
    state.streamText = '';
    state.streamReasoning = '';
    state.streamTools = [];
    render();
    scrollChatBottom();

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + state.token,
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson'
        },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let evt;
          try { evt = JSON.parse(line); } catch { continue; }
          if (evt.type === 'assistant_delta') {
            state.streamText += evt.delta || '';
            updateLiveStreamNode();
          } else if (evt.type === 'reasoning_delta') {
            state.streamReasoning += evt.delta || '';
            updateLiveStreamNode();
          } else if (evt.type === 'tool_running') {
            state.streamTools.push({ id: evt.toolCallId, name: evt.name, risk: evt.risk, status: 'running' });
            updateLiveStreamNode();
          } else if (evt.type === 'tool_result') {
            const found = state.streamTools.find(t => t.id === evt.toolCallId);
            if (found) { found.status = evt.denied ? 'denied' : (evt.ok ? 'ok' : 'error'); found.durationMs = evt.durationMs; }
            updateLiveStreamNode();
          } else if (evt.type === 'retry_scheduled') {
            showBanner(`Retrying provider (${evt.attempt}/${evt.maxRetries}): ${evt.reason}`, '');
          } else if (evt.type === 'error') {
            showBanner(evt.error || 'Agent turn failed.', 'err');
          } else if (evt.type === 'snapshot' && evt.session) {
            state.activeSession = evt.session;
            state.activeSessionId = evt.session.id;
          }
        }
      }
      await refreshSessions();
      if (state.activeProjectId) {
        const arts = await api('GET', '/api/projects/' + encodeURIComponent(state.activeProjectId) + '/artifacts').catch(() => null);
        if (arts) state.activeArtifacts = arts.artifacts || [];
      }
    } catch (err) {
      showBanner(err.message, 'err');
    } finally {
      state.streaming = false;
      state.streamText = '';
      state.streamReasoning = '';
      state.streamTools = [];
      syncChrome();
      render();
      scrollChatBottom();
    }
  }

  async function sendChatMessage(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return;
    if (trimmed.startsWith('/') && !state.streaming) {
      const handled = await handleSlashCommand(trimmed);
      if (handled) return;
    }
    const s = await ensureSession();
    if (state.streaming) {
      await api('POST', '/api/chat/sessions/' + encodeURIComponent(s.id) + '/steer', { text: trimmed, delivery: 'steer' });
      showBanner('Queued mid-turn steering message.', 'ok');
      return;
    }
    const llmSlot = state.providers?.slots?.find(x => x.id === 'llm');
    await runNdjsonTurn('/api/chat/sessions/' + encodeURIComponent(s.id) + '/message', {
      message: trimmed,
      mode: s.mode,
      permissionMode: s.permissionMode,
      projectId: state.activeProjectId || null,
      model: s.model || llmSlot?.model || undefined
    });
  }

  async function sendApprovalDecision(decision, allowScope = 'once', feedback = '') {
    const pending = state.activeSession?.pendingApproval;
    if (!pending) return;
    await runNdjsonTurn('/api/chat/sessions/' + encodeURIComponent(state.activeSession.id) + '/approve', {
      approvalId: pending.approvalId,
      decision,
      allowScope,
      feedback,
      args: pending.args
    });
  }

  async function stopActiveTurn() {
    if (!state.activeSessionId) return;
    await api('POST', '/api/chat/sessions/' + encodeURIComponent(state.activeSessionId) + '/cancel').catch(() => {});
  }

  function scrollChatBottom() {
    requestAnimationFrame(() => {
      const elScroll = document.getElementById('chat-timeline-scroll');
      if (elScroll) elScroll.scrollTop = elScroll.scrollHeight;
    });
  }

  function updateLiveStreamNode() {
    const box = document.getElementById('live-stream-slot');
    if (!box) return;
    box.replaceChildren(buildLiveStreamCard());
    scrollChatBottom();
  }

  function buildLiveStreamCard() {
    const children = [
      el('div', { class: 'msg-assistant-head' }, [
        el('span', { class: 'badge accent', text: 'Working' }),
        el('span', { class: 'mono', text: state.activeSession?.model || '' })
      ])
    ];
    if (state.streamReasoning) {
      children.push(el('details', { class: 'reasoning-box', open: true }, [
        el('summary', { text: 'Thinking' }),
        el('div', { class: 'reasoning-body', text: state.streamReasoning })
      ]));
    }
    for (const tool of state.streamTools) {
      children.push(el('div', { class: 'tool-card' }, [
        el('div', { style: 'padding:7px 11px;display:flex;justify-content:space-between;font-size:12px' }, [
          el('span', { class: 'mono', text: tool.name }),
          el('span', { class: 'badge ' + (tool.status === 'ok' ? 'ok' : tool.status === 'error' || tool.status === 'denied' ? 'err' : 'warn'), text: tool.status === 'running' ? 'running…' : `${tool.status}${tool.durationMs ? ' · ' + tool.durationMs + 'ms' : ''}` })
        ])
      ]));
    }
    if (state.streamText) {
      const prose = el('div', { class: 'assistant-prose' });
      prose.appendChild(renderSafeMarkdown(state.streamText));
      children.push(prose);
    }
    return el('div', { class: 'msg-assistant' }, children);
  }

  function render() {
    if (!state.token) {
      root.replaceChildren(el('div', { class: 'page-scroll' }, el('div', { class: 'empty-box', text: 'Unlock Motion Studio to open your agent harness, projects, video preview, and provider settings.' })));
      return;
    }
    if (state.view === 'studio') return renderStudio();
    if (state.view === 'projects') return renderProjects();
    if (state.view === 'workbench') return renderWorkbench();
    if (state.view === 'providers') return renderProviders();
    if (state.view === 'models') return renderModels();
  }

  function renderStudio() {
    const layout = el('div', { class: 'studio-layout' + (state.inspectorOpen ? '' : ' no-inspector') });

    // Left rail: Sessions + Projects
    const rail = el('aside', { class: 'studio-rail', 'aria-label': 'Sessions and projects' }, [
      el('div', { class: 'rail-head' }, [
        el('button', { type: 'button', class: 'primary', onclick: createNewChat }, [svgIcon(ICONS.plus, 13), 'New Chat']),
        el('button', { type: 'button', title: 'New Project', onclick: () => npDialog.showModal() }, [svgIcon(ICONS.folder, 13)])
      ]),
      el('div', { class: 'rail-scroll' }, [
        el('div', {}, [
          el('div', { class: 'rail-section-title' }, [el('span', { text: 'Sessions' }), el('span', { class: 'num', text: String(state.sessions.length) })]),
          el('div', { class: 'rail-list' }, state.sessions.length
            ? state.sessions.map(s => el('div', { class: 'rail-item', role: 'button', tabindex: '0', 'aria-current': String(s.id === state.activeSessionId), onclick: () => selectSession(s.id), onkeydown: e => { if (e.key === 'Enter') selectSession(s.id); } }, [
                el('div', { class: 'rail-item-main' }, [
                  el('div', { class: 'rail-item-title', text: s.title || s.id }),
                  el('div', { class: 'rail-item-sub mono', text: `${s.mode} · ${s.messageCount} msgs${s.hasPendingApproval ? ' · approval' : ''}` })
                ]),
                el('div', { class: 'rail-item-actions' }, [
                  s.hasPendingApproval ? el('span', { class: 'status-dot', title: 'Pending approval' }) : null,
                  el('button', { type: 'button', class: 'icon-mini', title: 'Fork session', onclick: async e => {
                    e.stopPropagation();
                    const f = await api('POST', '/api/chat/sessions/' + encodeURIComponent(s.id) + '/fork', {});
                    await refreshSessions();
                    await selectSession(f.session.id);
                  } }, [svgIcon(ICONS.fork, 12)]),
                  el('button', { type: 'button', class: 'icon-mini', title: 'Delete session', onclick: async e => {
                    e.stopPropagation();
                    await api('DELETE', '/api/chat/sessions/' + encodeURIComponent(s.id));
                    await refreshSessions();
                    if (state.activeSessionId === s.id) {
                      state.activeSessionId = state.sessions[0]?.id || null;
                      state.activeSession = state.activeSessionId ? (await api('GET', '/api/chat/sessions/' + encodeURIComponent(state.activeSessionId))).session : null;
                    }
                    render();
                  } }, [svgIcon(ICONS.trash, 12)])
                ])
              ]))
            : el('div', { class: 'muted', style: 'padding:6px 9px;font-size:12px', text: 'No chats yet.' })
          )
        ]),
        el('div', {}, [
          el('div', { class: 'rail-section-title' }, [el('span', { text: 'Projects' }), el('span', { class: 'num', text: String((state.overview?.projects || []).length) })]),
          el('div', { class: 'rail-list' }, (state.overview?.projects || []).slice(0, 18).map(p =>
            el('button', { type: 'button', class: 'rail-item', 'aria-current': String(p.id === state.activeProjectId), onclick: () => selectProject(p.id) }, [
              el('div', { class: 'rail-item-main' }, [
                el('div', { class: 'rail-item-title', text: p.name || p.id }),
                el('div', { class: 'rail-item-sub mono num', text: `${p.sceneCount} ${p.sceneCount === 1 ? 'scene' : 'scenes'} · ${p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—'}` })
              ]),
              p.deliveryStatus === 'accepted' ? el('span', { class: 'status-dot ok', title: 'Accepted delivery' }) : null
            ])
          ))
        ])
      ])
    ]);

    // Center: Agent Chat Harness
    const active = state.activeSession;
    const chatSubbar = el('div', { class: 'chat-subbar' }, [
      el('div', { class: 'chat-title-wrap' }, [
        el('h2', { class: 'chat-title', text: active ? active.title : 'Motion Studio Agent' }),
        active?.sessionPermissions?.length ? el('span', { class: 'badge ok', text: `${active.sessionPermissions.length} session grants` }) : null
      ]),
      el('div', { class: 'chat-meta' }, [
        active ? el('button', { type: 'button', class: 'ghost-btn small', text: 'Compact', onclick: () => handleSlashCommand('/compact') }) : null,
        active ? el('button', { type: 'button', class: 'ghost-btn small', text: 'Fork', onclick: () => handleSlashCommand('/fork') }) : null
      ])
    ]);

    const streamInner = el('div', { class: 'chat-stream-inner' });
    const messages = active?.messages || [];
    if (!messages.length && !state.streaming) {
      streamInner.appendChild(el('div', { class: 'chat-welcome' }, [
        el('h2', { text: 'Direct Motion Studio with your own agent harness' }),
        el('p', { text: 'Plan scripts, validate Canonical Video IR, route scenes across HyperFrames, EffectCraft, Blender, Three.js, and FilmCraft, generate narration, and inspect QA — with digest-bound approvals.' }),
        el('div', { class: 'prompt-chips' }, [
          'Audit the active project QA and list defects',
          'Route all scenes and explain engine choices',
          'List EffectCraft glow and blur effects',
          '/doctor'
        ].map(prompt => el('button', { type: 'button', class: 'chip-btn', text: prompt, onclick: () => sendChatMessage(prompt) })))
      ]));
    } else {
      const toolResultsById = new Map();
      for (const m of messages) if (m.role === 'tool' && m.toolCallId) toolResultsById.set(m.toolCallId, m);

      for (const m of messages) {
        if (m.role === 'user') {
          streamInner.appendChild(el('div', { class: 'msg-user', text: m.content || '' }));
        } else if (m.role === 'assistant') {
          const kids = [
            el('div', { class: 'msg-assistant-head' }, [
              el('span', { style: 'font-weight:600;color:var(--text-soft)', text: 'Motion Studio Agent' }),
              m.createdAt ? el('span', { class: 'mono', text: new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }) : null
            ])
          ];
          if (m.reasoning) {
            kids.push(el('details', { class: 'reasoning-box' }, [
              el('summary', { text: 'Reasoning' }),
              el('div', { class: 'reasoning-body', text: m.reasoning })
            ]));
          }
          if (m.content) {
            const prose = el('div', { class: 'assistant-prose' });
            prose.appendChild(renderSafeMarkdown(m.content));
            kids.push(prose);
          }
          for (const tc of m.toolCalls || []) {
            const tr = toolResultsById.get(tc.id);
            const meta = tr?.meta || {};
            const statusLabel = !tr ? 'pending' : (meta.denied ? 'denied' : (meta.ok === false ? 'error' : 'ok'));
            const badgeClass = statusLabel === 'ok' ? 'ok' : (statusLabel === 'pending' ? 'warn' : 'err');
            kids.push(el('details', { class: 'tool-card' }, [
              el('summary', {}, [
                el('div', { class: 'tool-summary-left' }, [
                  el('span', { class: 'mono', style: 'color:var(--text)', text: tc.name }),
                  meta.risk ? el('span', { class: 'badge', text: meta.risk }) : null
                ]),
                el('div', { class: 'tool-summary-right' }, [
                  meta.durationMs ? el('span', { class: 'mono num', text: `${meta.durationMs}ms` }) : null,
                  el('span', { class: 'badge ' + badgeClass, text: statusLabel })
                ])
              ]),
              el('div', { class: 'tool-body', text: 'ARGS:\n' + JSON.stringify(tc.args ?? {}, null, 2) + (tr ? '\n\nRESULT:\n' + tr.content : '') })
            ]));
          }
          streamInner.appendChild(el('div', { class: 'msg-assistant' }, kids));
        }
      }
    }

    if (active?.pendingApproval && !state.streaming) {
      const p = active.pendingApproval;
      const fbInput = el('input', { type: 'text', class: 'approval-feedback', placeholder: 'Optional guidance if denying…', 'aria-label': 'Feedback if denying' });
      streamInner.appendChild(el('div', { class: 'approval-card', role: 'region', 'aria-label': 'Approval required' }, [
        el('div', { class: 'approval-head' }, [
          el('div', { class: 'approval-title' }, [svgIcon(ICONS.shield, 15), `Approval required: ${p.toolName}`]),
          el('span', { class: 'badge warn', text: p.risk })
        ]),
        el('pre', { class: 'approval-pre', text: JSON.stringify(p.args ?? {}, null, 2) }),
        el('div', { class: 'approval-digest mono', text: 'SHA-256: ' + (p.argumentsSha256 || '') }),
        el('div', { class: 'approval-actions' }, [
          el('button', { type: 'button', class: 'primary', text: 'Allow once', onclick: () => sendApprovalDecision('allow', 'once') }),
          p.canAllowSession ? el('button', { type: 'button', class: 'approve-session', text: 'Allow in session', onclick: () => sendApprovalDecision('allow', 'session') }) : null,
          fbInput,
          el('button', { type: 'button', class: 'danger', text: 'Deny', onclick: () => sendApprovalDecision('deny', 'once', fbInput.value) })
        ])
      ]));
    }

    if (state.streaming) {
      streamInner.appendChild(el('div', { id: 'live-stream-slot' }, buildLiveStreamCard()));
    }

    const timeline = el('div', { class: 'chat-timeline', id: 'chat-timeline-scroll' }, streamInner);

    // Docked composer with IME-safe Enter, slash palette, mode/perm/model pickers
    const slashMenu = el('div', { class: 'slash-menu', role: 'listbox', hidden: true });
    const textarea = el('textarea', {
      id: 'chat-composer-input',
      rows: 2,
      placeholder: state.streaming ? 'Send a steering note for the next step…' : 'Ask Motion Studio to inspect, plan, render, or type / for commands…',
      'aria-label': 'Message to Motion Studio agent'
    });
    const form = el('form', { class: 'composer-box' }, []);

    const updateSlash = () => {
      const val = textarea.value;
      if (val.startsWith('/') && !val.includes(' ')) {
        const q = val.slice(1).toLowerCase();
        const matches = state.commands.filter(c => c.name.startsWith(q));
        if (matches.length) {
          slashMenu.hidden = false;
          slashMenu.replaceChildren(...matches.map((c, idx) =>
            el('button', { type: 'button', class: 'slash-item', 'aria-selected': String(idx === 0), onclick: () => {
              textarea.value = '/' + c.name + (c.name === 'effects' ? ' ' : '');
              slashMenu.hidden = true;
              textarea.focus();
            } }, [el('span', { class: 'mono', style: 'color:var(--accent)', text: '/' + c.name }), el('span', { class: 'muted', text: c.description })])
          ));
          return;
        }
      }
      slashMenu.hidden = true;
    };
    textarea.addEventListener('input', updateSlash);
    textarea.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (event.isComposing || event.keyCode === 229) return;
        form.requestSubmit();
      }
    });
    form.addEventListener('submit', e => {
      e.preventDefault();
      const val = textarea.value;
      if (!val.trim()) return;
      textarea.value = '';
      slashMenu.hidden = true;
      sendChatMessage(val);
    });

    const curMode = active?.mode || 'build';
    const curPerm = active?.permissionMode || 'ask';
    const llmSlot = state.providers?.slots?.find(s => s.id === 'llm');
    const modelOptions = state.llmModels.length ? state.llmModels : (llmSlot?.model ? [{ id: llmSlot.model, label: llmSlot.model }] : []);
    const activeModelId = active?.model || llmSlot?.model || '';
    const modelSelect = el('select', { class: 'composer-select mono', 'aria-label': 'LLM model', onchange: async e => {
      const s = await ensureSession();
      const res = await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { model: e.target.value });
      state.activeSession = res.session;
      syncChrome();
    } }, modelOptions.map(m => el('option', { value: m.id, text: m.label || m.id, selected: m.id === activeModelId })));

    form.append(
      el('label', { for: 'chat-composer-input', class: 'visually-hidden', text: 'Message' }),
      textarea,
      el('div', { class: 'composer-toolbar' }, [
        el('div', { class: 'composer-controls' }, [
          el('div', { class: 'segmented', role: 'group', 'aria-label': 'Agent mode' }, ['build', 'plan'].map(m =>
            el('button', { type: 'button', 'aria-pressed': String(curMode === m), text: m === 'build' ? 'Build' : 'Plan', onclick: async () => {
              const s = await ensureSession();
              const res = await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { mode: m });
              state.activeSession = res.session;
              render();
            } })
          )),
          el('div', { class: 'segmented', role: 'group', 'aria-label': 'Permission mode' }, [['ask', 'Ask'], ['allow-workspace', 'Workspace']].map(([v, label]) =>
            el('button', { type: 'button', 'aria-pressed': String(curPerm === v), text: label, onclick: async () => {
              const s = await ensureSession();
              const res = await api('PATCH', '/api/chat/sessions/' + encodeURIComponent(s.id), { permissionMode: v });
              state.activeSession = res.session;
              render();
            } })
          )),
          modelOptions.length ? modelSelect : null
        ]),
        el('div', { class: 'btn-row' }, [
          state.streaming ? el('button', { type: 'button', class: 'danger small', onclick: stopActiveTurn }, [svgIcon(ICONS.stop, 12), 'Stop']) : null,
          el('button', { type: 'submit', class: 'primary small' }, [svgIcon(ICONS.send, 12), state.streaming ? 'Steer' : 'Send'])
        ])
      ])
    );

    const dock = el('div', { class: 'composer-dock' }, el('div', { class: 'composer-inner' }, [
      slashMenu,
      form,
      el('div', { class: 'composer-hint' }, [
        el('span', { text: 'Enter to send · Shift+Enter newline · / commands · Ctrl+K palette' }),
        el('span', { class: 'mono', text: state.activeProjectId ? `@${state.activeProjectId}` : 'No active project' })
      ])
    ]));

    const chatStage = el('section', { class: 'chat-stage', 'aria-label': 'Agent chat' }, [chatSubbar, timeline, dock]);
    layout.append(rail, chatStage);
    if (state.inspectorOpen) layout.appendChild(buildInspector());
    root.replaceChildren(layout);
    scrollChatBottom();
  }

  function buildInspector() {
    const tabs = el('div', { class: 'inspector-tabs', role: 'tablist', 'aria-label': 'Inspector' }, [
      ['preview', 'Preview & Scenes'],
      ['deliverables', `Files (${state.activeArtifacts.length})`],
      ['qa', 'QA']
    ].map(([id, label]) => el('button', { type: 'button', role: 'tab', class: 'inspector-tab', 'aria-selected': String(state.inspectorTab === id), text: label, onclick: () => { state.inspectorTab = id; render(); } })));

    const body = el('div', { class: 'inspector-body' });
    const proj = state.activeProject;

    if (!proj) {
      body.appendChild(el('div', { class: 'empty-box', text: 'Select or create a project to preview renders, scrub scenes, and inspect QA.' }));
    } else if (state.inspectorTab === 'preview') {
      const w = proj.project?.canvas?.width || 1920;
      const h = proj.project?.canvas?.height || 1080;
      const fpsNum = proj.project?.frameRate?.numerator || 30;
      const fpsDen = proj.project?.frameRate?.denominator || 1;
      const totalFrames = Number(proj.project?.totalDurationFrames) || (proj.scenes || []).reduce((s, sc) => s + (Number(sc.durationFrames) || 0), 0) || 1;
      const mediaItem = state.activeArtifacts.find(a => a.relPath === state.selectedMediaRel);

      const frame = el('div', { class: 'stage-frame' + (h > w ? ' portrait' : '') });
      if (mediaItem?.kind === 'video') {
        const video = el('video', { src: mediaItem.url, controls: true, preload: 'metadata' });
        frame.appendChild(video);
      } else if (mediaItem?.kind === 'image') {
        frame.appendChild(el('img', { src: mediaItem.url, alt: mediaItem.name }));
      } else {
        const sc = (proj.scenes || [])[state.selectedSceneIdx];
        frame.appendChild(el('div', { class: 'stage-placeholder' }, [
          el('strong', { text: sc?.name || proj.project?.name || state.activeProjectId }),
          el('span', { class: 'mono', text: `${w}×${h} · ${fpsNum}/${fpsDen} fps · ${totalFrames} frames` }),
          el('span', { style: 'font-size:12px', text: 'No rendered video selected yet. Render via Agent Chat or pick an asset under Files.' })
        ]));
      }
      body.appendChild(frame);

      const scenes = proj.scenes || [];
      const tcLabel = el('span', { class: 'mono num muted', text: formatTimecode(0, fpsNum, fpsDen) + ' / ' + formatTimecode(totalFrames, fpsNum, fpsDen) });
      const scrub = el('input', { type: 'range', class: 'scrub-slider', min: 0, max: Math.max(1, totalFrames), value: 0, 'aria-label': 'Timeline frame scrubber' });
      const syncSlider = () => {
        scrub.style.setProperty('--attr-min', scrub.min || '0');
        scrub.style.setProperty('--attr-max', scrub.max || '100');
        scrub.style.setProperty('--control-value', scrub.value);
        tcLabel.textContent = formatTimecode(scrub.value, fpsNum, fpsDen) + ' / ' + formatTimecode(totalFrames, fpsNum, fpsDen);
        const video = frame.querySelector('video');
        if (video && Number.isFinite(video.duration) && video.duration > 0) {
          video.currentTime = (Number(scrub.value) / Math.max(1, totalFrames)) * video.duration;
        }
      };
      scrub.addEventListener('input', syncSlider);
      scrub.style.setProperty('--attr-min', '0');
      scrub.style.setProperty('--attr-max', String(Math.max(1, totalFrames)));
      scrub.style.setProperty('--control-value', '0');

      body.appendChild(el('div', { style: 'display:flex;flex-direction:column;gap:6px' }, [
        el('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, [
          el('span', { style: 'font-size:12px;font-weight:600', text: `Scenes (${scenes.length})` }),
          tcLabel
        ]),
        scrub,
        el('div', { class: 'timeline-track' }, scenes.map((sc, idx) => {
          const flex = Math.max(1, Number(sc.durationFrames) || 30);
          return el('button', { type: 'button', class: 'timeline-clip', style: `flex:${flex}`, 'aria-pressed': String(idx === state.selectedSceneIdx), title: `${sc.name || sc.id} (${sc.durationFrames || 0}f)`, text: sc.name || sc.id, onclick: () => { state.selectedSceneIdx = idx; render(); } });
        }))
      ]));

      const activeScene = scenes[state.selectedSceneIdx];
      if (activeScene) {
        body.appendChild(el('div', { class: 'panel' }, el('div', { class: 'panel-row' }, [
          el('div', { class: 'row-head' }, [
            el('div', {}, [
              el('h3', { class: 'row-title', text: activeScene.name || activeScene.id }),
              el('p', { class: 'row-desc', text: activeScene.intent || 'No intent recorded.' })
            ]),
            el('span', { class: 'badge mono', text: `${activeScene.durationFrames || 0}f` })
          ]),
          el('div', { class: 'muted', style: 'font-size:12px;margin-bottom:10px', text: `Layers: ${(activeScene.layers || []).map(l => `${l.kind || l.type || l.id || 'layer'}${l.engineHint ? ' (' + l.engineHint + ')' : ''}`).join(', ') || 'none'}` }),
          el('button', { type: 'button', class: 'small', text: 'Ask Agent to review scene', onclick: () => sendChatMessage(`Inspect scene "${activeScene.id}" in project "${state.activeProjectId}" and suggest visual/timing improvements.`) })
        ])));
      }
    } else if (state.inspectorTab === 'deliverables') {
      if (!state.activeArtifacts.length) {
        body.appendChild(el('div', { class: 'empty-box', text: 'No renders or deliverables in this project yet.' }));
      } else {
        for (const a of state.activeArtifacts) {
          body.appendChild(el('div', { class: 'artifact-item' }, [
            el('div', { style: 'min-inline-size:0;flex:1' }, [
              el('div', { class: 'rail-item-title mono', text: a.name }),
              el('div', { class: 'rail-item-sub mono', text: `${a.kind} · ${formatBytes(a.sizeBytes)}` })
            ]),
            el('div', { class: 'btn-row' }, [
              (a.kind === 'video' || a.kind === 'image') ? el('button', { type: 'button', class: 'small', text: 'Play', onclick: () => { state.selectedMediaRel = a.relPath; state.inspectorTab = 'preview'; render(); } }) : null,
              el('a', { href: a.url, target: '_blank', rel: 'noreferrer', class: 'mono', style: 'font-size:11px', text: 'Open' })
            ])
          ]));
        }
      }
    } else if (state.inspectorTab === 'qa') {
      body.appendChild(el('button', { type: 'button', class: 'primary small', text: 'Run Deterministic QA', onclick: async () => {
        try {
          state.activeQa = await api('POST', '/api/qa', { project: proj });
          render();
        } catch (err) { showBanner(err.message, 'err'); }
      } }));
      if (!state.activeQa) {
        body.appendChild(el('div', { class: 'empty-box', text: 'Click Run Deterministic QA to inspect schema validation, routing, and defects.' }));
      } else {
        const qa = state.activeQa.qa || {};
        const defects = qa.defects || [];
        body.appendChild(el('div', { class: 'badges' }, [
          el('span', { class: 'badge ' + (state.activeQa.validation?.valid ? 'ok' : 'err'), text: state.activeQa.validation?.valid ? 'IR Valid' : 'IR Invalid' }),
          el('span', { class: 'badge ' + (defects.length ? 'warn' : 'ok'), text: `${defects.length} defects` })
        ]));
        for (const d of defects) {
          body.appendChild(el('div', { class: 'defect-item' }, [
            el('div', { style: 'display:flex;justify-content:space-between;gap:8px' }, [
              el('strong', { style: 'font-size:12px', text: d.code || d.type || 'Defect' }),
              el('span', { class: 'badge ' + (d.severity === 'high' ? 'err' : 'warn'), text: d.severity || 'warn' })
            ]),
            el('span', { class: 'muted', style: 'font-size:12px', text: d.message || JSON.stringify(d) })
          ]));
        }
        if (defects.length) {
          body.appendChild(el('button', { type: 'button', class: 'small', text: 'Ask Agent to fix defects', onclick: () => sendChatMessage(`Fix these QA defects in project "${state.activeProjectId}": ${defects.slice(0, 6).map(d => d.message || d.code).join('; ')}`) }));
        }
      }
    }

    return el('aside', { class: 'inspector', 'aria-label': 'Preview and inspector' }, [tabs, body]);
  }

  function renderProjects() {
    const projects = state.overview?.projects || [];
    const inner = el('div', { class: 'page-inner' }, [
      el('div', { class: 'page-head' }, [
        el('div', {}, [
          el('h1', { class: 'page-title', text: 'Projects' }),
          el('p', { class: 'page-desc', text: `Local projects under projects/ (${projects.length} found). Open any project in Studio for Agent Chat, preview, and timeline inspection.` })
        ]),
        el('button', { type: 'button', class: 'primary', onclick: () => npDialog.showModal() }, [svgIcon(ICONS.plus, 13), 'New Project'])
      ])
    ]);
    if (!projects.length) {
      inner.appendChild(el('div', { class: 'empty-box', text: 'No projects yet. Create one from a starter template to get started.' }));
    } else {
      inner.appendChild(el('div', { class: 'panel' }, el('table', {}, [
        el('thead', {}, el('tr', {}, ['Project', 'Canvas', 'Scenes', 'Duration', 'Delivery', 'Actions'].map(h => el('th', { text: h })))),
        el('tbody', {}, projects.map(p => el('tr', {}, [
          el('td', {}, [el('div', { style: 'font-weight:600', text: p.name || p.id }), el('div', { class: 'mono muted', text: p.id })]),
          el('td', { class: 'mono num', text: `${p.width || 1920}×${p.height || 1080}` }),
          el('td', { class: 'num', text: String(p.sceneCount ?? 0) }),
          el('td', { class: 'num', text: p.durationSeconds ? p.durationSeconds.toFixed(1) + 's' : '—' }),
          el('td', {}, el('span', { class: 'badge ' + (p.deliveryStatus === 'accepted' ? 'ok' : ''), text: p.deliveryStatus || 'draft' })),
          el('td', {}, el('div', { class: 'btn-row' }, [
            el('button', { type: 'button', class: 'small', text: 'Open in Studio', onclick: async () => { await selectProject(p.id, false); state.view = 'studio'; syncChrome(); render(); } }),
            el('button', { type: 'button', class: 'ghost-btn small', text: 'Edit IR', onclick: async () => { await selectProject(p.id, false); state.view = 'workbench'; syncChrome(); render(); } })
          ]))
        ])))
      ])));
    }
    root.replaceChildren(el('div', { class: 'page-scroll' }, inner));
  }

  function renderWorkbench() {
    const textarea = el('textarea', { class: 'mono', style: 'min-block-size:520px', 'aria-label': 'Canonical Video IR JSON' });
    textarea.value = state.workbenchText || '{\n  "schemaVersion": "1.0.0"\n}';
    textarea.addEventListener('input', () => { state.workbenchText = textarea.value; });
    const out = el('pre', { class: 'output-pre', text: state.workbenchResult || 'Run Validate, Route, or QA to inspect output here.' });

    const run = async (endpoint, label) => {
      try {
        const project = JSON.parse(textarea.value);
        const res = await api('POST', endpoint, { project });
        state.workbenchResult = JSON.stringify(res, null, 2);
        out.textContent = state.workbenchResult;
        showBanner(`${label} finished.`, 'ok');
      } catch (err) { showBanner(err.message, 'err'); }
    };
    const saveIr = async () => {
      if (!state.activeProjectId) { showBanner('Select an active project first.', 'err'); return; }
      try {
        const project = JSON.parse(textarea.value);
        const res = await api('PUT', '/api/projects/' + encodeURIComponent(state.activeProjectId), { project });
        state.activeProject = project;
        state.workbenchResult = JSON.stringify(res, null, 2);
        out.textContent = state.workbenchResult;
        showBanner(`Saved ${state.activeProjectId}/project.json.`, 'ok');
      } catch (err) { showBanner(err.message, 'err'); }
    };

    const inner = el('div', { class: 'page-inner' }, [
      el('div', { class: 'page-head' }, [
        el('div', {}, [
          el('h1', { class: 'page-title', text: 'Canonical Video IR Workbench' }),
          el('p', { class: 'page-desc', text: state.activeProjectId ? `Editing ${state.activeProjectId}/project.json — integer frame timing is the single source of truth.` : 'Paste or select a project to validate, route, or inspect QA.' })
        ]),
        el('div', { class: 'btn-row' }, [
          el('button', { type: 'button', text: 'Validate', onclick: () => run('/api/validate', 'Validation') }),
          el('button', { type: 'button', text: 'Route Scenes', onclick: () => run('/api/route', 'Routing') }),
          el('button', { type: 'button', text: 'Run QA', onclick: () => run('/api/qa', 'QA') }),
          el('button', { type: 'button', class: 'primary', text: 'Save IR', onclick: saveIr })
        ])
      ]),
      el('div', { class: 'workbench-grid' }, [textarea, out])
    ]);
    root.replaceChildren(el('div', { class: 'page-scroll' }, inner));
  }

  function renderProviders() {
    const slots = state.providers?.slots || [];
    const groups = [['all', `All (${slots.length})`], ['ai', 'AI & Web Search'], ['images', 'Images'], ['video', 'Video'], ['audio', 'Audio & MCP']];
    const visible = state.providerGroup === 'all' ? slots : slots.filter(s => s.group === state.providerGroup);

    const inner = el('div', { class: 'page-inner' }, [
      el('div', { class: 'page-head' }, [
        el('div', {}, [
          el('h1', { class: 'page-title', text: 'Providers & API Keys' }),
          el('p', { class: 'page-desc', text: 'Configure built-in and custom endpoints across every AI, image, video, audio, and web-search capability. Keys stay exclusively in your local secret store.' })
        ])
      ]),
      el('div', { class: 'filter-bar', role: 'toolbar', 'aria-label': 'Filter providers' }, groups.map(([id, label]) =>
        el('button', { type: 'button', class: 'filter-tab', 'aria-pressed': String(state.providerGroup === id), text: label, onclick: () => { state.providerGroup = id; renderProviders(); } })
      )),
      el('div', { class: 'panel' }, visible.map(buildProviderRow))
    ]);
    root.replaceChildren(el('div', { class: 'page-scroll' }, inner));
  }

  function buildProviderRow(slot) {
    const providerSel = el('select', {}, slot.providers.map(p => el('option', { value: p, text: p, selected: p === slot.provider })));
    const authSel = el('select', {}, ['auto', 'api-key', 'bearer', 'none'].map(m => el('option', { value: m, text: m, selected: m === slot.authMode })));
    const baseInput = el('input', { type: 'url', class: 'mono', value: slot.baseUrl || '', placeholder: 'https://...' });
    const modelInput = el('input', { type: 'text', class: 'mono', value: slot.model || '', placeholder: 'model identifier' });
    const apiKeyInput = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasApiKey ? 'Stored — enter to replace' : 'Enter ' + slot.apiKeySecretName });
    const tokInput = el('input', { type: 'password', autocomplete: 'off', placeholder: slot.hasAuthToken ? 'Stored — enter to replace' : 'Enter ' + slot.authTokenSecretName });

    const grid = el('div', { class: 'form-grid' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Provider' }), providerSel]),
      el('div', { class: 'field' }, [el('label', { text: 'Auth mode' }), authSel]),
      el('div', { class: 'field' }, [el('label', { text: 'Base URL (HTTPS or loopback)' }), baseInput]),
      el('div', { class: 'field' }, [el('label', { text: 'Model' }), modelInput]),
      el('div', { class: 'field' }, [el('label', {}, ['API Key', el('span', { class: 'mono', text: slot.apiKeySecretName })]), apiKeyInput]),
      el('div', { class: 'field' }, [el('label', {}, ['Bearer Token', el('span', { class: 'mono', text: slot.authTokenSecretName })]), tokInput])
    ]);

    let transportSel, mcpUrlInput, mcpToolInput, voiceInput, enabledInput;
    if (slot.supportsTransport) {
      transportSel = el('select', {}, ['api', 'mcp'].map(t => el('option', { value: t, text: t, selected: t === slot.transport })));
      mcpUrlInput = el('input', { type: 'url', class: 'mono', value: slot.mcpUrl || '', placeholder: 'https://mcp.example.com/mcp' });
      mcpToolInput = el('input', { type: 'text', class: 'mono', value: slot.mcpTool || 'text_to_speech' });
      grid.append(
        el('div', { class: 'field' }, [el('label', { text: 'Transport' }), transportSel]),
        el('div', { class: 'field' }, [el('label', { text: 'MCP URL' }), mcpUrlInput]),
        el('div', { class: 'field' }, [el('label', { text: 'MCP Tool' }), mcpToolInput])
      );
    }
    if (slot.supportsVoice) {
      voiceInput = el('input', { type: 'text', class: 'mono', value: slot.voiceId || '', placeholder: 'Optional voice ID' });
      grid.appendChild(el('div', { class: 'field' }, [el('label', { text: 'Default Voice ID' }), voiceInput]));
    }
    if (slot.supportsOptIn) enabledInput = el('input', { type: 'checkbox', checked: Boolean(slot.enabled) });

    const hasVault = (slot.apiKeySource && slot.apiKeySource !== 'env') || (slot.authTokenSource && slot.authTokenSource !== 'env');
    return el('section', { class: 'panel-row', 'data-slot': slot.id }, [
      el('div', { class: 'row-head' }, [
        el('div', {}, [el('h2', { class: 'row-title', text: slot.label }), el('p', { class: 'row-desc', text: slot.description })]),
        el('div', { class: 'badges' }, [
          el('span', { class: 'badge ' + (slot.hasApiKey ? 'ok' : ''), text: 'Key: ' + (slot.hasApiKey ? slot.apiKeySource : 'unset') }),
          el('span', { class: 'badge ' + (slot.hasAuthToken ? 'ok' : ''), text: 'Bearer: ' + (slot.hasAuthToken ? slot.authTokenSource : 'unset') })
        ])
      ]),
      grid,
      el('div', { class: 'row-actions' }, [
        slot.supportsOptIn ? el('label', { class: 'check' }, [enabledInput, 'Enable external calls (opt-in)']) : el('span', { class: 'mono muted', text: 'Saved via secret store / env' }),
        el('div', { class: 'btn-row' }, [
          el('button', { type: 'button', text: 'Test', onclick: async () => {
            try {
              const r = await api('POST', '/api/providers/' + encodeURIComponent(slot.id) + '/test', {});
              showBanner(`${slot.label}: OK${r.modelCount !== undefined ? ` (${r.modelCount} models discovered)` : ''}.`, 'ok');
            } catch (err) { showBanner(`${slot.label}: ${err.message}`, 'err'); }
          } }),
          el('button', { type: 'button', class: 'danger', text: 'Clear secrets', disabled: !hasVault, onclick: async () => {
            state.providers = await api('DELETE', '/api/providers/' + encodeURIComponent(slot.id) + '/secret?kind=all');
            renderProviders();
            showBanner(`Cleared secrets for ${slot.label}.`, 'ok');
          } }),
          el('button', { type: 'button', class: 'primary', text: 'Save', onclick: async () => {
            try {
              const patch = { provider: providerSel.value, authMode: authSel.value, baseUrl: baseInput.value.trim(), model: modelInput.value.trim() };
              if (slot.supportsOptIn) patch.enabled = enabledInput.checked;
              if (slot.supportsTransport) { patch.transport = transportSel.value; patch.mcpUrl = mcpUrlInput.value.trim(); patch.mcpTool = mcpToolInput.value.trim(); }
              if (slot.supportsVoice) patch.voiceId = voiceInput.value.trim();
              if (apiKeyInput.value.trim()) patch.apiKey = apiKeyInput.value.trim();
              if (tokInput.value.trim()) patch.authToken = tokInput.value.trim();
              state.providers = await api('PUT', '/api/providers', { slots: { [slot.id]: patch } });
              if (slot.id === 'llm') refreshLlmModels();
              syncChrome();
              renderProviders();
              showBanner(`Saved ${slot.label}.`, 'ok');
            } catch (err) { showBanner(`${slot.label}: ${err.message}`, 'err'); }
          } })
        ])
      ])
    ]);
  }

  function renderModels() {
    const models = state.models?.models || [];
    const visible = state.modelCategory === 'all' ? models : models.filter(m => m.category === state.modelCategory);
    const idIn = el('input', { type: 'text', class: 'mono', placeholder: 'my-music-model' });
    const nameIn = el('input', { type: 'text', placeholder: 'My Music Model' });
    const catIn = el('select', {}, ['music', 'sfx', 'voice'].map(c => el('option', { value: c, text: c })));
    const urlIn = el('input', { type: 'url', class: 'mono', placeholder: 'https://.../model.safetensors' });
    const usageIn = el('input', { type: 'text', placeholder: 'Short instrumental beds' });
    const licIn = el('input', { type: 'text', placeholder: 'Apache-2.0' });

    const inner = el('div', { class: 'page-inner' }, [
      el('div', { class: 'page-head' }, [
        el('div', {}, [
          el('h1', { class: 'page-title', text: 'Optional Audio & Music Models' }),
          el('p', { class: 'page-desc', text: 'Large voice and music models (including Kokoro) stay uninstalled by default. Download only what your project and hardware need.' })
        ])
      ]),
      el('div', { class: 'filter-bar' }, [['all', `All (${models.length})`], ['music', 'Music'], ['sfx', 'SFX'], ['voice', 'Optional Voice']].map(([id, label]) =>
        el('button', { type: 'button', class: 'filter-tab', 'aria-pressed': String(state.modelCategory === id), text: label, onclick: () => { state.modelCategory = id; renderModels(); } })
      )),
      el('div', { class: 'panel' }, visible.map(m => {
        const directIn = m.downloadKind === 'external-repo' ? el('input', { type: 'url', class: 'mono model-url-input', placeholder: 'Direct HTTPS file URL (optional)' }) : null;
        return el('section', { class: 'panel-row', 'data-model': m.id }, [
          el('div', { class: 'row-head' }, [
            el('div', {}, [el('h2', { class: 'row-title', text: m.name }), el('p', { class: 'row-desc', text: m.usage })]),
            el('div', { class: 'badges' }, [
              el('span', { class: 'badge', text: m.category }),
              el('span', { class: 'badge', text: m.sizeLabel }),
              el('span', { class: 'badge ' + (m.installed ? 'ok' : ''), text: m.installed ? 'Installed' : 'Not installed' })
            ])
          ]),
          el('div', { class: 'muted', style: 'display:flex;gap:14px;flex-wrap:wrap;font-size:12px' }, [
            el('span', { text: 'Hardware: ' + m.vramHint }),
            el('span', { text: 'License: ' + m.license })
          ]),
          m.downloadKind !== 'builtin' ? el('div', { class: 'row-actions' }, [
            directIn || el('span', { class: 'mono muted', text: m.downloadKind === 'filmcraft-tts' ? 'Optional FilmCraft package' : 'Opt-in download' }),
            el('div', { class: 'btn-row' }, [
              (m.installed || !m.builtin) ? el('button', { type: 'button', class: 'danger', text: m.installed ? 'Remove' : 'Delete', onclick: async () => {
                state.models = await api('DELETE', '/api/models/' + encodeURIComponent(m.id) + (!m.builtin ? '?entry=true' : ''));
                renderModels();
                showBanner(`Removed ${m.name}.`, 'ok');
              } }) : null,
              !m.installed ? el('button', { type: 'button', class: 'primary', text: 'Download', onclick: async () => {
                try {
                  await api('POST', '/api/models/' + encodeURIComponent(m.id) + '/download', directIn?.value.trim() ? { downloadUrl: directIn.value.trim() } : {});
                  state.models = await api('GET', '/api/models');
                  renderModels();
                  showBanner(`Downloaded ${m.name}.`, 'ok');
                } catch (err) { showBanner(err.message, 'err'); }
              } }) : null
            ])
          ]) : null
        ]);
      })),
      el('div', { class: 'panel', style: 'margin-top:18px' }, el('div', { class: 'panel-row' }, [
        el('h2', { class: 'row-title', style: 'margin-bottom:10px', text: 'Register custom model download' }),
        el('div', { class: 'form-grid' }, [
          el('div', { class: 'field' }, [el('label', { text: 'Model ID' }), idIn]),
          el('div', { class: 'field' }, [el('label', { text: 'Display name' }), nameIn]),
          el('div', { class: 'field' }, [el('label', { text: 'Category' }), catIn]),
          el('div', { class: 'field' }, [el('label', { text: 'Direct HTTPS URL' }), urlIn]),
          el('div', { class: 'field' }, [el('label', { text: 'Usage' }), usageIn]),
          el('div', { class: 'field' }, [el('label', { text: 'License' }), licIn])
        ]),
        el('div', { class: 'row-actions' }, [
          el('span', { class: 'mono muted', text: state.models?.modelsDir || '~/.motion-studio-models' }),
          el('button', { type: 'button', class: 'primary', text: 'Add Model', onclick: async () => {
            try {
              state.models = await api('POST', '/api/models', { id: idIn.value.trim(), name: nameIn.value.trim(), category: catIn.value, downloadUrl: urlIn.value.trim(), usage: usageIn.value.trim(), license: licIn.value.trim() });
              renderModels();
              showBanner(`Added "${idIn.value.trim()}".`, 'ok');
            } catch (err) { showBanner(err.message, 'err'); }
          } })
        ])
      ]))
    ]);
    root.replaceChildren(el('div', { class: 'page-scroll' }, inner));
  }

  // ---- Command Palette ----
  function openCommandPalette() {
    if (!state.token) return;
    cmdSearch.value = '';
    renderCmdList('');
    if (!cmdDialog.open) cmdDialog.showModal();
    cmdSearch.focus();
  }

  function buildCmdEntries() {
    const items = [
      { label: 'New Agent Chat', hint: 'Ctrl+N', run: createNewChat },
      { label: 'New Project from Template', hint: 'Project', run: () => npDialog.showModal() },
      { label: 'View: Studio (Chat + Preview)', hint: 'View', run: () => { state.view = 'studio'; syncChrome(); render(); } },
      { label: 'View: Projects', hint: 'View', run: () => { state.view = 'projects'; syncChrome(); render(); } },
      { label: 'View: IR Workbench', hint: 'View', run: () => { state.view = 'workbench'; syncChrome(); render(); } },
      { label: 'View: Providers & API Keys', hint: 'View', run: () => { state.view = 'providers'; syncChrome(); render(); } },
      { label: 'View: Audio & Music Models', hint: 'View', run: () => { state.view = 'models'; syncChrome(); render(); } },
      { label: 'Run Environment Doctor', hint: '/doctor', run: () => handleSlashCommand('/doctor') },
      { label: 'Switch to Plan Mode (Read-only)', hint: '/plan', run: () => handleSlashCommand('/plan') },
      { label: 'Switch to Build Mode', hint: '/build', run: () => handleSlashCommand('/build') }
    ];
    for (const p of state.overview?.projects || []) {
      items.push({ label: `Open project: ${p.name || p.id}`, hint: p.id, run: async () => { await selectProject(p.id, false); state.view = 'studio'; syncChrome(); render(); } });
    }
    return items;
  }

  function renderCmdList(query) {
    const q = query.trim().toLowerCase();
    const matches = buildCmdEntries().filter(item => !q || item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q));
    cmdList.replaceChildren(...matches.map((item, idx) =>
      el('li', {}, el('button', { type: 'button', 'aria-selected': String(idx === 0), onclick: () => { cmdDialog.close(); item.run(); } }, [
        el('span', { text: item.label }),
        el('span', { class: 'mono muted', text: item.hint })
      ]))
    ));
  }

  cmdSearch.addEventListener('input', () => renderCmdList(cmdSearch.value));
  cmdSearch.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.isComposing || e.keyCode === 229) return;
      cmdList.querySelector('button')?.click();
    }
  });

  // ---- Wire Global Controls ----
  for (const tab of document.querySelectorAll('.nav-tab')) {
    tab.addEventListener('click', () => { state.view = tab.dataset.view; syncChrome(); render(); });
  }
  projectSelect.addEventListener('change', () => selectProject(projectSelect.value));
  document.getElementById('cmd-palette-btn').addEventListener('click', openCommandPalette);
  document.getElementById('inspector-toggle-btn').addEventListener('click', () => { state.inspectorOpen = !state.inspectorOpen; render(); });
  authStatusBtn.addEventListener('click', () => unlockDialog.showModal());
  document.getElementById('np-cancel-btn').addEventListener('click', () => npDialog.close());

  npForm.addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(npForm);
    try {
      const created = await api('POST', '/api/projects', {
        id: String(fd.get('id') || '').trim(),
        name: String(fd.get('name') || '').trim(),
        templateId: String(fd.get('templateId') || 'blank')
      });
      npDialog.close();
      npForm.reset();
      state.overview = await api('GET', '/api/overview');
      await selectProject(created.id, false);
      state.view = 'studio';
      syncChrome();
      render();
      showBanner(`Created project "${created.id}".`, 'ok');
    } catch (err) { showBanner(err.message, 'err'); }
  });

  unlockForm.addEventListener('submit', e => {
    e.preventDefault();
    const tok = unlockInput.value.trim();
    if (!tok) return;
    sessionStorage.setItem(TOKEN_KEY, tok);
    state.token = tok;
    unlockInput.value = '';
    unlockDialog.close();
    bootstrap();
  });

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCommandPalette(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); createNewChat(); }
  });

  // Listen for native menu accelerators from Electron shell
  if (desktop && typeof desktop.onMenuAction === 'function') {
    desktop.onMenuAction(action => {
      if (action === 'command-palette') openCommandPalette();
      else if (action === 'new-chat') createNewChat();
      else if (action === 'new-project') npDialog.showModal();
      else if (action === 'view-providers') { state.view = 'providers'; syncChrome(); render(); }
      else if (action === 'view-models') { state.view = 'models'; syncChrome(); render(); }
      else if (action === 'run-doctor') handleSlashCommand('/doctor');
    });
  }

  bootstrap();
})();
