// Phase 7: Modular AI Workspace Controls & Transactional IR Patch Proposals UI.
// Connects directly to real /api/chat/sessions/*, /api/agent-profiles, and
// /api/projects/:id/proposals/* endpoints (zero mocks, zero fake actions).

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

export function buildAiWorkspaceBar({
  api,
  toast,
  state,
  ensureSession,
  sendMessage,
  loadSessionById,
  onProjectUpdated,
  onProviderChanged
}) {
  const wrap = h('div');
  const bar = h('div', { class: 'aiw-bar' });
  const drawer = h('div', { class: 'aiw-drawer', hidden: true });
  wrap.append(bar, drawer);

  let openPanel = null; // null | 'search' | 'proposals' | 'context' | 'attachments'
  let profiles = [];
  let proposals = [];

  const session = state.activeSession || null;
  const projectId = state.activeProjectId || null;
  const llmSlot = (state.providers?.slots || []).find(s => s.id === 'llm');
  const providerEntries = Array.isArray(llmSlot?.entries) && llmSlot.entries.length
    ? llmSlot.entries.map(e => ({ id: e.id, provider: e.provider, label: `${e.label || e.provider} · ${e.provider}${e.model ? ` (${e.model})` : ''}` }))
    : [{ id: llmSlot?.activeEntryId || 'default', provider: llmSlot?.provider || 'openrouter', label: llmSlot?.provider || 'openrouter' }];

  const togglePanel = name => {
    openPanel = openPanel === name ? null : name;
    drawer.hidden = !openPanel;
    if (openPanel) renderDrawer();
  };

  const refreshProposals = async () => {
    if (!projectId) { proposals = []; return; }
    try {
      const res = await api('GET', `/api/projects/${encodeURIComponent(projectId)}/proposals`);
      proposals = res.proposals || [];
      updateBar();
      if (openPanel === 'proposals') renderDrawer();
    } catch { /* ignore when unauthenticated */ }
  };

  const loadProfiles = async () => {
    try {
      const res = await api('GET', '/api/agent-profiles');
      profiles = res.profiles || [];
      updateBar();
    } catch { /* ignore */ }
  };

  const renderDrawer = () => {
    if (openPanel === 'search') {
      const inp = h('input', { type: 'search', placeholder: 'Search all conversation titles and messages…', 'aria-label': 'Search history' });
      const resultsHost = h('div', { style: 'display:flex;flex-direction:column;gap:6px;' });
      const doSearch = async () => {
        try {
          const res = await api('GET', `/api/chat/sessions/search?q=${encodeURIComponent(inp.value.trim())}`);
          const list = res.results || [];
          resultsHost.replaceChildren(
            ...(list.length
              ? list.map(r => h('div', { class: 'aiw-card' }, [
                h('div', { class: 'aiw-card-head' }, [
                  h('strong', { text: r.title || r.id }),
                  h('button', { type: 'button', class: 'btn small', text: 'Open', onclick: () => loadSessionById(r.id) })
                ]),
                r.snippet ? h('span', { class: 'dim', text: r.snippet }) : null
              ]))
              : [h('p', { class: 'dim', style: 'margin:0;', text: 'No matching conversations.' })])
          );
        } catch (err) { toast(err.message, 'err'); }
      };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
      drawer.replaceChildren(
        h('div', { class: 'aiw-search-row' }, [
          inp,
          h('button', { type: 'button', class: 'btn small btn-primary', text: 'Search', onclick: doSearch }),
          h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: () => togglePanel('search') })
        ]),
        resultsHost
      );
      doSearch();
      return;
    }

    if (openPanel === 'context') {
      const ta = h('textarea', { rows: '3', placeholder: 'Custom instructions for this conversation…', 'aria-label': 'Conversation custom instructions' });
      ta.value = session?.customInstructions || '';
      drawer.replaceChildren(
        h('div', { class: 'aiw-card-head' }, [
          h('strong', { text: 'Conversation Custom Instructions' }),
          h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: () => togglePanel('context') })
        ]),
        ta,
        h('div', { class: 'row-actions' }, [
          h('button', { type: 'button', class: 'btn small btn-primary', text: 'Save instructions', onclick: async () => {
            try {
              const s = await ensureSession();
              const res = await api('PATCH', `/api/chat/sessions/${encodeURIComponent(s.id)}/context`, { customInstructions: ta.value });
              state.activeSession = res.session;
              toast('Conversation instructions saved.', 'ok');
            } catch (err) { toast(err.message, 'err'); }
          } })
        ])
      );
      return;
    }

    if (openPanel === 'attachments') {
      const current = Array.isArray(session?.attachments) ? session.attachments : [];
      const nameInp = h('input', { type: 'text', placeholder: 'Label (e.g. Style reference)' });
      const kindSel = h('select', { class: 'aiw-select' }, ['image', 'video', 'audio', 'text', 'asset'].map(k => h('option', { value: k, text: k })));
      const uriInp = h('input', { type: 'text', placeholder: 'Relative asset path or note excerpt' });
      drawer.replaceChildren(
        h('div', { class: 'aiw-card-head' }, [
          h('strong', { text: `Attachments (${current.length})` }),
          h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: () => togglePanel('attachments') })
        ]),
        h('div', { class: 'aiw-search-row' }, [
          nameInp, kindSel, uriInp,
          h('button', { type: 'button', class: 'btn small btn-primary', text: 'Attach', onclick: async () => {
            try {
              const s = await ensureSession();
              const next = [...(s.attachments || []), { name: nameInp.value.trim() || 'ref', kind: kindSel.value, ...(kindSel.value === 'text' ? { excerpt: uriInp.value.trim() } : { uri: uriInp.value.trim() }) }];
              const res = await api('PATCH', `/api/chat/sessions/${encodeURIComponent(s.id)}/context`, { attachments: next });
              state.activeSession = res.session;
              toast('Attachment saved to session.', 'ok');
              renderDrawer();
            } catch (err) { toast(err.message, 'err'); }
          } })
        ]),
        h('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;' }, current.map((att, idx) =>
          h('span', { class: 'aiw-chip' }, [
            `${att.kind}: ${att.name}`,
            h('button', { type: 'button', class: 'me-mini-btn', style: 'width:16px;height:16px;border:0;', text: '×', onclick: async () => {
              const s = await ensureSession();
              const next = (s.attachments || []).filter((_, i) => i !== idx);
              const res = await api('PATCH', `/api/chat/sessions/${encodeURIComponent(s.id)}/context`, { attachments: next });
              state.activeSession = res.session;
              renderDrawer();
            } })
          ])
        ))
      );
      return;
    }

    if (openPanel === 'edit-last') {
      const msgs = state.activeSession?.messages || [];
      const lastUserIdx = [...msgs].map((m, i) => [m?.role, i]).filter(([r]) => r === 'user').pop()?.[1];
      const ta = h('textarea', { rows: '3', 'aria-label': 'Edit last user message' });
      ta.value = lastUserIdx !== undefined ? String(msgs[lastUserIdx].content || '') : '';
      drawer.replaceChildren(
        h('div', { class: 'aiw-card-head' }, [
          h('strong', { text: 'Edit Last User Message' }),
          h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: () => togglePanel('edit-last') })
        ]),
        ta,
        h('div', { class: 'row-actions' }, [
          h('button', { type: 'button', class: 'btn small btn-primary', disabled: lastUserIdx === undefined, text: 'Save & Re-run', onclick: async () => {
            if (!ta.value.trim() || lastUserIdx === undefined) return;
            try {
              const res = await api('POST', `/api/chat/sessions/${encodeURIComponent(state.activeSession.id)}/edit-message`, { index: lastUserIdx, text: ta.value.trim() });
              state.activeSession = res.session;
              openPanel = null; drawer.hidden = true;
              sendMessage(res.prompt);
            } catch (err) { toast(err.message, 'err'); }
          } })
        ])
      );
      return;
    }

    if (openPanel === 'proposals') {
      drawer.replaceChildren(
        h('div', { class: 'aiw-card-head' }, [
          h('strong', { text: projectId ? `IR Change Proposals — ${projectId}` : 'IR Change Proposals (select a project)' }),
          h('div', { class: 'row-actions' }, [
            h('button', { type: 'button', class: 'btn small', text: 'Refresh', onclick: refreshProposals }),
            h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: () => togglePanel('proposals') })
          ])
        ]),
        ...(proposals.length ? proposals.map(p => h('div', { class: 'aiw-card' }, [
          h('div', { class: 'aiw-card-head' }, [
            h('div', { class: 'row-title' }, [
              h('strong', { text: p.summary }),
              h('span', { class: 'tag ' + (p.status === 'applied' ? 'ok' : p.status === 'pending' ? 'warn' : ''), text: p.status }),
              h('span', { class: 'dim mono', text: `r${p.basedOnRevision}${p.appliedRevision ? ` → r${p.appliedRevision}` : ''}` })
            ]),
            h('div', { class: 'row-actions' }, [
              p.status === 'pending' ? h('button', { type: 'button', class: 'btn small btn-primary', text: 'Apply', onclick: async () => {
                try {
                  const res = await api('POST', `/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(p.id)}/apply`, {});
                  if (res.conflict) toast(res.error, 'err');
                  else { toast(`Applied (r${res.revision}).`, 'ok'); if (onProjectUpdated && res.project) onProjectUpdated(res.project); }
                  refreshProposals();
                } catch (err) { toast(err.message, 'err'); }
              } }) : null,
              p.status === 'pending' ? h('button', { type: 'button', class: 'btn small', text: 'Reject', onclick: async () => {
                try {
                  await api('POST', `/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(p.id)}/reject`, {});
                  toast('Proposal rejected.', 'ok');
                  refreshProposals();
                } catch (err) { toast(err.message, 'err'); }
              } }) : null,
              p.status === 'applied' ? h('button', { type: 'button', class: 'btn small', text: 'Undo / Revert', onclick: async () => {
                try {
                  const res = await api('POST', `/api/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(p.id)}/revert`, {});
                  if (res.conflict) toast(res.error, 'err');
                  else { toast(`Reverted (r${res.revision}).`, 'ok'); if (onProjectUpdated && res.project) onProjectUpdated(res.project); }
                  refreshProposals();
                } catch (err) { toast(err.message, 'err'); }
              } }) : null
            ])
          ]),
          p.rationale ? h('span', { class: 'dim', text: p.rationale }) : null,
          ...(p.diffs || []).map(d => h('div', { class: 'aiw-diff' }, [
            h('pre', { class: 'aiw-diff-before', text: `BEFORE (${d.type})\n${JSON.stringify(d.before, null, 2)}` }),
            h('pre', { class: 'aiw-diff-after', text: `AFTER (${d.type})\n${JSON.stringify(d.after, null, 2)}` })
          ]))
        ])) : [h('p', { class: 'dim', style: 'margin:0;', text: 'No IR change proposals yet. Ask the agent to propose edits with propose_ir_patch.' })])
      );
    }
  };

  const updateBar = () => {
    const activeEntryId = state.activeSession?.providerEntryId || llmSlot?.activeEntryId || providerEntries[0]?.id || 'default';
    const provSel = h('select', {
      class: 'aiw-select', 'aria-label': 'Provider profile',
      onchange: async e => {
        try {
          const picked = providerEntries.find(p => p.id === e.target.value) || providerEntries[0];
          const s = await ensureSession();
          const res = await api('PATCH', `/api/chat/sessions/${encodeURIComponent(s.id)}`, {
            provider: picked?.provider || 'openrouter',
            providerEntryId: picked?.id || null
          });
          state.activeSession = res.session;
          if (typeof onProviderChanged === 'function') await onProviderChanged(picked?.id || null);
          toast(`Provider profile: ${picked?.label || e.target.value}`, 'ok');
        } catch (err) { toast(err.message, 'err'); }
      }
    }, providerEntries.map(p => {
      const o = h('option', { value: p.id, text: p.label });
      if (activeEntryId === p.id) o.selected = true;
      return o;
    }));

    const profSel = h('select', {
      class: 'aiw-select', 'aria-label': 'Agent profile',
      onchange: async e => {
        try {
          const s = await ensureSession();
          const res = await api('PATCH', `/api/chat/sessions/${encodeURIComponent(s.id)}/context`, { agentProfileId: e.target.value || null });
          state.activeSession = res.session;
          toast(e.target.value ? `Agent: ${e.target.value}` : 'Agent: Default', 'ok');
        } catch (err) { toast(err.message, 'err'); }
      }
    }, [
      h('option', { value: '', text: 'Default agent' }),
      ...profiles.map(pr => {
        const o = h('option', { value: pr.id, text: pr.name });
        if (state.activeSession?.agentProfileId === pr.id) o.selected = true;
        return o;
      })
    ]);

    const pendingCount = proposals.filter(p => p.status === 'pending').length;
    const msgs = state.activeSession?.messages || [];
    const hasUser = msgs.some(m => m?.role === 'user');
    const attCount = (state.activeSession?.attachments || []).length;

    bar.replaceChildren(
      h('div', { class: 'aiw-group' }, [
        provSel,
        profSel,
        h('button', { type: 'button', class: 'btn small', text: 'Instructions', onclick: () => togglePanel('context') }),
        h('button', { type: 'button', class: 'btn small', text: attCount ? `Attach (${attCount})` : 'Attach', onclick: () => togglePanel('attachments') })
      ]),
      h('div', { class: 'aiw-group' }, [
        h('button', { type: 'button', class: 'btn small', text: 'Search', onclick: () => togglePanel('search') }),
        hasUser ? h('button', { type: 'button', class: 'btn small', disabled: state.streaming, text: 'Edit last', onclick: () => togglePanel('edit-last') }) : null,
        hasUser ? h('button', { type: 'button', class: 'btn small', disabled: state.streaming, text: 'Regenerate', onclick: async () => {
          try {
            const res = await api('POST', `/api/chat/sessions/${encodeURIComponent(state.activeSession.id)}/regenerate`, {});
            state.activeSession = res.session;
            sendMessage(res.prompt);
          } catch (err) { toast(err.message, 'err'); }
        } }) : null,
        h('button', {
          type: 'button',
          class: pendingCount ? 'btn small btn-primary' : 'btn small',
          text: pendingCount ? `Proposals (${pendingCount})` : 'Proposals',
          onclick: () => { togglePanel('proposals'); if (openPanel === 'proposals') refreshProposals(); }
        })
      ])
    );
  };

  updateBar();
  loadProfiles();
  if (projectId) refreshProposals();
  return wrap;
}
