// Dedicated Craft Software Settings pane: exposes all EffectCraft, FilmCraft,
// and unlimited-render agent watchdog configuration in clean separate sections.
// Uses Motion Studio's existing CSS classes & design tokens for WCAG AA contrast.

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

function fieldRow(label, desc, control) {
  return h('div', { class: 'settings-row' }, [
    h('div', { class: 'settings-row-info' }, [
      h('span', { class: 'settings-row-label', text: label }),
      desc ? h('span', { class: 'settings-row-desc', text: desc }) : null
    ]),
    control
  ]);
}

function selectCtrl(options, value, ariaLabel, onChange) {
  const sel = h('select', { 'aria-label': ariaLabel }, options.map(opt => {
    const [val, lbl] = Array.isArray(opt) ? opt : [opt, opt];
    const o = h('option', { value: val, text: lbl });
    if (String(value) === String(val)) o.selected = true;
    return o;
  }));
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

function inputCtrl(type, value, attrs, onChange) {
  const inp = h('input', { type, ...attrs });
  inp.value = value ?? '';
  inp.addEventListener('input', () => onChange(type === 'number' ? (inp.value === '' ? '' : Number(inp.value)) : inp.value));
  return inp;
}

function checkCtrl(checked, label, ariaLabel, onChange, disabled = false) {
  const cb = h('input', { type: 'checkbox', 'aria-label': ariaLabel, ...(disabled ? { disabled: true } : {}) });
  cb.checked = Boolean(checked);
  cb.addEventListener('change', () => onChange(cb.checked));
  return h('label', { class: 'mg-check' }, [cb, label]);
}

function rootsArea(list, ariaLabel, placeholder, onChange) {
  const ta = h('textarea', { class: 'mono', rows: '2', 'aria-label': ariaLabel, placeholder });
  ta.value = Array.isArray(list) ? list.join('\n') : '';
  ta.addEventListener('input', () => onChange(ta.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean)));
  return ta;
}

function engineBadge(engine) {
  if (!engine) return h('span', { class: 'tag', text: 'unprobed' });
  return h('span', {
    class: 'tag ' + (engine.available ? 'ok' : 'err'),
    text: engine.available ? `${engine.version || 'available'}` : 'missing'
  });
}

function capChips(caps) {
  if (!caps) return h('p', { class: 'dim', text: 'Capabilities unavailable until binary is found.' });
  const active = Object.entries(caps).filter(([, v]) => v).map(([k]) => k);
  const missing = Object.entries(caps).filter(([, v]) => !v).map(([k]) => k);
  return h('div', { class: 'field' }, [
    h('p', { class: 'dim mono', text: `Supported CLI flags: ${active.length ? active.join(', ') : 'none'}` }),
    missing.length ? h('p', { class: 'dim mono', text: `Not advertised on this build: ${missing.join(', ')}` }) : null
  ]);
}

export function buildCraftSettingsPane({ api, toast }) {
  const root = h('div', { class: 'settings-card' });
  const host = h('div', {}, [h('p', { class: 'dim', text: 'Loading Craft Software settings…' })]);
  let state = null;
  let engines = null;
  let settingsPath = '';

  const render = () => {
    if (!state) return;
    const ec = state.effectcraft;
    const fc = state.filmcraft;
    const wd = state.renderWatchdog;
    const sc = state.sculta || { enabled: false, mode: 'npx', binaryPath: '', npmPackage: 'sculta-3d@0.6.0', rootDir: '', defaultFormat: 'glb', defaultRenderSize: 512, autoLint: true, timeoutMs: 0 };
    state.sculta = sc;

    const saveAll = async () => {
      try {
        const res = await api('PUT', '/api/craft/settings', state);
        state = res.settings;
        engines = res.engines;
        settingsPath = res.settingsPath || settingsPath;
        toast('Craft software settings saved. Restart Craft MCP servers to apply launcher flags.', 'ok');
        render();
      } catch (err) {
        toast('Failed to save Craft settings: ' + err.message, 'err');
      }
    };

    const probeAll = async () => {
      try {
        const res = await api('POST', '/api/craft/probe', {
          effectcraftPath: ec.binaryPath,
          filmcraftPath: fc.binaryPath,
          sculta: sc
        });
        engines = res.engines;
        toast('Probed EffectCraft, FilmCraft & Sculta.', 'ok');
        render();
      } catch (err) {
        toast('Probe failed: ' + err.message, 'err');
      }
    };

    const ecSection = h('section', { class: 'settings-section', 'aria-labelledby': 'craft-ec-title' }, [
      h('div', { class: 'settings-row' }, [
        h('div', { class: 'row-title' }, [
          h('h2', { id: 'craft-ec-title', class: 'settings-section-title', text: 'EffectCraft (VFX & Compositing)' }),
          engineBadge(engines?.effectcraft)
        ]),
        engines?.effectcraft?.executable ? h('span', { class: 'dim mono', style: 'font-size:11px', text: engines.effectcraft.executable }) : null
      ]),
      capChips(engines?.effectcraft?.capabilities),
      fieldRow('Binary path override', 'Leave blank to auto-detect effectcraft-cli.', inputCtrl('text', ec.binaryPath, { class: 'mono', placeholder: 'Auto-detect effectcraft-cli' }, v => { ec.binaryPath = v; })),
      fieldRow('MCP connection mode', 'headless for isolated batch/CI runs; live connects to an open EffectCraft desktop window.', selectCtrl([['headless', 'Headless'], ['live', 'Live window']], ec.mode, 'EffectCraft mode', v => { ec.mode = v; })),
      fieldRow('Bridge port (live mode)', 'Optional loopback port (1-65535) for legacy --bridge mode.', inputCtrl('text', ec.bridgePort, { class: 'mono', placeholder: 'e.g. 9222' }, v => { ec.bridgePort = v; })),
      fieldRow('When app is closed', 'Behavior in live mode when EffectCraft window is not running (--when-closed).', selectCtrl(['error', 'launch', 'headless'], ec.whenClosed, 'EffectCraft whenClosed', v => { ec.whenClosed = v; })),
      h('div', { class: 'mg-checks' }, [
        checkCtrl(ec.autosave, 'Autosave headless session (--autosave)', 'EffectCraft autosave', v => { ec.autosave = v; }),
        checkCtrl(ec.gpu, 'GPU acceleration (--gpu)', 'EffectCraft GPU', v => { ec.gpu = v; }),
        checkCtrl(ec.helpersEnabled, 'Enable effect helpers (EFFECTCRAFT_HELPERS=1)', 'EffectCraft helpers', v => { ec.helpersEnabled = v; }),
        checkCtrl(ec.allowMissing, 'Allow missing footage (--allow-missing)', 'EffectCraft allowMissing', v => { ec.allowMissing = v; }),
        checkCtrl(ec.allowMissingEffects, 'Allow missing effects (--allow-missing-effects)', 'EffectCraft allowMissingEffects', v => { ec.allowMissingEffects = v; })
      ]),
      h('div', { class: 'field' }, [
        h('label', { text: 'Allowed read roots (--automation-read-root, one path per line)' }),
        rootsArea(ec.readRoots, 'EffectCraft read roots', 'e.g. D:\\PROJECTS\\motion-studio\\projects', v => { ec.readRoots = v; })
      ]),
      h('div', { class: 'field' }, [
        h('label', { text: 'Allowed write roots (--automation-write-root, one path per line)' }),
        rootsArea(ec.writeRoots, 'EffectCraft write roots', 'e.g. D:\\PROJECTS\\motion-studio\\projects', v => { ec.writeRoots = v; })
      ]),
      h('details', { class: 'settings-details', open: true }, [
        h('summary', { class: 'dim', text: 'Default Render & Encoding Parameters' }),
        fieldRow('Format', 'Default output container/image sequence.', selectCtrl(['h264', 'hevc', 'av1', 'prores', 'webm', 'png', 'jpeg', 'tiff', 'exr', 'tga', 'gif', 'wav', 'aiff'], ec.defaultFormat, 'EffectCraft format', v => { ec.defaultFormat = v; })),
        fieldRow('Quality / Resolution', 'Render quality and frame scale.', h('div', { class: 'row-actions' }, [
          selectCtrl(['best', 'draft'], ec.defaultQuality, 'EffectCraft quality', v => { ec.defaultQuality = v; }),
          selectCtrl(['full', 'half', 'third', 'quarter'], ec.defaultResolution, 'EffectCraft resolution', v => { ec.defaultResolution = v; }),
          selectCtrl(['rgb', 'rgba'], ec.defaultChannels, 'EffectCraft channels', v => { ec.defaultChannels = v; })
        ])),
        fieldRow('HEVC / AV1 profile & rate control', 'Profile, rate-control mode, quality (0-63), bitrate kbps (0=auto), keyint (0=auto).', h('div', { class: 'row-actions' }, [
          selectCtrl(['main', 'main10'], ec.defaultProfile, 'EffectCraft profile', v => { ec.defaultProfile = v; }),
          selectCtrl(['quality', 'bitrate'], ec.defaultRateControl, 'EffectCraft rate control', v => { ec.defaultRateControl = v; }),
          inputCtrl('number', ec.defaultVideoQuality, { min: '0', max: '63', style: 'width:76px', 'aria-label': 'Video quality' }, v => { ec.defaultVideoQuality = v === '' ? 23 : v; }),
          inputCtrl('number', ec.defaultBitrateKbps, { min: '0', max: '500000', style: 'width:96px', 'aria-label': 'Bitrate kbps' }, v => { ec.defaultBitrateKbps = v === '' ? 0 : v; }),
          inputCtrl('number', ec.defaultKeyintFrames, { min: '0', max: '600', style: 'width:76px', 'aria-label': 'Keyint frames' }, v => { ec.defaultKeyintFrames = v === '' ? 0 : v; })
        ])),
        fieldRow('WebM / Audio defaults', 'WebM codec, audio mode, audio bitrate kbps, Opus app.', h('div', { class: 'row-actions' }, [
          selectCtrl(['vp9', 'av1'], ec.defaultWebmCodec, 'WebM codec', v => { ec.defaultWebmCodec = v; }),
          selectCtrl(['auto', 'on', 'off'], ec.defaultAudioMode, 'Audio mode', v => { ec.defaultAudioMode = v; }),
          inputCtrl('number', ec.defaultAudioBitrateKbps, { min: '0', max: '1536', style: 'width:84px', 'aria-label': 'Audio bitrate kbps' }, v => { ec.defaultAudioBitrateKbps = v === '' ? 192 : v; }),
          selectCtrl(['audio', 'voice'], ec.defaultOpusApp, 'Opus application', v => { ec.defaultOpusApp = v; })
        ])),
        fieldRow('OpenEXR defaults', 'Compression and bit depth for EXR sequences.', h('div', { class: 'row-actions' }, [
          selectCtrl(['none', 'rle', 'zips', 'zip', 'piz', 'pxr24', 'b44', 'b44a', 'dwaa', 'dwab'], ec.defaultExrCompression, 'EXR compression', v => { ec.defaultExrCompression = v; }),
          selectCtrl(['half', 'float'], ec.defaultExrDepth, 'EXR depth', v => { ec.defaultExrDepth = v; })
        ]))
      ])
    ]);

    const fcSection = h('section', { class: 'settings-section', 'aria-labelledby': 'craft-fc-title' }, [
      h('div', { class: 'settings-row' }, [
        h('div', { class: 'row-title' }, [
          h('h2', { id: 'craft-fc-title', class: 'settings-section-title', text: 'FilmCraft (Editorial NLE & Export)' }),
          engineBadge(engines?.filmcraft)
        ]),
        engines?.filmcraft?.executable ? h('span', { class: 'dim mono', style: 'font-size:11px', text: engines.filmcraft.executable }) : null
      ]),
      capChips(engines?.filmcraft?.capabilities),
      fieldRow('Binary path override', 'Leave blank to auto-detect filmcraft-cli.', inputCtrl('text', fc.binaryPath, { class: 'mono', placeholder: 'Auto-detect filmcraft-cli' }, v => { fc.binaryPath = v; })),
      fieldRow('MCP connection mode', 'headless engine or live desktop app via --bridge.', selectCtrl([['headless', 'Headless'], ['live', 'Live window']], fc.mode, 'FilmCraft mode', v => { fc.mode = v; })),
      fieldRow('Bridge port (live mode)', 'Loopback port formatted as 127.0.0.1:<port>.', inputCtrl('text', fc.bridgePort, { class: 'mono', placeholder: 'e.g. 9333' }, v => { fc.bridgePort = v; })),
      fieldRow('Data directory (--data-dir)', 'Custom FilmCraft data directory for user export presets.', inputCtrl('text', fc.dataDir, { class: 'mono', placeholder: 'Default FilmCraft data directory' }, v => { fc.dataDir = v; })),
      fieldRow('GPU rendering', 'Hardware rendering mode (--gpu-rendering).', selectCtrl(['auto', 'off'], fc.gpuRendering, 'FilmCraft GPU rendering', v => { fc.gpuRendering = v; })),
      h('div', { class: 'field' }, [
        h('label', { text: 'Allowed read roots (one path per line, used when supported by CLI)' }),
        rootsArea(fc.readRoots, 'FilmCraft read roots', 'e.g. D:\\PROJECTS\\motion-studio\\projects', v => { fc.readRoots = v; })
      ]),
      h('div', { class: 'field' }, [
        h('label', { text: 'Allowed write roots (one path per line, used when supported by CLI)' }),
        rootsArea(fc.writeRoots, 'FilmCraft write roots', 'e.g. D:\\PROJECTS\\motion-studio\\projects', v => { fc.writeRoots = v; })
      ]),
      h('details', { class: 'settings-details', open: true }, [
        h('summary', { class: 'dim', text: 'Default Export & Delivery Parameters' }),
        fieldRow('Format / Preset', 'Default container/codec and optional named export preset.', h('div', { class: 'row-actions' }, [
          selectCtrl(['h264', 'hevc', 'prores', 'dnxhr', 'apv', 'mjpeg', 'mxf-op1a', 'mxf-opatom', 'png', 'tiff', 'bmp', 'gif', 'wav', 'aiff', 'aac', 'mp3'], fc.defaultFormat, 'FilmCraft format', v => { fc.defaultFormat = v; }),
          inputCtrl('text', fc.defaultPreset, { placeholder: 'Preset name (optional)' }, v => { fc.defaultPreset = v; })
        ])),
        fieldRow('Range / Scale / Quality', 'Export range, resolution scale (0.1–1.0), quality (0–100).', h('div', { class: 'row-actions' }, [
          selectCtrl(['entire', 'inOut', 'workArea'], fc.defaultRange, 'FilmCraft export range', v => { fc.defaultRange = v; }),
          inputCtrl('number', fc.defaultScale, { min: '0.1', max: '1', step: '0.1', style: 'width:80px', 'aria-label': 'Export scale' }, v => { fc.defaultScale = v === '' ? 1 : v; }),
          inputCtrl('number', fc.defaultQuality, { min: '0', max: '100', style: 'width:80px', 'aria-label': 'Export quality' }, v => { fc.defaultQuality = v === '' ? 85 : v; })
        ])),
        h('div', { class: 'mg-checks' }, [
          checkCtrl(fc.noAudio, 'Disable audio on export (--no-audio)', 'FilmCraft noAudio', v => { fc.noAudio = v; }),
          checkCtrl(fc.useQueue, 'Use FilmCraft export queue (--queue)', 'FilmCraft useQueue', v => { fc.useQueue = v; }),
          checkCtrl(false, 'Allow offline media (--allow-offline — locked OFF by Motion Studio policy)', 'FilmCraft allowOffline policy locked', () => {}, true)
        ])
      ])
    ]);

    const wdSection = h('section', { class: 'settings-section', 'aria-labelledby': 'craft-wd-title' }, [
      h('h2', { id: 'craft-wd-title', class: 'settings-section-title', text: 'Render Timeout & Agent Watchdog Policy' }),
      h('p', { class: 'dim', text: 'Large videos never hit a hard timeout kill. Instead, MCP emits progress heartbeats and the agent periodically calls render.check_health to inspect logs, errors, and free memory.' }),
      fieldRow('Hard render timeout (ms)', '0 = unlimited (recommended). Never auto-kills long renders when set to 0.', inputCtrl('number', wd.renderTimeoutMs, { min: '0', step: '1000', style: 'width:130px', 'aria-label': 'Render timeout ms' }, v => { wd.renderTimeoutMs = v === '' ? 0 : v; })),
      fieldRow('Progress heartbeat interval (s)', 'How often stdio/HTTP MCP emits notifications/progress during rendering.', inputCtrl('number', wd.progressHeartbeatSeconds, { min: '2', max: '300', style: 'width:100px', 'aria-label': 'Heartbeat seconds' }, v => { wd.progressHeartbeatSeconds = v === '' ? 10 : v; })),
      fieldRow('Agent stall warning threshold (s)', 'Threshold where render.check_health flags "inspect-errors" (does NOT kill the job).', inputCtrl('number', wd.stallWarningSeconds, { min: '15', max: '3600', style: 'width:100px', 'aria-label': 'Stall warning seconds' }, v => { wd.stallWarningSeconds = v === '' ? 180 : v; }))
    ]);

    const scSection = h('section', { class: 'settings-section', 'aria-labelledby': 'craft-sc-title' }, [
      h('div', { class: 'settings-row' }, [
        h('div', { class: 'row-title' }, [
          h('h2', { id: 'craft-sc-title', class: 'settings-section-title', text: 'Sculta (Optional 3D CAD Props)' }),
          engineBadge(engines?.sculta)
        ]),
        h('span', { class: 'dim mono', style: 'font-size:11px', text: sc.enabled ? (sc.mode === 'npx' ? sc.npmPackage : (sc.binaryPath || 'native binary')) : 'disabled (opt-in)' })
      ]),
      h('p', { class: 'dim', text: 'Pure-Rust parametric hard-surface 3D prop generator (brackets, gadgets, packaging, mechanical parts → .glb/.step/.3mf/.stl). Complements Blender — never replaces Grease Pencil, sculpting, or Cycles. Official sources only: GitHub wrong-nebula/sculta or npm sculta-3d (avoid unofficial lookalikes like sculta.cc).' }),
      h('div', { class: 'mg-checks' }, [
        checkCtrl(sc.enabled, 'Enable Sculta for agents when needed (opt-in)', 'Enable Sculta', v => { sc.enabled = v; }),
        checkCtrl(sc.autoLint, 'Run geometric lint checks automatically (autoLint)', 'Sculta autoLint', v => { sc.autoLint = v; })
      ]),
      fieldRow('Launch mode', 'Use pinned npm package via npx or a local native sculta binary.', selectCtrl([['npx', 'Pinned npx package (sculta-3d)'], ['binary', 'Local native binary'], ['disabled', 'Disabled']], sc.mode, 'Sculta mode', v => { sc.mode = v; })),
      fieldRow('Pinned npm package', 'Official npm package with exact version pin (e.g. sculta-3d@0.6.0).', inputCtrl('text', sc.npmPackage, { class: 'mono', placeholder: 'sculta-3d@0.6.0', 'aria-label': 'Sculta npm package' }, v => { sc.npmPackage = v; })),
      fieldRow('Native binary path', 'Used when mode is Local native binary (leave blank in npx mode).', inputCtrl('text', sc.binaryPath, { class: 'mono', placeholder: 'e.g. C:\\Users\\...\\.local\\bin\\sculta.exe', 'aria-label': 'Sculta binary path' }, v => { sc.binaryPath = v; })),
      fieldRow('Workspace confinement root (--root)', 'Optional directory agents can read/write inside (defaults to active project root).', inputCtrl('text', sc.rootDir, { class: 'mono', placeholder: 'Defaults to project root', 'aria-label': 'Sculta root directory' }, v => { sc.rootDir = v; })),
      fieldRow('Default export / Preview size / Timeout', 'Default mesh format, preview PNG size (128–2048 px), and timeout ms (0 = unlimited).', h('div', { class: 'row-actions' }, [
        selectCtrl(['glb', 'gltf', 'step', '3mf', 'stl', 'obj', 'usdz'], sc.defaultFormat, 'Sculta default format', v => { sc.defaultFormat = v; }),
        inputCtrl('number', sc.defaultRenderSize, { min: '128', max: '2048', step: '64', style: 'width:90px', 'aria-label': 'Sculta preview size' }, v => { sc.defaultRenderSize = v === '' ? 512 : v; }),
        inputCtrl('number', sc.timeoutMs, { min: '0', step: '1000', style: 'width:110px', 'aria-label': 'Sculta timeout ms' }, v => { sc.timeoutMs = v === '' ? 0 : v; })
      ]))
    ]);

    const footer = h('div', { class: 'settings-row' }, [
      h('span', { class: 'dim mono', style: 'font-size:11px', text: settingsPath ? `Stored at: ${settingsPath}` : '' }),
      h('div', { class: 'row-actions' }, [
        h('button', { type: 'button', class: 'btn small', text: 'Probe Binaries', onclick: probeAll }),
        h('button', { type: 'button', class: 'btn small btn-primary', text: 'Save Craft Settings', onclick: saveAll })
      ])
    ]);

    host.replaceChildren(ecSection, fcSection, scSection, wdSection, footer);
  };

  root.append(
    h('div', { class: 'settings-head' }, [
      h('div', {}, [
        h('h1', { text: 'Craft Software' }),
        h('p', { text: 'Configure EffectCraft, FilmCraft, CLI confinement roots, encoding defaults, and the unlimited-duration render watchdog. Environment variables override saved values.' })
      ])
    ]),
    host
  );

  api('GET', '/api/craft/settings')
    .then(data => {
      state = data.settings;
      engines = data.engines;
      settingsPath = data.settingsPath || '';
      render();
    })
    .catch(err => {
      host.replaceChildren(h('p', { class: 'dim', text: 'Failed to load Craft software settings: ' + err.message }));
    });

  return root;
}
