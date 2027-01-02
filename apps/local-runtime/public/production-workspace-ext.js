// Phase 7: Production Workspace modal (Runs, Specialists, Media Capabilities).
// Connects strictly to real runtime endpoints:
//   /api/production-runs, /api/agent-runs, /api/media-capabilities
// Uses existing Studio design tokens and accessible tab/dialog semantics.

function el(tag, attrs = {}, children = []) {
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

function statusTone(status) {
  if (['completed', 'implemented-verified', 'healthy'].includes(status)) return 'ok';
  if (['waiting_for_approval', 'paused', 'partial', 'implemented-unverified', 'configured'].includes(status)) return 'warn';
  if (['failed', 'cancelled', 'corrupt'].includes(status)) return 'err';
  return '';
}

function formatDuration(sec) {
  const n = Number(sec);
  return Number.isFinite(n) && n > 0 ? `${n.toFixed(1)}s` : '—';
}

export function mountProductionWorkspaceButton({ api, getProjectId = () => '', isUnlocked = () => true, toast = () => {} }) {
  const right = document.querySelector('.wh-right');
  if (!right || document.getElementById('pw-open-btn')) return null;

  let dialog = null;
  let pollTimer = null;
  let unlocked = Boolean(isUnlocked());
  let activeTab = 'runs';

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  async function renderTab(panelHost, tabName, statusLine) {
    const projectId = String(getProjectId() || '').trim();
    try {
      if (tabName === 'runs') {
        const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
        const data = await api('GET', `/api/production-runs${q}`);
        const runs = data.runs || [];
        const toolbar = el('div', { class: 'pw-toolbar' }, [
          el('button', {
            type: 'button', class: 'pw-btn primary', text: 'Reconcile Runs',
            onclick: async () => {
              const out = await api('POST', '/api/production-runs/reconcile', {});
              statusLine.textContent = out.reconciled ? `Reconciled ${out.reconciled} run(s).` : 'All durable runs are up to date.';
              toast(statusLine.textContent, 'ok');
              await renderTab(panelHost, 'runs', statusLine);
            }
          }),
          el('button', { type: 'button', class: 'pw-btn', text: 'Refresh', onclick: () => renderTab(panelHost, 'runs', statusLine) })
        ]);
        if (!runs.length) {
          panelHost.replaceChildren(toolbar, el('p', { class: 'pw-empty', text: 'No durable production runs recorded yet. Start a production from chat to track checkpoints, approvals, and verified delivery receipts here.' }));
          return;
        }
        panelHost.replaceChildren(
          toolbar,
          ...runs.map(run => {
            const pct = Math.max(0, Math.min(100, Number(run.progress) || 0));
            const progLabel = `pw-prog-${run.runId}`;
            const actions = el('div', { class: 'pw-row-actions' });
            if (!['completed', 'cancelled', 'failed'].includes(run.status)) {
              actions.appendChild(el('button', {
                type: 'button', class: 'pw-btn', text: run.status === 'paused' ? 'Resume' : 'Pause',
                onclick: async () => {
                  const act = run.status === 'paused' ? 'resume' : 'pause';
                  await api('POST', `/api/production-runs/${encodeURIComponent(run.runId)}/${act}`, {});
                  await renderTab(panelHost, 'runs', statusLine);
                }
              }));
              actions.appendChild(el('button', {
                type: 'button', class: 'pw-btn danger', text: 'Cancel',
                onclick: async () => {
                  await api('POST', `/api/production-runs/${encodeURIComponent(run.runId)}/cancel`, {});
                  await renderTab(panelHost, 'runs', statusLine);
                }
              }));
            }
            if (run.status === 'failed') {
              actions.appendChild(el('button', {
                type: 'button', class: 'pw-btn primary', text: 'Retry Stage',
                onclick: async () => {
                  await api('POST', `/api/production-runs/${encodeURIComponent(run.runId)}/retry`, {});
                  await renderTab(panelHost, 'runs', statusLine);
                }
              }));
            }
            const pendingApprovals = (run.approvals || []).filter(a => a.status === 'pending');
            const approvalBlocks = pendingApprovals.map(a => el('div', { class: 'pw-approval' }, [
              el('span', { text: `Approval needed: ${a.action}${a.estimatedUsd !== null ? ` (~$${a.estimatedUsd})` : ''}` }),
              el('div', { class: 'pw-row-actions' }, [
                el('button', {
                  type: 'button', class: 'pw-btn primary', text: 'Approve once',
                  onclick: async () => {
                    await api('POST', `/api/production-runs/${encodeURIComponent(run.runId)}/approve`, { approvalId: a.id, decision: 'approved', digest: a.digest });
                    await renderTab(panelHost, 'runs', statusLine);
                  }
                }),
                el('button', {
                  type: 'button', class: 'pw-btn danger', text: 'Deny',
                  onclick: async () => {
                    await api('POST', `/api/production-runs/${encodeURIComponent(run.runId)}/approve`, { approvalId: a.id, decision: 'denied', digest: a.digest });
                    await renderTab(panelHost, 'runs', statusLine);
                  }
                })
              ])
            ]));
            const receipt = run.deliveryReceipt?.verified ? run.deliveryReceipt : null;
            return el('article', { class: 'pw-row' }, [
              el('div', { class: 'pw-row-head' }, [
                el('strong', { text: `${run.projectId || 'blank-workspace'} · ${run.runId}` }),
                el('span', { class: `pw-badge ${statusTone(run.status)}`, text: run.status })
              ]),
              run.brief ? el('p', { class: 'pw-brief', text: run.brief }) : null,
              el('div', { class: 'pw-progress-row' }, [
                el('progress', { id: progLabel, class: 'pw-progress', value: String(pct), max: '100', 'aria-label': `Run progress ${pct}%` }),
                el('span', { class: 'pw-meta', text: `${run.currentStage} · ${pct}%` })
              ]),
              run.lastError?.message ? el('div', { class: 'pw-error', text: `${run.lastError.code || 'ERROR'}: ${run.lastError.message}` }) : null,
              ...approvalBlocks,
              receipt ? el('div', { class: 'pw-receipt' }, [
                el('span', { text: `Verified output: ${receipt.width || '?'}×${receipt.height || '?'} · ${receipt.fps || '?'} fps · ${formatDuration(receipt.durationSeconds)} · ${receipt.videoCodec || '?'}` }),
                el('code', { class: 'pw-hash', text: `sha256: ${String(receipt.sha256 || '').slice(0, 16)}…` })
              ]) : null,
              actions,
              el('details', { class: 'pw-details' }, [
                el('summary', { text: `Events (${(run.events || []).length})` }),
                el('pre', { tabindex: '0', role: 'region', 'aria-label': `Events for ${run.runId}`, text: (run.events || []).slice(-25).map(e => `#${e.seq} ${e.type} · ${e.ts}`).join('\n') || 'No events.' })
              ])
            ]);
          })
        );
        return;
      }

      if (tabName === 'specialists') {
        const data = await api('GET', '/api/agent-runs');
        const runs = data.runs || [];
        const toolbar = el('div', { class: 'pw-toolbar' }, [
          el('button', { type: 'button', class: 'pw-btn', text: 'Refresh', onclick: () => renderTab(panelHost, 'specialists', statusLine) })
        ]);
        if (!runs.length) {
          panelHost.replaceChildren(toolbar, el('p', { class: 'pw-empty', text: 'No specialist agent DAG runs have been spawned yet.' }));
          return;
        }
        panelHost.replaceChildren(
          toolbar,
          ...runs.map(run => el('article', { class: 'pw-row' }, [
            el('div', { class: 'pw-row-head' }, [
              el('strong', { text: run.runId || 'agent-run' }),
              el('span', { class: `pw-badge ${statusTone(run.status)}`, text: run.status || 'unknown' })
            ]),
            el('ul', { class: 'pw-task-list' }, (run.tasks || []).map(t =>
              el('li', { class: 'pw-task-item' }, [
                el('span', { text: `${t.role || t.taskId}: ${t.summary || t.task || ''}` }),
                el('span', { class: `pw-badge ${statusTone(t.status)}`, text: t.status || 'pending' })
              ])
            ))
          ]))
        );
        return;
      }

      // capabilities tab
      const data = await api('GET', '/api/media-capabilities');
      const rows = data.matrix || [];
      panelHost.replaceChildren(
        el('div', { class: 'pw-toolbar' }, [
          el('button', { type: 'button', class: 'pw-btn', text: 'Refresh', onclick: () => renderTab(panelHost, 'capabilities', statusLine) })
        ]),
        el('table', { class: 'pw-table' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', { scope: 'col', text: 'Provider' }),
            el('th', { scope: 'col', text: 'Capabilities' }),
            el('th', { scope: 'col', text: 'Status' }),
            el('th', { scope: 'col', text: 'Cost / Approval' })
          ])]),
          el('tbody', {}, rows.map(row => el('tr', {}, [
            el('td', {}, [el('strong', { text: row.provider }), el('div', { class: 'pw-meta', text: row.notes || '' })]),
            el('td', { text: (row.capabilities || []).join(', ') }),
            el('td', {}, [el('span', { class: `pw-badge ${statusTone(row.status)}`, text: row.status })]),
            el('td', { text: row.paid ? 'Paid (approval required)' : 'Local / free' })
          ])))
        ])
      );
    } catch (err) {
      statusLine.textContent = err.message;
    }
  }

  function openModal() {
    if (!dialog) {
      dialog = el('dialog', { class: 'pw-dialog', closedby: 'any', 'aria-labelledby': 'pw-dialog-title' });
      const statusLine = el('div', { class: 'pw-status', 'aria-live': 'polite' });
      const panelRuns = el('div', { id: 'pw-panel-runs', role: 'tabpanel', 'aria-labelledby': 'pw-tab-runs' });
      const panelSpec = el('div', { id: 'pw-panel-specialists', role: 'tabpanel', 'aria-labelledby': 'pw-tab-specialists', hidden: true });
      const panelCaps = el('div', { id: 'pw-panel-capabilities', role: 'tabpanel', 'aria-labelledby': 'pw-tab-capabilities', hidden: true });
      const panels = { runs: panelRuns, specialists: panelSpec, capabilities: panelCaps };
      const tabDefs = [
        { id: 'runs', label: 'Runs' },
        { id: 'specialists', label: 'Specialists' },
        { id: 'capabilities', label: 'Capabilities' }
      ];
      const tabButtons = tabDefs.map(def => el('button', {
        type: 'button',
        id: `pw-tab-${def.id}`,
        role: 'tab',
        class: 'pw-tab',
        'aria-selected': String(def.id === activeTab),
        text: def.label,
        onclick: () => selectTab(def.id)
      }));

      const tablist = el('div', { class: 'pw-tablist', role: 'tablist', 'aria-label': 'Production workspace views' }, tabButtons);
      tablist.addEventListener('keydown', e => {
        const idx = tabDefs.findIndex(d => d.id === activeTab);
        if (e.key === 'ArrowRight') { e.preventDefault(); const n = (idx + 1) % tabDefs.length; selectTab(tabDefs[n].id, true); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); const n = (idx - 1 + tabDefs.length) % tabDefs.length; selectTab(tabDefs[n].id, true); }
        else if (e.key === 'Home') { e.preventDefault(); selectTab(tabDefs[0].id, true); }
        else if (e.key === 'End') { e.preventDefault(); selectTab(tabDefs[tabDefs.length - 1].id, true); }
      });

      const selectTab = (next, focus = false) => {
        activeTab = next;
        statusLine.textContent = '';
        tabDefs.forEach((d, i) => {
          const isSel = d.id === activeTab;
          tabButtons[i].setAttribute('aria-selected', String(isSel));
          tabButtons[i].setAttribute('tabindex', isSel ? '0' : '-1');
          panels[d.id].hidden = !isSel;
          if (isSel && focus) tabButtons[i].focus();
        });
        if (unlocked) void renderTab(panels[activeTab], activeTab, statusLine);
      };

      const body = el('div', { class: 'pw-body' }, [statusLine, panelRuns, panelSpec, panelCaps]);
      dialog.append(
        el('div', { class: 'pw-head' }, [
          el('h1', { id: 'pw-dialog-title', text: 'Production Workspace' }),
          el('button', { type: 'button', class: 'pw-btn', text: 'Close', onclick: () => { stopPolling(); dialog.close(); } })
        ]),
        tablist,
        body
      );
      dialog.addEventListener('close', stopPolling);
      dialog._panels = panels;
      dialog._status = statusLine;
      dialog._selectTab = selectTab;
      document.body.appendChild(dialog);
    }
    if (!dialog.open) dialog.showModal();
    if (!unlocked) {
      stopPolling();
      dialog._panels[activeTab].replaceChildren(el('p', { class: 'pw-empty', text: 'Unlock with your runtime token to inspect production runs, specialists, and capabilities.' }));
      return;
    }
    dialog._selectTab(activeTab);
    stopPolling();
    pollTimer = setInterval(() => {
      if (dialog?.open && activeTab !== 'capabilities') {
        void renderTab(dialog._panels[activeTab], activeTab, dialog._status);
      }
    }, 3000);
  }

  const btn = el('button', {
    type: 'button', id: 'pw-open-btn', class: 'wh-pill',
    title: 'Open Production Workspace (Runs, Specialists, Capabilities)',
    text: 'Production',
    onclick: openModal
  });
  function setUnlocked(next) {
    unlocked = Boolean(next);
    btn.disabled = !unlocked;
    btn.setAttribute('aria-disabled', String(!unlocked));
    if (!unlocked && dialog?.open) { stopPolling(); dialog.close(); }
  }
  setUnlocked(unlocked);
  right.appendChild(btn);
  return { open: openModal, setUnlocked };
}
