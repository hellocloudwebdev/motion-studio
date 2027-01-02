// Voice & Audio Studio UI extension (pure DOM, zero innerHTML, zero external deps).
// Surfaces searchable Voice Library, Pronunciation Dictionary preview, Character Voice
// Casting continuity status, and Local Neural TTS (Kokoro-82M / Qwen3-TTS) hardware status.

function h(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') n.textContent = String(v);
    else if (k === 'class') n.className = String(v);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of Array.isArray(children) ? children : [c]) {
    if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return n;
}

export function mountVoiceStudioButton({ api, getProjectId, isUnlocked }) {
  const host = document.querySelector('.wh-right');
  if (!host) return { setUnlocked() {} };
  const btn = h('button', { type: 'button', class: 'wh-pill', id: 'voice-studio-btn', text: 'Voice Studio', hidden: true });
  host.insertBefore(btn, host.firstChild);

  const dlg = h('dialog', { class: 'vs-dialog', closedby: 'any', 'aria-labelledby': 'vs-title' });
  document.body.appendChild(dlg);

  const tabDefs = [
    ['library', 'Voice Library'],
    ['pronunciation', 'Pronunciation'],
    ['local', 'Local TTS']
  ];
  let activeTab = 'library';
  async function renderTab(focusTab = false) {
    const pid = getProjectId();
    const content = h('div', { id: `vs-panel-${activeTab}`, role: 'tabpanel', 'aria-labelledby': `vs-tab-${activeTab}`, style: 'display:flex;flex-direction:column;gap:10px' });

    if (activeTab === 'library') {
      const qIn = h('input', { placeholder: 'Search voices…', 'aria-label': 'Search voices' });
      const langSel = h('select', { 'aria-label': 'Language filter' }, [
        h('option', { value: '', text: 'All languages' }),
        h('option', { value: 'hi-Latn', text: 'Hinglish (hi-Latn)' }),
        h('option', { value: 'hi', text: 'Hindi (hi)' }),
        h('option', { value: 'en', text: 'English (en)' })
      ]);
      const list = h('div', { style: 'display:flex;flex-direction:column;gap:6px' });
      const runSearch = async () => {
        list.replaceChildren(h('div', { class: 'vs-meta', text: 'Searching configured providers…' }));
        try {
          const qs = new URLSearchParams({ q: qIn.value.trim(), language: langSel.value }).toString();
          const data = await api('GET', `/api/voice/search?${qs}`);
          if (!data.voices?.length) {
            list.replaceChildren(h('div', { class: 'vs-meta', text: 'No matching voices found.' }));
          } else {
            list.replaceChildren(...data.voices.map(v => h('div', { class: 'vs-card' }, [
              h('strong', { text: `${v.title} (${v.providerId})` }),
              h('span', { class: 'vs-meta', text: `id: ${v.voiceId} · langs: ${(v.languages || []).join(', ') || '—'} · license: ${v.license}` })
            ])));
          }
          if (data.providerErrors?.length) {
            list.appendChild(h('div', { class: 'vs-meta', text: 'Unavailable: ' + data.providerErrors.map(e => `${e.providerId} (${e.reason})`).join('; ') }));
          }
        } catch (err) { list.replaceChildren(h('div', { class: 'vs-meta', text: err.message })); }
      };
      content.append(h('div', { class: 'vs-row' }, [qIn, langSel, h('button', { type: 'button', class: 'btn small btn-primary', text: 'Search', onclick: runSearch })]), list);
      runSearch();
    } else if (activeTab === 'pronunciation') {
      if (!pid) { content.appendChild(h('div', { class: 'vs-meta', text: 'Select a project to manage its pronunciation dictionary.' })); }
      else {
        const sample = h('input', { placeholder: 'Test line (e.g. H2O aur Seedha Simple)…', 'aria-label': 'Pronunciation test line', style: 'flex:1' });
        const previewOut = h('div', { class: 'vs-card', 'aria-live': 'polite' }, [h('span', { class: 'vs-meta', text: 'Enter text and click Preview to inspect language detection & rewrite.' })]);
        const doPreview = async () => {
          try {
            const r = await api('POST', `/api/projects/${encodeURIComponent(pid)}/pronunciation`, { action: 'preview', text: sample.value });
            previewOut.replaceChildren(
              h('strong', { text: `Detected: ${r.language?.language} (${r.language?.script}${r.language?.codeSwitched ? ', code-switched' : ''})` }),
              h('span', { class: 'vs-meta', text: `Original: ${r.originalText}` }),
              h('span', { class: 'vs-meta', text: `Directed: ${r.directedText}` })
            );
          } catch (err) {
            previewOut.replaceChildren(h('span', { class: 'vs-meta', text: `Preview failed: ${err?.message || 'Unable to reach runtime.'}` }));
          }
        };
        content.append(h('div', { class: 'vs-row' }, [sample, h('button', { type: 'button', class: 'btn small btn-primary', text: 'Preview', onclick: doPreview })]), previewOut);
      }
    } else {
      const box = h('div', { class: 'vs-meta', text: 'Probing local hardware & Kokoro-82M…' });
      content.appendChild(box);
      api('GET', '/api/voice/local-status').then(s => {
        const kokoro = s.engines?.kokoro;
        content.replaceChildren(
          h('div', { class: 'vs-card' }, [
            h('strong', { text: `Hardware: ${s.hardware?.device?.toUpperCase()} (${s.hardware?.cpuCount} cores, ${s.hardware?.totalMemoryMb} MB RAM)` }),
            h('span', { class: 'vs-meta', text: `GPU: ${s.hardware?.gpuName || 'None detected'}` })
          ]),
          h('div', { class: 'vs-card' }, [
            h('strong', { text: `Kokoro-82M: ${kokoro?.available ? 'Ready' : 'Not ready (opt-in)'}` }),
            h('span', { class: 'vs-meta', text: kokoro?.reason || `Format: ${kokoro?.format || 'onnx'} · Offline neural TTS (~115 MB int8, Apache-2.0)` })
          ]),
          h('div', { class: 'vs-meta', text: 'Manage Kokoro-82M install, uninstall, or PC custom model uploads under Settings → Audio & Narration (TTS).' })
        );
      }).catch(err => { box.textContent = err.message; });
    }

    const tabs = h('div', { class: 'vs-tabs', role: 'tablist', 'aria-label': 'Voice Studio views' }, tabDefs.map(([id, lbl]) => h('button', {
      type: 'button', id: `vs-tab-${id}`, role: 'tab', class: 'vs-tab' + (activeTab === id ? ' active' : ''),
      'aria-selected': String(activeTab === id), tabindex: activeTab === id ? '0' : '-1', text: lbl,
      onclick: () => { activeTab = id; renderTab(); }
    })));
    tabs.addEventListener('keydown', e => {
      const idx = tabDefs.findIndex(([id]) => id === activeTab);
      if (e.key === 'ArrowRight') { e.preventDefault(); activeTab = tabDefs[(idx + 1) % tabDefs.length][0]; renderTab(true); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); activeTab = tabDefs[(idx - 1 + tabDefs.length) % tabDefs.length][0]; renderTab(true); }
      else if (e.key === 'Home') { e.preventDefault(); activeTab = tabDefs[0][0]; renderTab(true); }
      else if (e.key === 'End') { e.preventDefault(); activeTab = tabDefs[tabDefs.length - 1][0]; renderTab(true); }
    });

    dlg.replaceChildren(
      h('div', { class: 'vs-head' }, [
        h('h2', { id: 'vs-title', text: 'Voice & Audio Studio' }),
        h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: () => dlg.close() })
      ]),
      h('div', { class: 'vs-body' }, [tabs, content])
    );
    if (focusTab) dlg.querySelector(`#vs-tab-${activeTab}`)?.focus();
  }

  btn.addEventListener('click', () => { renderTab(); dlg.showModal(); });
  return {
    setUnlocked(ok) { btn.hidden = !ok; }
  };
}
