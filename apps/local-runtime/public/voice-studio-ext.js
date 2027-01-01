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

  const dlg = h('dialog', { class: 'vs-dialog', 'aria-labelledby': 'vs-title' });
  document.body.appendChild(dlg);

  let activeTab = 'library';
  async function renderTab() {
    const pid = getProjectId();
    const content = h('div', { style: 'display:flex;flex-direction:column;gap:10px' });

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
        const sample = h('input', { placeholder: 'Test line (e.g. H2O aur Seedha Simple)…', style: 'flex:1' });
        const previewOut = h('div', { class: 'vs-card' }, [h('span', { class: 'vs-meta', text: 'Enter text and click Preview to inspect language detection & rewrite.' })]);
        const doPreview = async () => {
          const r = await api('POST', `/api/projects/${encodeURIComponent(pid)}/pronunciation`, { action: 'preview', text: sample.value });
          previewOut.replaceChildren(
            h('strong', { text: `Detected: ${r.language?.language} (${r.language?.script}${r.language?.codeSwitched ? ', code-switched' : ''})` }),
            h('span', { class: 'vs-meta', text: `Original: ${r.originalText}` }),
            h('span', { class: 'vs-meta', text: `Directed: ${r.directedText}` })
          );
        };
        content.append(h('div', { class: 'vs-row' }, [sample, h('button', { type: 'button', class: 'btn small btn-primary', text: 'Preview', onclick: doPreview })]), previewOut);
      }
    } else {
      const box = h('div', { class: 'vs-meta', text: 'Probing local hardware & opt-in engines…' });
      content.appendChild(box);
      api('GET', '/api/voice/local-status').then(s => {
        content.replaceChildren(
          h('div', { class: 'vs-card' }, [
            h('strong', { text: `Hardware: ${s.hardware?.device?.toUpperCase()} (${s.hardware?.cpuCount} cores, ${s.hardware?.totalMemoryMb} MB RAM)` }),
            h('span', { class: 'vs-meta', text: `GPU: ${s.hardware?.gpuName || 'None detected'} · Recommended local TTS: ${s.hardware?.recommendedLocalTts}` })
          ]),
          h('div', { class: 'vs-card' }, [
            h('strong', { text: `Kokoro-82M: ${s.engines?.kokoro?.available ? 'Ready' : 'Not installed (opt-in)'}` }),
            h('span', { class: 'vs-meta', text: s.engines?.kokoro?.reason || 'Offline CPU neural TTS (~335 MB, Apache-2.0)' })
          ]),
          h('div', { class: 'vs-card' }, [
            h('strong', { text: `Qwen3-TTS: ${s.engines?.qwen3?.available ? 'Ready' : 'Not installed (opt-in)'}` }),
            h('span', { class: 'vs-meta', text: s.engines?.qwen3?.reason || 'Offline multilingual TTS (0.6B/1.7B, Apache-2.0)' })
          ])
        );
      }).catch(err => { box.textContent = err.message; });
    }

    const tabs = h('div', { class: 'vs-tabs', role: 'tablist' }, [
      ['library', 'Voice Library'],
      ['pronunciation', 'Pronunciation'],
      ['local', 'Local TTS']
    ].map(([id, lbl]) => h('button', {
      type: 'button', role: 'tab', class: 'vs-tab' + (activeTab === id ? ' active' : ''),
      'aria-selected': String(activeTab === id), text: lbl,
      onclick: () => { activeTab = id; renderTab(); }
    })));

    dlg.replaceChildren(
      h('div', { class: 'vs-head' }, [
        h('h2', { id: 'vs-title', text: 'Voice & Audio Studio' }),
        h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: () => dlg.close() })
      ]),
      h('div', { class: 'vs-body' }, [tabs, content])
    );
  }

  btn.addEventListener('click', () => { renderTab(); dlg.showModal(); });
  return {
    setUnlocked(ok) { btn.hidden = !ok; }
  };
}
