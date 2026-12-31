// Phase 12: Authenticated MCP Governance modal (scoped tokens, audit log,
// motion://project/... resources, prompt templates, Claude Code / Codex guides).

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

export function mountMcpGovernanceButton({ api, getProjectId = () => '', isUnlocked = () => true, toast = () => {} }) {
  const right = document.querySelector('.wh-right');
  if (!right || document.getElementById('mg-open-btn')) return null;

  let modal = null;
  let activeTab = 'tokens';
  let unlocked = Boolean(isUnlocked());

  async function renderTab(container) {
    const status = el('div', { class: 'mg-status', 'aria-live': 'polite' });
    const body = el('div', { class: 'mg-tab-body' });
    const tabs = el('div', { class: 'mg-tabs' }, ['tokens', 'audit', 'resources', 'prompts'].map(tab =>
      el('button', {
        type: 'button',
        class: `mg-tab${activeTab === tab ? ' active' : ''}`,
        text: tab === 'tokens' ? 'Tokens' : tab === 'audit' ? 'Audit Log' : tab === 'resources' ? 'Resources' : 'Prompts & Setup',
        onclick: () => { activeTab = tab; void renderTab(container); }
      })
    ));
    container.replaceChildren(tabs, status, body);

    try {
      if (activeTab === 'tokens') {
        const data = await api('GET', '/api/mcp/tokens');
        const labelInput = el('input', { type: 'text', class: 'mg-input', placeholder: 'Token label (e.g. Claude Reader)' });
        const scopeChecks = ['read', 'write', 'render', 'delete'].map(scope => {
          const cb = el('input', { type: 'checkbox', ...(scope === 'read' ? { checked: true } : {}) });
          return { scope, cb, node: el('label', { class: 'mg-check' }, [cb, scope]) };
        });
        const onceBox = el('div', { class: 'mg-secret-once', hidden: true });
        const createBtn = el('button', {
          type: 'button', class: 'mg-btn primary', text: 'Create Scoped Token',
          onclick: async () => {
            const label = labelInput.value.trim();
            const scopes = scopeChecks.filter(s => s.cb.checked).map(s => s.scope);
            if (!label || !scopes.length) { status.textContent = 'Provide a label and at least one scope.'; return; }
            const projectId = getProjectId();
            const out = await api('POST', '/api/mcp/tokens', {
              label,
              scopes,
              projectIds: projectId ? [projectId] : ['*'],
              rateLimitPerMin: 60
            });
            onceBox.hidden = false;
            onceBox.replaceChildren(
              el('strong', { text: 'Copy now (shown once — stored strictly as SHA-256 hash):' }),
              el('code', { text: out.token })
            );
            toast('Scoped MCP token created.', 'ok');
            labelInput.value = '';
            const refreshed = await api('GET', '/api/mcp/tokens');
            renderTokenList(refreshed.tokens);
          }
        });
        const list = el('div', { class: 'mg-list' });
        const renderTokenList = tokens => {
          if (!tokens.length) {
            list.replaceChildren(el('p', { class: 'mg-empty', text: 'No scoped MCP tokens issued yet.' }));
            return;
          }
          list.replaceChildren(...tokens.map(tok => el('div', { class: 'mg-card' }, [
            el('div', { class: 'mg-card-top' }, [
              el('strong', { text: `${tok.label} (${tok.tokenPrefix})` }),
              el('span', { class: `mg-badge${tok.revoked ? ' revoked' : ''}`, text: tok.revoked ? 'revoked' : tok.scopes.join(', ') })
            ]),
            el('div', { class: 'mg-meta', text: `Projects: ${tok.projectIds.join(', ')} · Rate: ${tok.rateLimitPerMin}/min${tok.expiresAt ? ` · Expires: ${tok.expiresAt}` : ''}${tok.rotatedAt ? ' · Rotated' : ''}` }),
            !tok.revoked ? el('div', { class: 'row-actions' }, [
              el('button', {
                type: 'button', class: 'mg-btn', text: 'Rotate',
                onclick: async () => {
                  try {
                    const out = await api('POST', `/api/mcp/tokens/${encodeURIComponent(tok.id)}/rotate`, {});
                    onceBox.hidden = false;
                    onceBox.replaceChildren(
                      el('strong', { text: `Rotated token for “${tok.label}” (shown once):` }),
                      el('code', { text: out.token })
                    );
                    toast(`Rotated ${tok.label}.`, 'ok');
                    const refreshed = await api('GET', '/api/mcp/tokens');
                    renderTokenList(refreshed.tokens);
                  } catch (err) { status.textContent = err.message; }
                }
              }),
              el('button', {
                type: 'button', class: 'mg-btn danger', text: 'Revoke',
                onclick: async () => {
                  await api('DELETE', `/api/mcp/tokens/${encodeURIComponent(tok.id)}`);
                  toast(`Revoked ${tok.label}.`, 'ok');
                  void renderTab(container);
                }
              })
            ]) : null
          ])));
        };
        body.replaceChildren(
          el('div', { class: 'mg-form' }, [labelInput, el('div', { class: 'mg-checks' }, scopeChecks.map(s => s.node)), createBtn]),
          onceBox,
          list
        );
        renderTokenList(data.tokens || []);
      } else if (activeTab === 'audit') {
        const data = await api('GET', '/api/mcp/audit?limit=50');
        const entries = data.entries || [];
        body.replaceChildren(
          entries.length
            ? el('div', { class: 'mg-list' }, entries.map(e => el('div', { class: 'mg-card' }, [
              el('div', { class: 'mg-card-top' }, [
                el('strong', { text: `${e.toolName} [${e.scope}]` }),
                el('span', { class: `mg-badge${e.allowed ? '' : ' revoked'}`, text: e.allowed ? 'allowed' : `denied: ${e.reason}` })
              ]),
              el('div', { class: 'mg-meta', text: `${e.ts} · Project: ${e.projectId || '-'} · Client: ${e.clientName || '-'}` })
            ])))
            : el('p', { class: 'mg-empty', text: 'No MCP audit events recorded yet.' })
        );
      } else if (activeTab === 'resources') {
        const data = await api('GET', '/api/mcp/resources');
        const resources = data.resources || [];
        const preview = el('pre', { class: 'mg-pre', text: 'Select a resource to inspect.' });
        body.replaceChildren(
          resources.length
            ? el('div', { class: 'mg-list' }, resources.map(r => el('button', {
              type: 'button', class: 'mg-resource-btn', text: r.uri,
              onclick: async () => {
                const res = await api('POST', '/api/mcp/resources/read', { uri: r.uri });
                preview.textContent = JSON.stringify(res.data, null, 2).slice(0, 4000);
              }
            })))
            : el('p', { class: 'mg-empty', text: 'No project resources found yet.' }),
          preview
        );
      } else {
        const [promptsData, guides] = await Promise.all([
          api('GET', '/api/mcp/prompts'),
          api('GET', '/api/mcp/client-guides')
        ]);
        const promptPreview = el('pre', { class: 'mg-pre', text: 'Select “Preview” on any prompt to render it.' });
        body.replaceChildren(
          el('h3', { class: 'mg-subhead', text: 'External Client Setup' }),
          el('pre', { class: 'mg-pre', text: `Claude Code:\n${guides.clients.claudeCode.verify}\n\nCodex config.toml:\n${guides.clients.codex.configToml}` }),
          el('h3', { class: 'mg-subhead', text: `Workflow & Skill Prompts (${(promptsData.prompts || []).length})` }),
          el('div', { class: 'mg-list' }, (promptsData.prompts || []).map(p => el('div', { class: 'mg-card' }, [
            el('div', { class: 'mg-card-top' }, [
              el('strong', { text: p.name }),
              el('button', {
                type: 'button', class: 'mg-btn', text: 'Preview',
                onclick: async () => {
                  try {
                    const out = await api('POST', '/api/mcp/prompts/render', {
                      name: p.name,
                      arguments: getProjectId() ? { projectId: getProjectId() } : {}
                    });
                    promptPreview.textContent = out.text || '';
                  } catch (err) { status.textContent = err.message; }
                }
              })
            ]),
            el('div', { class: 'mg-meta', text: p.description })
          ]))),
          promptPreview
        );
      }
    } catch (err) {
      status.textContent = err.message;
    }
  }

  function openModal() {
    if (!modal) {
      modal = el('dialog', { class: 'mg-dialog', 'aria-label': 'MCP Governance and External Agents' });
      const body = el('div', { class: 'mg-body' });
      modal.appendChild(el('div', { class: 'mg-head' }, [
        el('h2', { text: 'MCP Ecosystem & Tokens' }),
        el('button', { type: 'button', class: 'mg-btn', text: 'Close', onclick: () => modal.close() })
      ]));
      modal.appendChild(body);
      document.body.appendChild(modal);
      modal._body = body;
    }
    if (!modal.open) modal.showModal();
    if (!unlocked) {
      modal._body.replaceChildren(el('p', {
        class: 'mg-empty',
        text: 'Authentication required. Enter your local Motion Studio runtime token ("Unlock") before managing scoped MCP tokens or viewing audit logs.'
      }));
      return;
    }
    void renderTab(modal._body);
  }

  const btn = el('button', {
    type: 'button', id: 'mg-open-btn', class: 'wh-pill',
    title: 'Manage scoped MCP tokens, audit logs, resources & prompts', text: 'MCP Access',
    onclick: openModal
  });
  function setUnlocked(next) {
    unlocked = Boolean(next);
    btn.disabled = !unlocked;
    btn.setAttribute('aria-disabled', String(!unlocked));
    btn.title = unlocked ? 'Manage scoped MCP tokens, audit logs, resources & prompts' : 'Unlock with your runtime token to manage MCP access.';
    if (!unlocked && modal?.open) modal.close();
  }
  setUnlocked(unlocked);
  right.appendChild(btn);
  return { open: openModal, setUnlocked };
}
