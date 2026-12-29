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

export function buildSkillsRegistryPane({ api, toast, getActiveProjectId }) {
  const container = makeEl('div', { class: 'settings-card' });
  const testerHost = makeEl('div', { class: 'settings-section' });
  const listHost = makeEl('div', { class: 'settings-section' }, [makeEl('p', { class: 'dim', text: 'Loading skills…' })]);
  let scope = 'global';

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
        makeEl('p', { text: 'Skills are independent of adapters. Configure global or project overrides and custom instructions.' })
      ])
    ]),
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
