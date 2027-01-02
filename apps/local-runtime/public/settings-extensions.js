// Phase 5 modular Settings panes: Integrations (Adapter Registry), Skills Manager
// (3-scope toggles, custom instructions, dynamic selection tester), and Agent Profiles.
// Uses the existing Studio CSS classes & design tokens to preserve WCAG AA contrast.

function makeEl(tag, attrs = {}, children = []) {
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

function statusDotClass(status) {
  if (status === 'enabled') return 'dot ok';
  if (status === 'disabled') return 'dot idle';
  return 'dot';
}

export function buildIntegrationsPane({ api, toast, getActiveProjectId }) {
  const container = makeEl('div', { class: 'settings-card' });
  const listHost = makeEl('div', { class: 'settings-section' }, [makeEl('p', { class: 'dim', text: 'Loading integrations…' })]);
  const extHost = makeEl('div', { class: 'settings-section' });
  let scope = 'global';

  const load = async () => {
    const projectId = scope === 'project' ? getActiveProjectId() : null;
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    try {
      const data = await api('GET', '/api/integrations' + qs);
      renderList(data.adapters || [], data.extensionCatalog || []);
    } catch (err) {
      listHost.replaceChildren(makeEl('p', { class: 'dim', text: 'Failed to load integrations: ' + err.message }));
    }
  };

  const renderList = (adapters, catalog) => {
    const projectId = getActiveProjectId();
    const headerRow = makeEl('div', { class: 'settings-row' }, [
      makeEl('span', { class: 'dim', text: scope === 'project' && projectId ? `Scope: Project (${projectId})` : 'Scope: Global defaults' }),
      makeEl('div', { class: 'row-actions' }, [
        makeEl('button', {
          type: 'button', class: 'btn small', 'aria-pressed': String(scope === 'global'),
          text: 'Global', onclick: () => { scope = 'global'; load(); }
        }),
        makeEl('button', {
          type: 'button', class: 'btn small', 'aria-pressed': String(scope === 'project'),
          disabled: !projectId, title: projectId ? `Override for ${projectId}` : 'Open a project first',
          text: 'Active Project', onclick: () => { scope = 'project'; load(); }
        }),
        makeEl('button', {
          type: 'button', class: 'btn small', text: 'Check All Health',
          onclick: async () => {
            try {
              await api('POST', '/api/integrations/health-all', {});
              toast('Health checks completed.', 'ok');
              load();
            } catch (err) { toast(err.message, 'err'); }
          }
        })
      ])
    ]);

    const rows = adapters.map(adapter => {
      const cfgArea = makeEl('textarea', {
        class: 'mono', rows: '3',
        placeholder: '{}',
        'aria-label': `Config JSON for ${adapter.name}`
      });
      cfgArea.value = JSON.stringify(adapter.config || {}, null, 2);

      const details = makeEl('details', { class: 'settings-details' }, [
        makeEl('summary', { class: 'dim', text: `Details & config (${adapter.capabilities.length} capabilities)` }),
        makeEl('div', { class: 'field' }, [
          makeEl('p', { class: 'dim', text: `Capabilities: ${adapter.capabilities.join(', ')}` }),
          makeEl('p', { class: 'dim', text: `Dependencies: ${(adapter.dependencies || []).join(', ') || 'none'} · License: ${adapter.license || 'unspecified'}` }),
          adapter.documentation ? makeEl('p', { class: 'dim mono', text: `Docs: ${adapter.documentation}` }) : null,
          adapter.health ? makeEl('p', { class: 'dim', text: `Health: ${adapter.health.details || (adapter.health.healthy ? 'OK' : 'Issue')}` }) : null,
          cfgArea,
          makeEl('div', { class: 'row-actions' }, [
            makeEl('button', {
              type: 'button', class: 'btn small', text: 'Save config',
              onclick: async () => {
                try {
                  const config = JSON.parse(cfgArea.value || '{}');
                  await api('POST', `/api/integrations/${encodeURIComponent(adapter.id)}/config`, { config });
                  toast(`Saved config for ${adapter.name}.`, 'ok');
                } catch (err) { toast('Invalid JSON or save failed: ' + err.message, 'err'); }
              }
            })
          ])
        ])
      ]);

      return makeEl('div', { class: 'settings-item-card' }, [
        makeEl('div', { class: 'settings-row' }, [
          makeEl('div', {}, [
            makeEl('div', { class: 'row-title' }, [
              makeEl('span', { class: statusDotClass(adapter.status), 'aria-hidden': 'true' }),
              makeEl('strong', { text: adapter.name }),
              makeEl('span', { class: 'dim mono', text: `v${adapter.version}` }),
              makeEl('span', { class: 'tag', text: adapter.status }),
              adapter.enabledSource === 'project' ? makeEl('span', { class: 'tag', text: 'project override' }) : null
            ]),
            makeEl('p', { class: 'dim', text: adapter.description })
          ]),
          makeEl('div', { class: 'row-actions' }, [
            adapter.enabledSource === 'project' ? makeEl('button', {
              type: 'button', class: 'btn small btn-ghost', text: 'Reset override',
              onclick: async () => {
                const scopeId = getActiveProjectId();
                if (!scopeId) return;
                try {
                  await api('POST', `/api/integrations/${encodeURIComponent(adapter.id)}/override`, { scope: 'project', scopeId });
                  toast(`Reset ${adapter.name} to global default.`, 'ok');
                  load();
                } catch (err) { toast(err.message, 'err'); }
              }
            }) : null,
            makeEl('button', {
              type: 'button', class: 'btn small', text: 'Health',
              onclick: async () => {
                try {
                  const res = await api('POST', `/api/integrations/${encodeURIComponent(adapter.id)}/health`, {});
                  toast(`${adapter.name}: ${res.health?.details || res.health?.healthy}`, res.health?.healthy ? 'ok' : 'err');
                  load();
                } catch (err) { toast(err.message, 'err'); }
              }
            }),
            makeEl('button', {
              type: 'button', class: adapter.enabled ? 'btn small' : 'btn small btn-primary',
              text: adapter.enabled ? 'Disable' : 'Enable',
              onclick: async () => {
                const scopeId = scope === 'project' ? getActiveProjectId() : null;
                try {
                  await api('POST', `/api/integrations/${encodeURIComponent(adapter.id)}/toggle`, { enabled: !adapter.enabled, scope, scopeId });
                  toast(`${adapter.name} ${adapter.enabled ? 'disabled' : 'enabled'} (${scope}).`, 'ok');
                  load();
                } catch (err) { toast(err.message, 'err'); }
              }
            })
          ])
        ]),
        details
      ]);
    });

    listHost.replaceChildren(headerRow, ...rows);
    extHost.replaceChildren(
      makeEl('h2', { text: 'Planned Extensions (Not Installed)' }),
      makeEl('p', { class: 'dim', text: 'These adapter slots are reserved in the SDK catalog for Phase 11 and are not active engines yet.' }),
      ...catalog.map(ext => makeEl('div', { class: 'settings-row' }, [
        makeEl('div', {}, [
          makeEl('strong', { text: ext.name }),
          makeEl('span', { class: 'dim', text: ` — ${ext.description} (${ext.license})` })
        ]),
        makeEl('span', { class: 'tag', text: `Phase ${ext.plannedPhase}` })
      ]))
    );
  };

  container.append(
    makeEl('div', { class: 'settings-head' }, [
      makeEl('div', {}, [
        makeEl('h1', { text: 'Integrations' }),
        makeEl('p', { text: 'Enable or disable modular adapters without deleting projects or assets. Disabling stops routing and dependent skills.' })
      ])
    ]),
    listHost,
    extHost
  );
  load();
  return container;
}

export function buildSkillsRegistryPane({ api, toast, confirmAction, getActiveProjectId, onSkillsChanged }) {
  const container = makeEl('div', { class: 'settings-card' });
  const editorHost = makeEl('div', { class: 'settings-section' });
  const testerHost = makeEl('div', { class: 'settings-section' });
  const listHost = makeEl('div', { class: 'settings-section' }, [makeEl('p', { class: 'dim', text: 'Loading skills…' })]);
  let scope = 'global';
  let editingId = null;

  const skIdIn = makeEl('input', { id: 'sr-skill-id', type: 'text', class: 'mono', placeholder: 'e.g. my-custom-skill', autocomplete: 'off' });
  const skNameIn = makeEl('input', { id: 'sr-skill-name', type: 'text', placeholder: 'Display name' });
  const skDescIn = makeEl('input', { id: 'sr-skill-desc', type: 'text', placeholder: 'When the agent should load this skill' });
  const skBodyIn = makeEl('textarea', { id: 'sr-skill-body', rows: '6', class: 'mono', placeholder: '# Workflow\n\nDescribe the steps, constraints, and checks for this skill.' });
  const editorHeading = makeEl('h2', { text: 'Add Skill' });
  const saveBtn = makeEl('button', { type: 'button', class: 'btn small btn-primary', text: 'Create skill' });
  const cancelEditBtn = makeEl('button', { type: 'button', class: 'btn small', text: 'Cancel', hidden: true });
  const deleteEditBtn = makeEl('button', { type: 'button', class: 'btn small btn-danger', text: 'Delete skill', hidden: true });

  const resetEditor = () => {
    editingId = null;
    skIdIn.value = '';
    skIdIn.disabled = false;
    skNameIn.value = '';
    skDescIn.value = '';
    skBodyIn.value = '';
    editorHeading.textContent = 'Add Skill';
    saveBtn.textContent = 'Create skill';
    cancelEditBtn.hidden = true;
    deleteEditBtn.hidden = true;
  };

  const openSkillForEdit = async id => {
    try {
      const res = await api('GET', '/api/skills/' + encodeURIComponent(id));
      const sk = res.skill || {};
      editingId = sk.id || id;
      skIdIn.value = editingId;
      skIdIn.disabled = true;
      skNameIn.value = sk.name || editingId;
      skDescIn.value = sk.description || '';
      skBodyIn.value = sk.body || '';
      editorHeading.textContent = `Modify Skill: ${editingId}`;
      saveBtn.textContent = 'Save changes';
      cancelEditBtn.hidden = false;
      deleteEditBtn.hidden = false;
      editorHost.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      skNameIn.focus();
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  const confirmAndDeleteSkill = async id => {
    const ok = typeof confirmAction === 'function'
      ? await confirmAction({
        title: `Delete skill “${id}”?`,
        message: `Permanently removes skills/${id}/SKILL.md from disk.`,
        confirmLabel: 'Delete skill'
      })
      : false;
    if (!ok) return;
    try {
      const res = await api('DELETE', '/api/skills/' + encodeURIComponent(id));
      if (editingId === id) resetEditor();
      if (typeof onSkillsChanged === 'function') onSkillsChanged(res.skills || []);
      toast(`Deleted skill "${id}".`, 'ok');
      load();
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  cancelEditBtn.addEventListener('click', resetEditor);
  deleteEditBtn.addEventListener('click', () => { if (editingId) void confirmAndDeleteSkill(editingId); });
  saveBtn.addEventListener('click', async () => {
    const rawId = (editingId || skIdIn.value).trim().toLowerCase();
    if (!rawId) { toast('Skill ID is required (2-64 lowercase letters, digits, or hyphens).', 'err'); skIdIn.focus(); return; }
    saveBtn.disabled = true;
    try {
      const payload = {
        id: rawId,
        name: skNameIn.value.trim() || rawId,
        description: skDescIn.value.trim(),
        body: skBodyIn.value
      };
      const res = editingId
        ? await api('PUT', '/api/skills/' + encodeURIComponent(editingId), payload)
        : await api('POST', '/api/skills', payload);
      if (typeof onSkillsChanged === 'function') onSkillsChanged(res.skills || []);
      toast(editingId ? `Updated skill "${rawId}".` : `Created skill "${rawId}".`, 'ok');
      if (!editingId) resetEditor();
      load();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      saveBtn.disabled = false;
    }
  });

  editorHost.append(
    makeEl('div', { class: 'settings-row' }, [
      editorHeading,
      makeEl('button', { type: 'button', class: 'btn small', text: '+ New skill', onclick: () => { resetEditor(); skIdIn.focus(); } })
    ]),
    makeEl('div', { class: 'form-grid' }, [
      makeEl('div', { class: 'field' }, [makeEl('label', { for: 'sr-skill-id', text: 'Skill ID (folder under skills/)' }), skIdIn]),
      makeEl('div', { class: 'field' }, [makeEl('label', { for: 'sr-skill-name', text: 'Name' }), skNameIn]),
      makeEl('div', { class: 'field full' }, [makeEl('label', { for: 'sr-skill-desc', text: 'Description' }), skDescIn]),
      makeEl('div', { class: 'field full' }, [makeEl('label', { for: 'sr-skill-body', text: 'SKILL.md body' }), skBodyIn])
    ]),
    makeEl('div', { class: 'row-actions' }, [saveBtn, cancelEditBtn, deleteEditBtn])
  );

  const taskInput = makeEl('input', { type: 'text', placeholder: 'e.g. Create kinetic typography with EffectCraft VFX' });
  const previewOut = makeEl('div', { class: 'dim' });

  testerHost.append(
    makeEl('h2', { text: 'Dynamic Skill Packing Tester' }),
    makeEl('p', { class: 'dim', text: 'Preview which enabled skills match a task intent and why unrelated skills stay unloaded.' }),
    makeEl('div', { class: 'settings-row' }, [
      taskInput,
      makeEl('button', {
        type: 'button', class: 'btn small btn-primary', text: 'Test selection',
        onclick: async () => {
          try {
            const res = await api('POST', '/api/skills/preview-selection', { task: taskInput.value, projectId: getActiveProjectId() });
            previewOut.textContent = res.selected?.length
              ? `Loaded (${res.totalBytes} B): ` + res.summary.join(' | ')
              : 'No skills matched this task.';
          } catch (err) { toast(err.message, 'err'); }
        }
      })
    ]),
    previewOut
  );

  const load = async () => {
    const projectId = scope === 'project' ? getActiveProjectId() : null;
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    try {
      const data = await api('GET', '/api/skills/registry' + qs);
      const rows = (data.skills || []).map(skill => {
        const customArea = makeEl('textarea', {
          rows: '2',
          placeholder: 'Optional custom instructions appended when this skill loads…',
          'aria-label': `Custom instructions for ${skill.name}`
        });
        customArea.value = skill.customInstructions || '';
        return makeEl('div', { class: 'settings-item-card' }, [
          makeEl('div', { class: 'settings-row' }, [
            makeEl('div', {}, [
              makeEl('div', { class: 'row-title' }, [
                makeEl('span', { class: skill.enabled ? 'dot ok' : 'dot idle', 'aria-hidden': 'true' }),
                makeEl('strong', { text: skill.name }),
                makeEl('span', { class: 'dim mono', text: `v${skill.version}` }),
                skill.adapterId ? makeEl('span', { class: 'tag mono', text: skill.adapterId }) : null,
                skill.deprecated ? makeEl('span', { class: 'tag', text: 'deprecated' }) : null,
                skill.enabledSource === 'project' ? makeEl('span', { class: 'tag', text: 'project override' }) : null
              ]),
              makeEl('p', { class: 'dim', text: skill.description })
            ]),
            makeEl('div', { class: 'row-actions' }, [
              makeEl('button', {
                type: 'button', class: 'btn small', text: 'Edit',
                onclick: () => openSkillForEdit(skill.id)
              }),
              makeEl('button', {
                type: 'button', class: 'btn small btn-danger', text: 'Delete',
                onclick: () => confirmAndDeleteSkill(skill.id)
              }),
              skill.enabledSource === 'project' ? makeEl('button', {
                type: 'button', class: 'btn small btn-ghost', text: 'Reset override',
                onclick: async () => {
                  const scopeId = getActiveProjectId();
                  if (!scopeId) return;
                  try {
                    await api('POST', `/api/skills/${encodeURIComponent(skill.id)}/override`, { scope: 'project', scopeId });
                    toast(`Reset ${skill.id} to global default.`, 'ok');
                    load();
                  } catch (err) { toast(err.message, 'err'); }
                }
              }) : null,
              makeEl('button', {
                type: 'button', class: skill.enabled ? 'btn small' : 'btn small btn-primary',
                text: skill.enabled ? 'Disable' : 'Enable',
                onclick: async () => {
                  const scopeId = scope === 'project' ? getActiveProjectId() : null;
                  try {
                    await api('POST', `/api/skills/${encodeURIComponent(skill.id)}/toggle`, { enabled: !skill.enabled, scope, scopeId });
                    toast(`Skill ${skill.id} ${skill.enabled ? 'disabled' : 'enabled'} (${scope}).`, 'ok');
                    load();
                  } catch (err) { toast(err.message, 'err'); }
                }
              })
            ])
          ]),
          makeEl('details', { class: 'settings-details' }, [
            makeEl('summary', { class: 'dim', text: `Custom instructions & triggers` }),
            makeEl('div', { class: 'field' }, [
              makeEl('p', { class: 'dim', text: `Triggers: ${(skill.triggers || []).join(', ') || 'none'}` }),
              customArea,
              makeEl('div', { class: 'row-actions' }, [
                makeEl('button', {
                  type: 'button', class: 'btn small', text: 'Save instructions',
                  onclick: async () => {
                    const scopeId = scope === 'project' ? getActiveProjectId() : null;
                    try {
                      await api('PUT', `/api/skills/${encodeURIComponent(skill.id)}/instructions`, { text: customArea.value, scope, scopeId });
                      toast(`Saved instructions for ${skill.id}.`, 'ok');
                      load();
                    } catch (err) { toast(err.message, 'err'); }
                  }
                })
              ])
            ])
          ])
        ]);
      });

      const pid = getActiveProjectId();
      listHost.replaceChildren(
        makeEl('div', { class: 'settings-row' }, [
          makeEl('span', { class: 'dim', text: scope === 'project' && pid ? `Scope: Project (${pid})` : 'Scope: Global defaults' }),
          makeEl('div', { class: 'row-actions' }, [
            makeEl('button', { type: 'button', class: 'btn small', 'aria-pressed': String(scope === 'global'), text: 'Global', onclick: () => { scope = 'global'; load(); } }),
            makeEl('button', { type: 'button', class: 'btn small', 'aria-pressed': String(scope === 'project'), disabled: !pid, text: 'Active Project', onclick: () => { scope = 'project'; load(); } })
          ])
        ]),
        ...rows
      );
    } catch (err) {
      listHost.replaceChildren(makeEl('p', { class: 'dim', text: 'Failed to load skills: ' + err.message }));
    }
  };

  container.append(
    makeEl('div', { class: 'settings-head' }, [
      makeEl('div', {}, [
        makeEl('h1', { text: 'Skills Manager' }),
        makeEl('p', { text: 'Add, modify, delete, or toggle skills across global and project scopes. Existing frontmatter metadata is preserved on save.' })
      ])
    ]),
    editorHost,
    testerHost,
    listHost
  );
  load();
  return container;
}

export function buildAgentProfilesPane({ api, toast }) {
  const container = makeEl('div', { class: 'settings-card' });
  const formHost = makeEl('div', { class: 'settings-section' });
  const listHost = makeEl('div', { class: 'settings-section' }, [makeEl('p', { class: 'dim', text: 'Loading profiles…' })]);

  const idInput = makeEl('input', { type: 'text', class: 'mono', placeholder: 'social-shorts' });
  const nameInput = makeEl('input', { type: 'text', placeholder: 'Social Shorts Director' });
  const descInput = makeEl('input', { type: 'text', placeholder: 'Short vertical motion ads' });
  const modeSel = makeEl('select', {}, [
    makeEl('option', { value: 'plan', text: 'plan (read-only)' }),
    makeEl('option', { value: 'build', text: 'build (execute)' })
  ]);
  const instrInput = makeEl('textarea', { rows: '3', placeholder: 'Custom specialist instructions…' });

  formHost.append(
    makeEl('h2', { text: 'Create / Update Profile' }),
    makeEl('div', { class: 'form-grid' }, [
      makeEl('div', { class: 'field' }, [makeEl('label', { text: 'Profile ID' }), idInput]),
      makeEl('div', { class: 'field' }, [makeEl('label', { text: 'Display name' }), nameInput]),
      makeEl('div', { class: 'field' }, [makeEl('label', { text: 'Description' }), descInput]),
      makeEl('div', { class: 'field' }, [makeEl('label', { text: 'Default mode' }), modeSel])
    ]),
    makeEl('div', { class: 'field' }, [makeEl('label', { text: 'Instructions' }), instrInput]),
    makeEl('div', { class: 'row-actions' }, [
      makeEl('button', {
        type: 'button', class: 'btn small btn-primary', text: 'Save profile',
        onclick: async () => {
          try {
            await api('POST', '/api/agent-profiles', {
              id: idInput.value.trim(),
              name: nameInput.value.trim(),
              description: descInput.value.trim(),
              defaultMode: modeSel.value,
              instructions: instrInput.value.trim()
            });
            toast('Agent profile saved.', 'ok');
            idInput.value = ''; nameInput.value = ''; descInput.value = ''; instrInput.value = '';
            load();
          } catch (err) { toast(err.message, 'err'); }
        }
      })
    ])
  );

  const load = async () => {
    try {
      const data = await api('GET', '/api/agent-profiles');
      const rows = (data.profiles || []).map(profile => makeEl('div', { class: 'settings-item-card' }, [
        makeEl('div', { class: 'settings-row' }, [
          makeEl('div', {}, [
            makeEl('div', { class: 'row-title' }, [
              makeEl('strong', { text: profile.name }),
              makeEl('span', { class: 'dim mono', text: profile.id }),
              makeEl('span', { class: 'tag', text: profile.defaultMode }),
              profile.builtin ? makeEl('span', { class: 'tag', text: profile.customized ? 'built-in (customized)' : 'built-in' }) : makeEl('span', { class: 'tag', text: 'custom' })
            ]),
            makeEl('p', { class: 'dim', text: profile.description })
          ]),
          makeEl('div', { class: 'row-actions' }, [
            makeEl('button', {
              type: 'button', class: 'btn small', text: 'Edit',
              onclick: () => {
                idInput.value = profile.id;
                nameInput.value = profile.name;
                descInput.value = profile.description || '';
                modeSel.value = profile.defaultMode || 'build';
                instrInput.value = profile.instructions || '';
              }
            }),
            (!profile.builtin || profile.customized) ? makeEl('button', {
              type: 'button', class: 'btn small', text: profile.builtin ? 'Reset' : 'Delete',
              onclick: async () => {
                try {
                  await api('DELETE', `/api/agent-profiles/${encodeURIComponent(profile.id)}`);
                  toast(profile.builtin ? 'Profile reset to default.' : 'Profile deleted.', 'ok');
                  load();
                } catch (err) { toast(err.message, 'err'); }
              }
            }) : null
          ])
        ]),
        makeEl('p', { class: 'dim', text: profile.instructions })
      ]));
      listHost.replaceChildren(...rows);
    } catch (err) {
      listHost.replaceChildren(makeEl('p', { class: 'dim', text: 'Failed to load profiles: ' + err.message }));
    }
  };

  container.append(
    makeEl('div', { class: 'settings-head' }, [
      makeEl('div', {}, [
        makeEl('h1', { text: 'Agent Profiles' }),
        makeEl('p', { text: 'Manage built-in specialist profiles and custom instruction personas. Profiles never bypass platform security rules.' })
      ])
    ]),
    formHost,
    listHost
  );
  load();
  return container;
}

export function buildMcpTokensAndExposureSection({ api, toast, confirmAction, copyText, getActiveProjectId }) {
  const root = makeEl('div', { style: 'display:flex;flex-direction:column;gap:0;' });

  // ---- Scoped Tokens (Generate / Rotate / Revoke) ----
  const tokensSection = makeEl('div', { class: 'settings-section' });
  const tokensListHost = makeEl('div', { style: 'display:flex;flex-direction:column;gap:8px;' }, [makeEl('p', { class: 'dim', text: 'Loading scoped tokens…' })]);
  const onceHost = makeEl('div', { class: 'mg-secret-once', hidden: true });
  const labelInput = makeEl('input', { type: 'text', placeholder: 'e.g. Claude Code Editor', autocomplete: 'off', 'aria-label': 'Token label' });
  const rateInput = makeEl('input', { type: 'number', min: '1', max: '600', value: '60', 'aria-label': 'Rate limit per minute' });
  const ttlInput = makeEl('input', { type: 'number', min: '0', max: '8760', placeholder: 'No expiry (0)', 'aria-label': 'TTL hours' });
  const projectScopeSel = makeEl('select', { 'aria-label': 'Project access scope' }, [
    makeEl('option', { value: '*', text: 'All projects (*)' })
  ]);
  const activePid = getActiveProjectId?.();
  if (activePid) projectScopeSel.appendChild(makeEl('option', { value: activePid, text: `Only: ${activePid}` }));
  const scopeChecks = ['read', 'write', 'render', 'delete'].map(scope => {
    const cb = makeEl('input', { type: 'checkbox', ...(scope === 'read' ? { checked: true } : {}) });
    return { scope, cb, node: makeEl('label', { class: 'mg-check' }, [cb, scope]) };
  });

  const showOnceSecret = (heading, plaintext) => {
    onceHost.hidden = false;
    onceHost.replaceChildren(
      makeEl('div', { class: 'settings-row' }, [
        makeEl('strong', { text: heading }),
        makeEl('div', { class: 'row-actions' }, [
          makeEl('button', { type: 'button', class: 'btn small btn-primary', text: 'Copy token', onclick: () => copyText(plaintext, 'Token copied to clipboard.') }),
          makeEl('button', { type: 'button', class: 'btn small btn-ghost', text: 'Dismiss', onclick: () => { onceHost.hidden = true; onceHost.replaceChildren(); } })
        ])
      ]),
      makeEl('code', { text: plaintext })
    );
  };

  const loadTokens = async () => {
    try {
      const data = await api('GET', '/api/mcp/tokens');
      const items = data.tokens || [];
      if (!items.length) {
        tokensListHost.replaceChildren(makeEl('p', { class: 'dim', style: 'margin:0;font-size:12.5px', text: 'No scoped mst_* tokens created yet. Generate one below for Claude Code, Codex, or other external agents.' }));
        return;
      }
      tokensListHost.replaceChildren(...items.map(tok => makeEl('div', { class: 'settings-item-card' }, [
        makeEl('div', { class: 'settings-row' }, [
          makeEl('div', {}, [
            makeEl('div', { class: 'row-title' }, [
              makeEl('strong', { text: tok.label }),
              makeEl('code', { class: 'dim mono', text: tok.tokenPrefix }),
              makeEl('span', { class: 'tag ' + (tok.revoked ? 'err' : 'ok'), text: tok.revoked ? 'revoked' : tok.scopes.join(', ') })
            ]),
            makeEl('div', {
              class: 'dim',
              style: 'font-size:11.5px;margin-top:2px',
              text: `Projects: ${tok.projectIds.join(', ')} · Rate: ${tok.rateLimitPerMin}/min` +
                (tok.expiresAt ? ` · Expires: ${tok.expiresAt}` : '') +
                (tok.rotatedAt ? ` · Rotated: ${tok.rotatedAt}` : '') +
                (tok.lastUsedAt ? ` · Last used: ${tok.lastUsedAt}` : '')
            })
          ]),
          !tok.revoked ? makeEl('div', { class: 'row-actions' }, [
            makeEl('button', {
              type: 'button', class: 'btn small', text: 'Rotate',
              onclick: async () => {
                const ok = await confirmAction({
                  title: `Rotate token “${tok.label}”?`,
                  message: 'Immediately invalidates the previous secret hash and generates a new mst_* token shown once.',
                  confirmLabel: 'Rotate token'
                });
                if (!ok) return;
                try {
                  const res = await api('POST', `/api/mcp/tokens/${encodeURIComponent(tok.id)}/rotate`, {});
                  showOnceSecret(`Rotated token for “${tok.label}” (shown once — stored as SHA-256 hash):`, res.token);
                  toast(`Rotated ${tok.label}.`, 'ok');
                  loadTokens();
                } catch (err) { toast(err.message, 'err'); }
              }
            }),
            makeEl('button', {
              type: 'button', class: 'btn small btn-danger', text: 'Revoke',
              onclick: async () => {
                const ok = await confirmAction({
                  title: `Revoke token “${tok.label}”?`,
                  message: 'Any external agent using this token will immediately lose access.',
                  confirmLabel: 'Revoke'
                });
                if (!ok) return;
                try {
                  await api('DELETE', `/api/mcp/tokens/${encodeURIComponent(tok.id)}`);
                  toast(`Revoked ${tok.label}.`, 'ok');
                  loadTokens();
                } catch (err) { toast(err.message, 'err'); }
              }
            })
          ]) : null
        ])
      ])));
    } catch (err) {
      tokensListHost.replaceChildren(makeEl('p', { class: 'dim', text: 'Failed to load tokens: ' + err.message }));
    }
  };

  tokensSection.append(
    makeEl('div', { class: 'settings-row' }, [
      makeEl('h2', { class: 'settings-section-title', text: 'Scoped MCP Access Tokens (Generate & Rotate)' }),
      makeEl('button', { type: 'button', class: 'btn small', text: 'Refresh', onclick: loadTokens })
    ]),
    makeEl('p', { class: 'settings-row-desc', text: 'Create least-privilege mst_* tokens scoped to specific permissions and projects. Plaintext secrets are shown once and stored strictly as SHA-256 hashes.' }),
    makeEl('div', { class: 'settings-item-card' }, [
      makeEl('div', { class: 'form-grid' }, [
        makeEl('div', { class: 'field' }, [makeEl('label', { text: 'Token label' }), labelInput]),
        makeEl('div', { class: 'field' }, [makeEl('label', { text: 'Project scope' }), projectScopeSel]),
        makeEl('div', { class: 'field' }, [makeEl('label', { text: 'Rate limit (/min)' }), rateInput]),
        makeEl('div', { class: 'field' }, [makeEl('label', { text: 'Expiry (hours, 0 = none)' }), ttlInput])
      ]),
      makeEl('div', { class: 'mg-checks' }, scopeChecks.map(s => s.node)),
      makeEl('div', { class: 'row-actions' }, [
        makeEl('button', {
          type: 'button', class: 'btn small btn-primary', text: 'Generate Token',
          onclick: async () => {
            const label = labelInput.value.trim();
            const scopes = scopeChecks.filter(s => s.cb.checked).map(s => s.scope);
            if (!label || !scopes.length) { toast('Enter a label and select at least one scope.', 'err'); return; }
            try {
              const ttl = Number(ttlInput.value);
              const out = await api('POST', '/api/mcp/tokens', {
                label,
                scopes,
                projectIds: [projectScopeSel.value || '*'],
                rateLimitPerMin: Number(rateInput.value) || 60,
                ...(Number.isFinite(ttl) && ttl > 0 ? { ttlHours: ttl } : {})
              });
              showOnceSecret(`New token for “${label}” (shown once — stored as SHA-256 hash):`, out.token);
              labelInput.value = '';
              toast('Scoped MCP token generated.', 'ok');
              loadTokens();
            } catch (err) { toast(err.message, 'err'); }
          }
        })
      ])
    ]),
    onceHost,
    tokensListHost
  );

  // ---- External Agent Knowledge & Skill Sharing ----
  const expSection = makeEl('div', { class: 'settings-section' });
  const expBody = makeEl('div', { style: 'display:flex;flex-direction:column;gap:10px;' }, [makeEl('p', { class: 'dim', text: 'Loading MCP sharing settings…' })]);

  const loadExposure = async () => {
    try {
      const data = await api('GET', '/api/mcp/exposure');
      const s = data.settings || {};
      const allSkills = data.availableSkills || [];
      const excluded = new Set(s.excludedSkills || []);

      const cbInstr = makeEl('input', { type: 'checkbox', ...(s.shareInstructions !== false ? { checked: true } : {}) });
      const cbGuide = makeEl('input', { type: 'checkbox', ...(s.shareOverviewGuide !== false ? { checked: true } : {}) });
      const cbTools = makeEl('input', { type: 'checkbox', ...(s.shareToolsCatalog !== false ? { checked: true } : {}) });
      const cbSkills = makeEl('input', { type: 'checkbox', ...(s.shareSkills !== false ? { checked: true } : {}) });
      const customTa = makeEl('textarea', { rows: '3', placeholder: 'Optional addendum sent to every connected external MCP agent (cannot override security rules)…', 'aria-label': 'External MCP custom instructions' });
      customTa.value = s.customInstructions || '';
      const previewPre = makeEl('pre', { class: 'code-pre', text: data.previewInstructions || '(Server instructions disabled.)' });

      const engState = s.enabledEngines || {};
      const engDefs = [
        ['motionStudio', 'Motion Studio (IR / motion-render)'],
        ['effectcraft', 'EffectCraft (VFX & compositing)'],
        ['filmcraft', 'FilmCraft (editorial & export)'],
        ['blender', 'Blender (3D & Grease Pencil rigs)'],
        ['sculta', 'Sculta (optional 3D CAD props)']
      ];
      const engineChecks = engDefs.map(([key, label]) => {
        const isChecked = key === 'sculta' ? engState.sculta === true : engState[key] !== false;
        const cb = makeEl('input', { type: 'checkbox', ...(isChecked ? { checked: true } : {}) });
        return { key, cb, node: makeEl('label', { class: 'mg-check' }, [cb, label]) };
      });
      const skillChecks = allSkills.map(sk => {
        const cb = makeEl('input', { type: 'checkbox', ...(!excluded.has(sk.id) ? { checked: true } : {}) });
        return { id: sk.id, cb, node: makeEl('label', { class: 'mg-check', title: sk.description || '' }, [cb, sk.id]) };
      });

      expBody.replaceChildren(
        makeEl('div', { class: 'settings-item-card' }, [
          makeEl('label', { class: 'mg-check' }, [cbInstr, 'Send handshake instructions describing Motion Studio & tool workflow']),
          makeEl('label', { class: 'mg-check' }, [cbGuide, 'Expose overview guide resource (motion://guide/overview)']),
          makeEl('label', { class: 'mg-check' }, [cbTools, 'Expose tool catalog guide resource (motion://guide/tools)']),
          makeEl('label', { class: 'mg-check' }, [cbSkills, 'Expose skills as MCP resources (motion://skills/*) & prompts (skill-*)']),
          makeEl('div', { class: 'field' }, [
            makeEl('label', { text: 'Allowed engines for external MCP agents (user choice)' }),
            makeEl('div', { class: 'mg-checks' }, engineChecks.map(x => x.node))
          ]),
          skillChecks.length ? makeEl('div', { class: 'field' }, [
            makeEl('label', { text: 'Included skills for external agents' }),
            makeEl('div', { class: 'mg-checks' }, skillChecks.map(x => x.node))
          ]) : null,
          makeEl('div', { class: 'field' }, [
            makeEl('label', { text: 'Custom external-agent instructions' }),
            customTa
          ]),
          makeEl('div', { class: 'row-actions' }, [
            makeEl('button', {
              type: 'button', class: 'btn small btn-primary', text: 'Save sharing settings',
              onclick: async () => {
                try {
                  const nextExcluded = skillChecks.filter(x => !x.cb.checked).map(x => x.id);
                  const nextEngines = Object.fromEntries(engineChecks.map(x => [x.key, x.cb.checked]));
                  const saved = await api('PUT', '/api/mcp/exposure', {
                    shareInstructions: cbInstr.checked,
                    shareOverviewGuide: cbGuide.checked,
                    shareToolsCatalog: cbTools.checked,
                    shareSkills: cbSkills.checked,
                    excludedSkills: nextExcluded,
                    enabledEngines: nextEngines,
                    customInstructions: customTa.value
                  });
                  previewPre.textContent = saved.previewInstructions || '(Server instructions disabled.)';
                  toast('External MCP sharing settings saved (takes effect immediately).', 'ok');
                } catch (err) { toast(err.message, 'err'); }
              }
            })
          ])
        ]),
        makeEl('details', { class: 'settings-details' }, [
          makeEl('summary', { class: 'dim', text: 'Preview handshake instructions sent to external agents' }),
          previewPre
        ])
      );
    } catch (err) {
      expBody.replaceChildren(makeEl('p', { class: 'dim', text: 'Failed to load MCP sharing settings: ' + err.message }));
    }
  };

  expSection.append(
    makeEl('h2', { class: 'settings-section-title', text: 'External Agent Guides & Skill Sharing' }),
    makeEl('p', { class: 'settings-row-desc', text: 'Control which workflow guides, tool instructions, and skills Motion Studio exposes automatically over MCP (stdio and HTTP /mcp).' }),
    expBody
  );

  // ---- Audit Log ----
  const auditSection = makeEl('div', { class: 'settings-section' });
  const auditList = makeEl('div', { style: 'display:flex;flex-direction:column;gap:6px;' }, [makeEl('p', { class: 'dim', text: 'Loading audit log…' })]);
  const loadAudit = async () => {
    try {
      const data = await api('GET', '/api/mcp/audit?limit=25');
      const entries = data.entries || [];
      if (!entries.length) {
        auditList.replaceChildren(makeEl('p', { class: 'dim', style: 'margin:0;font-size:12.5px', text: 'No MCP audit events recorded yet.' }));
        return;
      }
      auditList.replaceChildren(...entries.map(e => makeEl('div', { class: 'kv-row', style: 'border:1px solid var(--line);border-radius:var(--r-sm);background:var(--elevated)' }, [
        makeEl('div', { class: 'row-title' }, [
          makeEl('span', { class: 'tag ' + (e.allowed ? 'ok' : 'err'), text: e.allowed ? 'allowed' : `denied: ${e.reason}` }),
          makeEl('strong', { class: 'mono', style: 'font-size:12px', text: `${e.toolName} [${e.scope}]` })
        ]),
        makeEl('span', { class: 'dim mono', style: 'font-size:11px', text: `${e.clientName || '-'} · ${e.projectId || '-'} · ${e.ts}` })
      ])));
    } catch (err) {
      auditList.replaceChildren(makeEl('p', { class: 'dim', text: 'Failed to load audit log: ' + err.message }));
    }
  };
  auditSection.append(
    makeEl('div', { class: 'settings-row' }, [
      makeEl('h2', { class: 'settings-section-title', text: 'Recent MCP Audit Log' }),
      makeEl('button', { type: 'button', class: 'btn small', text: 'Refresh', onclick: loadAudit })
    ]),
    auditList
  );

  // ---- Prompt Template Tester ----
  const promptSection = makeEl('div', { class: 'settings-section' });
  const promptHost = makeEl('div', { style: 'display:flex;flex-direction:column;gap:8px;' });
  const loadPrompts = async () => {
    try {
      const data = await api('GET', '/api/mcp/prompts');
      const prompts = data.prompts || [];
      if (!prompts.length) {
        promptHost.replaceChildren(makeEl('p', { class: 'dim', text: 'No MCP prompts available.' }));
        return;
      }
      const sel = makeEl('select', { 'aria-label': 'Select MCP prompt template' }, prompts.map(p => makeEl('option', { value: p.name, text: `${p.name} — ${p.description}` })));
      const outPre = makeEl('pre', { class: 'code-pre', text: 'Select a prompt and click Preview.' });
      promptHost.replaceChildren(
        makeEl('div', { class: 'settings-row' }, [
          sel,
          makeEl('button', {
            type: 'button', class: 'btn small', text: 'Preview prompt',
            onclick: async () => {
              try {
                const res = await api('POST', '/api/mcp/prompts/render', {
                  name: sel.value,
                  arguments: getActiveProjectId?.() ? { projectId: getActiveProjectId() } : {}
                });
                outPre.textContent = res.text || '';
              } catch (err) { toast(err.message, 'err'); }
            }
          })
        ]),
        outPre
      );
    } catch (err) {
      promptHost.replaceChildren(makeEl('p', { class: 'dim', text: 'Failed to load prompts: ' + err.message }));
    }
  };
  promptSection.append(
    makeEl('h2', { class: 'settings-section-title', text: 'MCP Workflow & Skill Prompts' }),
    promptHost
  );

  root.append(tokensSection, expSection, promptSection, auditSection);
  loadTokens();
  loadExposure();
  loadPrompts();
  loadAudit();
  return root;
}
