// Phase 9: Modular Export & Render Queue panel for Motion Studio.
// Uses the authenticated runtime `api(method, url, body)` helper (matches
// editor.js and ai-workspace-ext.js — never issues unauthenticated fetches).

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

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function mountRenderQueueButton({ api, getProjectId = () => '', isUnlocked = () => true, toast = () => {} }) {
  const right = document.querySelector('.wh-right');
  if (!right || document.getElementById('rq-open-btn')) return null;

  let modal = null;
  let pollTimer = null;
  let unlocked = Boolean(isUnlocked());

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function renderQueueContent(container) {
    const projectId = String(getProjectId() || '').trim();
    const listWrap = el('div', { class: 'rq-list' });
    const cacheBar = el('div', { class: 'rq-cache-bar' });
    const statusMsg = el('div', { class: 'rq-status', 'aria-live': 'polite' });

    const qualitySel = el('select', { class: 'rq-select', 'aria-label': 'Render quality' }, [
      el('option', { value: 'draft', text: 'Draft (fast)' }),
      el('option', { value: 'standard', text: 'Standard' }),
      el('option', { value: 'high', text: 'High' }),
      el('option', { value: 'delivery', text: 'Delivery' })
    ]);
    const engineSel = el('select', { class: 'rq-select', 'aria-label': 'Render engine' }, [
      el('option', { value: 'hyperframes', text: 'motion-render (2D/IR)' }),
      el('option', { value: 'threejs', text: 'Three.js (specialist)' }),
      el('option', { value: 'blender', text: 'Blender (specialist)' })
    ]);

    async function refresh() {
      try {
        const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
        const data = await api('GET', `/api/render-jobs${q}`);
        cacheBar.replaceChildren(
          el('span', { text: `Concurrency: ${data.maxConcurrency} · Cache: ${data.cache.count} items (${formatBytes(data.cache.totalBytes)}${data.cache.maxBytes ? ` / ${formatBytes(data.cache.maxBytes)}` : ''})` }),
          el('div', { class: 'row-actions' }, [
            el('button', {
              type: 'button', class: 'rq-btn', text: 'Sweep Stale',
              onclick: async () => {
                try {
                  const out = await api('POST', '/api/render-jobs/sweep', {});
                  const count = Array.isArray(out.stale) ? out.stale.length : Number(out.stale || 0);
                  statusMsg.textContent = count ? `Swept ${count} stale render job(s).` : 'No stale render jobs found.';
                  toast(statusMsg.textContent, 'ok');
                  await refresh();
                } catch (err) { statusMsg.textContent = err.message; }
              }
            }),
            el('button', {
              type: 'button', class: 'rq-btn', text: 'Prune Cache',
              onclick: async () => {
                const out = await api('POST', '/api/render-cache/prune', { targetBytes: 0 });
                statusMsg.textContent = `Pruned ${out.removed} cache items (${formatBytes(out.freedBytes)} freed).`;
                toast(statusMsg.textContent, 'ok');
                await refresh();
              }
            })
          ])
        );
        if (!data.jobs.length) {
          listWrap.replaceChildren(el('p', { class: 'rq-empty', text: 'No render jobs queued yet.' }));
          return;
        }
        listWrap.replaceChildren(...data.jobs.map(job => {
          const logDetails = el('details', { class: 'rq-logs' }, [
            el('summary', { text: `Logs (${(job.logs || []).length})` }),
            el('pre', { text: (job.logs || []).slice(-30).map(l => `[${l.stage}] ${l.level}: ${l.message}`).join('\n') || 'No logs.' })
          ]);
          const actions = el('div', { class: 'rq-job-actions' });
          if (['created', 'validating', 'queued', 'preparing', 'rendering', 'encoding', 'verifying'].includes(job.status)) {
            actions.appendChild(el('button', {
              type: 'button', class: 'rq-btn danger', text: 'Cancel',
              onclick: async () => {
                await api('POST', `/api/render-jobs/${encodeURIComponent(job.id)}/cancel`, {});
                await refresh();
              }
            }));
          }
          if (job.status === 'failed' || job.status === 'cancelled') {
            actions.appendChild(el('button', {
              type: 'button', class: 'rq-btn primary', text: 'Retry',
              onclick: async () => {
                await api('POST', `/api/render-jobs/${encodeURIComponent(job.id)}/retry`, {});
                await refresh();
              }
            }));
          }
          return el('article', { class: `rq-card rq-status-${job.status}` }, [
            el('div', { class: 'rq-card-top' }, [
              el('strong', { text: `${job.projectId} · ${job.engine} (${job.quality})` }),
              el('span', { class: 'rq-badge', text: job.status })
            ]),
            el('div', { class: 'rq-progress-track' }, [
              el('div', { class: 'rq-progress-fill', style: `width:${Math.max(0, Math.min(100, Number(job.progress) || 0))}%` })
            ]),
            el('div', { class: 'rq-meta', text: `Stage: ${job.currentStage}  ·  ${Math.round(Number(job.progress) || 0)}%  ·  Attempt ${job.attempts || 0}` }),
            job.error?.message ? el('div', { class: 'rq-error', text: `${job.error.code || 'ERROR'}: ${job.error.message}` }) : null,
            actions,
            logDetails
          ]);
        }));
      } catch (err) {
        statusMsg.textContent = err.message;
      }
    }

    const enqueueBtn = el('button', {
      type: 'button', class: 'rq-btn primary', text: 'Queue Render',
      onclick: async () => {
        if (!projectId) { statusMsg.textContent = 'Select or open a project first to queue a render.'; return; }
        statusMsg.textContent = 'Queueing render job…';
        try {
          const out = await api('POST', '/api/render-jobs', {
            projectId,
            quality: qualitySel.value,
            engine: engineSel.value
          });
          statusMsg.textContent = out.deduplicated ? `Reused active/completed job ${out.job.id}.` : `Queued job ${out.job.id}.`;
          await refresh();
        } catch (err) {
          statusMsg.textContent = err.message;
        }
      }
    });

    container.replaceChildren(
      el('div', { class: 'rq-toolbar' }, [qualitySel, engineSel, enqueueBtn, el('button', { type: 'button', class: 'rq-btn', text: 'Refresh', onclick: refresh })]),
      statusMsg,
      cacheBar,
      listWrap
    );
    await refresh();
    stopPolling();
    pollTimer = setInterval(() => { if (modal && modal.open) void refresh(); else stopPolling(); }, 2500);
  }

  function openModal() {
    if (!modal) {
      modal = el('dialog', { class: 'rq-dialog', 'aria-label': 'Render Queue and Export' });
      const body = el('div', { class: 'rq-body' });
      modal.appendChild(el('div', { class: 'rq-head' }, [
        el('h2', { text: 'Export & Render Queue' }),
        el('button', { type: 'button', class: 'rq-btn', text: 'Close', onclick: () => { stopPolling(); modal.close(); } })
      ]));
      modal.appendChild(body);
      modal.addEventListener('close', stopPolling);
      document.body.appendChild(modal);
      modal._body = body;
    }
    if (!modal.open) modal.showModal();
    if (!unlocked) {
      stopPolling();
      modal._body.replaceChildren(el('p', {
        class: 'rq-empty',
        text: 'Authentication required. Enter your local Motion Studio runtime token ("Unlock") before viewing or queueing render jobs.'
      }));
      return;
    }
    void renderQueueContent(modal._body);
  }

  const btn = el('button', {
    type: 'button', id: 'rq-open-btn', class: 'wh-pill',
    title: 'Open Export & Render Queue', text: 'Render Queue',
    onclick: openModal
  });
  function setUnlocked(next) {
    unlocked = Boolean(next);
    btn.disabled = !unlocked;
    btn.setAttribute('aria-disabled', String(!unlocked));
    btn.title = unlocked ? 'Open Export & Render Queue' : 'Unlock with your runtime token to access Render Queue.';
    if (!unlocked && modal?.open) { stopPolling(); modal.close(); }
  }
  setUnlocked(unlocked);
  right.appendChild(btn);
  return { open: openModal, setUnlocked };
}
