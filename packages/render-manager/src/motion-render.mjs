// motion-render — Motion Studio Native Chromium Renderer (Zero-Dependency CDP Engine).
// Replaces the external `hyperframes` npm CLI with direct Chrome DevTools Protocol
// control over Node 24's built-in `WebSocket` global + lossless PNG -> FFmpeg pipe.
//
// Guarantees:
//   - Zero npm dependencies (no playwright, no hyperframes, no Python required).
//   - Fixed executable + argv (`shell: false`), loopback-only static HTTP & CDP.
//   - Chromium sandbox preserved by default (opt-in --no-sandbox only in containers).
//   - Supports GSAP window.__timelines (including multi-scene iframes), CSS/WAAPI
//     animations, Three.js renderAtFrame(frame), and custom window.__reel.renderFrame(t).
//   - Full RGBA alpha PNG sequences in ONE browser session.
//   - Unlimited render duration (AbortSignal cancel + progress heartbeats).

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { resolveMediaExecutable } from '../../ffmpeg/src/resolve.mjs';
import { evaluateClaims } from './claims.mjs';

export const MOTION_RENDER_VERSION = '1.1.0';
export const MOTION_RENDER_NAME = 'motion-render';
export const NATIVE_RENDERER_VERSION = MOTION_RENDER_VERSION;
export const NATIVE_RENDERER_NAME = MOTION_RENDER_NAME;

function buildDeterminismScript({ seed = 0x4d533130, seedRandom = true, freezeClock = false } = {}) {
  const parts = [];
  if (seedRandom) {
    parts.push(`
      (() => {
        if (window.__msSeededRng) return;
        let _s = ${seed >>> 0};
        const _rng = () => {
          _s = (_s + 0x6D2B79F5) >>> 0;
          let t = _s;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        Math.random = _rng;
        window.__msSeededRng = true;
      })();
    `);
  }
  if (freezeClock) {
    parts.push(`
      (() => {
        if (window.__msVirtualClock) return;
        const _epoch = Date.UTC(2026, 0, 1, 12, 0, 0);
        let _ms = 0;
        window.__msSetClock = (tSec) => { _ms = Math.max(0, Number(tSec || 0) * 1000); };
        Date.now = () => Math.round(_epoch + _ms);
        performance.now = () => _ms;
        window.__msVirtualClock = true;
      })();
    `);
  }
  return parts.join('\n');
}

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream'
});

const QUALITY_PROFILES = Object.freeze({
  draft: { preset: 'veryfast', crf: '22' },
  standard: { preset: 'medium', crf: '18' },
  high: { preset: 'slow', crf: '16' }
});

async function findExecutableRecursive(dir, depth = 4) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && /^(chrome-headless-shell|chrome|chromium|msedge)(\.exe)?$/i.test(entry.name)) return full;
    if (entry.isDirectory() && depth > 0) {
      const hit = await findExecutableRecursive(full, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

export async function resolveChromiumExecutable({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  for (const envKey of ['MOTION_STUDIO_BROWSER_PATH', 'CHROME_PATH', 'PRODUCER_HEADLESS_SHELL_PATH', 'HYPERFRAMES_BROWSER_PATH']) {
    const val = env[envKey];
    if (typeof val === 'string' && val.trim()) {
      const resolved = path.resolve(val.trim());
      if (existsSync(resolved)) return { path: resolved, source: `env:${envKey}` };
    }
  }

  const fixedCandidates = platform === 'win32'
    ? [
        [path.join(env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'), 'system:chrome'],
        [path.join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'), 'system:chrome-x86'],
        [path.join(env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'), 'user:chrome'],
        [path.join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'system:edge'],
        [path.join(env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'system:edge']
      ]
    : platform === 'darwin'
      ? [
          ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'system:chrome'],
          ['/Applications/Chromium.app/Contents/MacOS/Chromium', 'system:chromium'],
          ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'system:edge']
        ]
      : [
          ['/usr/bin/google-chrome', 'system:chrome'],
          ['/usr/bin/chromium', 'system:chromium'],
          ['/usr/bin/chromium-browser', 'system:chromium-browser'],
          ['/snap/bin/chromium', 'system:chromium-snap']
        ];

  for (const [candidate, source] of fixedCandidates) {
    if (candidate && existsSync(candidate)) return { path: candidate, source };
  }

  const cacheDirs = [
    [path.join(home, '.cache', 'ms-playwright'), 'cache:playwright'],
    [path.join(home, '.cache', 'puppeteer'), 'cache:puppeteer'],
    [path.join(home, '.cache', 'hyperframes', 'chrome'), 'cache:chromium'],
    ...(platform === 'win32' && env.LOCALAPPDATA ? [[path.join(env.LOCALAPPDATA, 'ms-playwright'), 'cache:playwright']] : [])
  ];
  for (const [dir, source] of cacheDirs) {
    const hit = await findExecutableRecursive(dir, 5);
    if (hit) return { path: hit, source };
  }

  return null;
}

function startStaticServer(rootDir) {
  const absRoot = path.resolve(rootDir);
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let relPath = decodeURIComponent(reqUrl.pathname || '/');
        if (relPath === '/' || relPath === '') relPath = '/index.html';
        if (relPath.includes('\0') || relPath.includes('\\')) {
          res.writeHead(400); res.end('Bad path'); return;
        }
        const target = path.resolve(absRoot, '.' + relPath);
        const rel = path.relative(absRoot, target);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
          res.writeHead(403); res.end('Forbidden'); return;
        }
        const info = await stat(target);
        if (!info.isFile()) { res.writeHead(404); res.end('Not found'); return; }
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, {
          'content-type': MIME_TYPES[ext] || 'application/octet-stream',
          'cache-control': 'no-store'
        });
        res.end(await readFile(target));
      } catch {
        res.writeHead(404); res.end('Not found');
      }
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        origin: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise(r => server.close(() => r()))
      });
    });
  });
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', err => reject(err?.error || new Error('CDP WebSocket failed to connect.')), { once: true });
    });
    this.ws.addEventListener('message', evt => {
      let msg;
      try { msg = JSON.parse(String(evt.data)); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.message || 'error'} (${msg.error.code ?? ''})`));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
    this.ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('CDP connection closed.'));
      this.pending.clear();
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

async function waitForDevToolsWs(port, signal) {
  const deadline = Date.now() + 20_000;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('Browser startup aborted.');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = (Array.isArray(targets) ? targets : []).find(t => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch (err) { lastErr = err; }
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error('Timed out waiting for headless Chromium DevTools endpoint: ' + (lastErr?.message || 'no target'));
}

async function withChromiumPage({ compositionDir, entryHtml = 'index.html', width, height, alpha = false, seedRandom = true, freezeClock = false, randomSeed = 0x4d533130, env = process.env, signal }, fn) {
  const browser = await resolveChromiumExecutable({ env });
  if (!browser) {
    throw new Error('No Chromium/Chrome/Edge executable found. Install Chrome/Edge or set MOTION_STUDIO_BROWSER_PATH.');
  }
  const server = await startStaticServer(compositionDir);
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'ms-cdp-profile-'));
  const port = 0; // read from stderr DevTools listening line
  const isShell = /headless-shell/i.test(path.basename(browser.path));
  const args = [
    ...(isShell ? [] : ['--headless=new']),
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    '--disable-gpu-vsync',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--mute-audio',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    ...(env.MOTION_STUDIO_CONTAINER === '1' || env.MOTION_STUDIO_DISABLE_SANDBOX === '1' ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
    'about:blank'
  ];

  const child = spawn(browser.path, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], signal });
  let stderr = '';
  const debugPortPromise = new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error('Chromium launch cancelled.'));
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderr += chunk;
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr);
      if (m) {
        signal?.removeEventListener('abort', onAbort);
        resolve(Number(m[1]));
      }
    });
    child.once('error', err => { signal?.removeEventListener('abort', onAbort); reject(err); });
    child.once('close', code => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(`Chromium exited early (${code}) before opening DevTools. ${stderr.slice(-600)}`));
    });
  });

  let cdp = null;
  try {
    const dbgPort = await debugPortPromise;
    const wsUrl = await waitForDevToolsWs(dbgPort, signal);
    cdp = new CdpSession(wsUrl);

    const runtimeErrors = [];
    const failedRequests = [];
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    const detScript = buildDeterminismScript({ seed: randomSeed, seedRandom, freezeClock });
    if (detScript.trim()) {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: detScript });
    }
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: false
    });
    if (alpha) {
      await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    }

    cdp.on('Runtime.exceptionThrown', params => {
      runtimeErrors.push(params?.exceptionDetails?.text || params?.exceptionDetails?.exception?.description || 'Runtime exception');
    });
    cdp.on('Network.loadingFailed', params => {
      if (params?.type !== 'Favicon') failedRequests.push({ url: params?.blockedReason || params?.errorText || 'load-failed', type: params?.type || 'unknown' });
    });

    const loadDone = new Promise(resolve => {
      cdp.on('Page.loadEventFired', resolve);
      setTimeout(resolve, 10_000).unref?.();
    });
    const pageUrl = `${server.origin}/${encodeURI(entryHtml.replace(/^\/+/, ''))}`;
    await cdp.send('Page.navigate', { url: pageUrl });
    await loadDone;

    // Wait briefly for fonts, Three.js GLB models (__threeReady), and initial scripts
    await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
        if (document.fonts) await document.fonts.ready;
        if ('__threeReady' in window || '__threeError' in window) {
          const deadline = Date.now() + 20000;
          while (!window.__threeReady && !window.__threeError && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 40));
          }
          if (window.__threeError) throw new Error('Three.js load error: ' + window.__threeError);
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      })()`,
      awaitPromise: true
    });

    // Inject universal deterministic seek bridge (Canvas, GSAP, multi-scene slots, CSS/WAAPI, Three.js)
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        window.__msPrepareSubScenes = async function() {
          const slots = [...document.querySelectorAll('[data-composition-src]')];
          if (!slots.length || window.__msSlotsReady) return;
          for (const slot of slots) {
            const src = slot.getAttribute('data-composition-src');
            if (!src || slot.querySelector('iframe')) continue;
            const ifr = document.createElement('iframe');
            ifr.src = src;
            ifr.setAttribute('scrolling', 'no');
            ifr.style.cssText = 'border:0;width:100%;height:100%;display:block;background:transparent;';
            slot.style.visibility = 'hidden';
            slot.appendChild(ifr);
            await new Promise(res => { ifr.addEventListener('load', res, { once: true }); setTimeout(res, 4000); });
          }
          window.__msSlotsReady = true;
        };
        window.__msSeekTo = function(tSec, frameIdx) {
          if (typeof window.__msSetClock === 'function') window.__msSetClock(tSec);
          if (window.__reel && typeof window.__reel.renderFrame === 'function') {
            window.__reel.renderFrame(tSec);
            return 'reel';
          }
          if (typeof window.__msCustomSeek === 'function') {
            window.__msCustomSeek(tSec, frameIdx);
            return 'custom';
          }
          if (typeof window.renderAtFrame === 'function') {
            window.renderAtFrame(frameIdx);
            return 'renderAtFrame';
          }
          if (typeof window.__threeRenderAtFrame === 'function') {
            window.__threeRenderAtFrame(frameIdx);
            return 'three';
          }
          // Seek root GSAP timelines
          if (window.__timelines && typeof window.__timelines === 'object') {
            for (const tl of Object.values(window.__timelines)) {
              try { tl.pause(); tl.time(tSec, false); } catch {}
            }
          }
          // Seek multi-scene composition slots (fixes old HyperFrames sweep_static!)
          const slots = document.querySelectorAll('[data-composition-src]');
          slots.forEach(slot => {
            const start = Number(slot.dataset.start || 0);
            const dur = Number(slot.dataset.duration || 0);
            const active = tSec >= start && tSec < start + dur;
            slot.style.visibility = active ? 'visible' : 'hidden';
            slot.style.opacity = active ? '1' : '0';
            if (active) {
              const ifr = slot.querySelector('iframe');
              try {
                const win = ifr?.contentWindow;
                if (win?.__timelines) {
                  for (const tl of Object.values(win.__timelines)) {
                    tl.pause();
                    tl.time(Math.max(0, tSec - start), false);
                  }
                }
                if (win?.document?.getAnimations) {
                  for (const a of win.document.getAnimations()) {
                    try { a.pause(); a.currentTime = Math.max(0, tSec - start) * 1000; } catch {}
                  }
                }
              } catch {}
            }
          });
          // Pause & seek root CSS/WAAPI animations
          if (document.getAnimations) {
            for (const a of document.getAnimations()) {
              try { a.pause(); a.currentTime = tSec * 1000; } catch {}
            }
          }
          return 'timeline';
        };
        return window.__msPrepareSubScenes();
      })()`,
      awaitPromise: true
    });

    const evalJson = async expression => {
      const out = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (out?.exceptionDetails) {
        throw new Error('Page evaluation failed: ' + (out.exceptionDetails.text || out.exceptionDetails.exception?.description || 'error'));
      }
      return out?.result?.value;
    };

    const capturePng = async () => {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      return Buffer.from(shot.data, 'base64');
    };

    return await fn({ cdp, evalJson, capturePng, browser, runtimeErrors, failedRequests });
  } finally {
    if (cdp) cdp.close();
    if (child && child.exitCode === null) {
      try { child.kill(); } catch {}
      await new Promise(r => { child.once('close', r); setTimeout(r, 1500).unref?.(); });
    }
    await server.close().catch(() => {});
    for (let i = 0; i < 4; i++) {
      try { await rm(userDataDir, { recursive: true, force: true }); break; }
      catch { await new Promise(r => setTimeout(r, 150)); }
    }
  }
}

export async function runNativeBrowserQa({ compositionDir, entryHtml = 'index.html', width, height, fps = 30, durationSeconds, safeAreaPercent = 5, env = process.env, signal } = {}) {
  const safeTop = Math.round(height * (safeAreaPercent / 100));
  const safeBottom = height - safeTop;
  const totalFrames = Math.max(1, Math.round(durationSeconds * fps));
  const sampleTimes = [...new Set([
    0,
    Math.max(0, durationSeconds * 0.25),
    Math.max(0, durationSeconds * 0.5),
    Math.max(0, durationSeconds * 0.75),
    Math.max(0, durationSeconds - 1 / fps)
  ])];

  return withChromiumPage({ compositionDir, entryHtml, width, height, env, signal }, async ({ evalJson, capturePng, browser, runtimeErrors, failedRequests }) => {
    const layoutFindings = [];
    const contrastFindings = [];
    const hashes = [];

    for (const t of sampleTimes) {
      const frame = Math.min(totalFrames - 1, Math.max(0, Math.round(t * fps)));
      await evalJson(`(async () => { window.__msSeekTo(${t.toFixed(6)}, ${frame}); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return true; })()`);
      const png = await capturePng();
      hashes.push(createHash('sha256').update(png).digest('hex'));

      const domAudit = await evalJson(`(() => {
        const W = ${width}, H = ${height};
        const parseRgba = s => {
          const m = /rgba?\\(([\\d.]+)[, ]+([\\d.]+)[, ]+([\\d.]+)(?:[, /]+([\\d.]+))?\\)/.exec(s || '');
          if (!m) return null;
          return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
        };
        const lum = c => {
          const ch = [c.r, c.g, c.b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
          return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
        };
        const docs = [document];
        for (const ifr of document.querySelectorAll('iframe')) {
          try { if (ifr.contentDocument && getComputedStyle(ifr.parentElement || ifr).visibility !== 'hidden') docs.push(ifr.contentDocument); } catch {}
        }
        const overflows = [];
        const lowContrast = [];
        for (const d of docs) {
          for (const el of d.querySelectorAll('div,span,p,h1,h2,h3')) {
            const txt = (el.textContent || '').trim();
            if (!txt || el.children.length > 0) continue;
            const cs = (d.defaultView || window).getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) continue;
            if (r.left < -4 || r.top < -4 || r.right > W + 4 || r.bottom > H + 4) {
              overflows.push({ text: txt.slice(0, 60), rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) } });
            }
            const fg = parseRgba(cs.color);
            const bg = parseRgba(cs.backgroundColor);
            if (fg && bg && bg.a > 0.6) {
              const l1 = Math.max(lum(fg), lum(bg)), l2 = Math.min(lum(fg), lum(bg));
              const ratio = (l1 + 0.05) / (l2 + 0.05);
              const minReq = parseFloat(cs.fontSize) >= 24 ? 3.0 : 4.5;
              if (ratio < minReq) lowContrast.push({ text: txt.slice(0, 60), ratio: Number(ratio.toFixed(2)), required: minReq });
            }
          }
        }
        return { overflows: overflows.slice(0, 12), lowContrast: lowContrast.slice(0, 12) };
      })()`);

      for (const o of domAudit?.overflows || []) {
        layoutFindings.push({ code: 'canvas_overflow', severity: 'warning', time: Number(t.toFixed(3)), message: `Text "${o.text}" extends outside ${width}x${height} canvas.`, rect: o.rect });
      }
      for (const c of domAudit?.lowContrast || []) {
        contrastFindings.push({ code: 'low_contrast', severity: 'warning', time: Number(t.toFixed(3)), message: `Text "${c.text}" contrast ${c.ratio}:1 below ${c.required}:1.` });
      }
    }

    const uniqueFrames = new Set(hashes).size;
    const motionDetected = totalFrames <= 1 || uniqueFrames > 1;
    const ok = runtimeErrors.length === 0 && failedRequests.length === 0;
    return {
      ok,
      engine: NATIVE_RENDERER_NAME,
      version: NATIVE_RENDERER_VERSION,
      browserPath: browser.path,
      browserSource: browser.source,
      runtime: { ok: runtimeErrors.length === 0, errorCount: runtimeErrors.length, findings: runtimeErrors.map(m => ({ severity: 'error', message: m })) },
      network: { ok: failedRequests.length === 0, errorCount: failedRequests.length, findings: failedRequests },
      layout: { ok: true, warningCount: layoutFindings.length, findings: layoutFindings, safeTop, safeBottom },
      contrast: { ok: true, warningCount: contrastFindings.length, findings: contrastFindings },
      motion: { ok: true, enabled: true, uniqueSamples: uniqueFrames, totalSamples: sampleTimes.length, motionDetected },
      samples: sampleTimes.map(s => Number(s.toFixed(3)))
    };
  });
}

export async function renderCompositionToMp4({
  compositionDir,
  entryHtml = 'index.html',
  outputFile,
  width,
  height,
  frameRate = { numerator: 30, denominator: 1 },
  durationFrames,
  quality = 'standard',
  motionBlur = false,
  motionBlurSamples = 1,
  seedRandom = true,
  freezeClock = false,
  randomSeed = 0x4d533130,
  onProgress = () => {},
  onLine = () => {},
  env = process.env,
  signal
} = {}) {
  const num = Number(frameRate?.numerator);
  const den = Number(frameRate?.denominator);
  if (!Number.isInteger(num) || num <= 0 || !Number.isInteger(den) || den <= 0) {
    throw new Error('renderCompositionToMp4 requires a positive rational frameRate.');
  }
  const totalFrames = Math.max(1, Math.round(Number(durationFrames)));
  const fpsVal = num / den;
  const fpsArg = den === 1 ? String(num) : `${num}/${den}`;
  const blurSamples = motionBlur ? Math.max(2, Math.min(8, Math.round(Number(motionBlurSamples) || 4))) : Math.max(1, Math.min(8, Math.round(Number(motionBlurSamples) || 1)));
  const subFpsVal = fpsVal * blurSamples;
  const subFpsArg = den === 1 ? String(num * blurSamples) : `${num * blurSamples}/${den}`;
  const prof = QUALITY_PROFILES[quality] || QUALITY_PROFILES.standard;
  const ffmpegExe = resolveMediaExecutable('ffmpeg').executable || 'ffmpeg';

  await mkdir(path.dirname(outputFile), { recursive: true });

  return withChromiumPage({ compositionDir, entryHtml, width, height, alpha: false, seedRandom, freezeClock, randomSeed, env, signal }, async ({ evalJson, capturePng, browser, runtimeErrors }) => {
    const blurFilter = blurSamples > 1
      ? ['-vf', `tmix=frames=${blurSamples},select='not(mod(n+1\\,${blurSamples}))',setpts=N/(${fpsVal})/TB`]
      : [];
    const ffArgs = [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'image2pipe', '-vcodec', 'png', '-framerate', subFpsArg, '-i', '-',
      ...blurFilter,
      '-c:v', 'libx264', '-preset', prof.preset, '-crf', prof.crf,
      '-pix_fmt', 'yuv420p', '-r', fpsArg,
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-movflags', '+faststart',
      outputFile
    ];
    const ff = spawn(ffmpegExe, ffArgs, { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'], signal });
    let ffErr = '';
    ff.stderr.setEncoding('utf8');
    ff.stderr.on('data', c => { ffErr += c; onLine({ stream: 'stderr', text: c }); });
    const ffDone = new Promise((resolve, reject) => {
      ff.once('error', reject);
      ff.once('close', code => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${ffErr.slice(-1500)}`)));
    });

    try {
      // 180-degree shutter covers [t, t + 0.5 / fps) divided across blurSamples sub-frames.
      const shutterDuration = 0.5 / fpsVal;
      for (let frame = 0; frame < totalFrames; frame += 1) {
        if (signal?.aborted) throw new Error('Render cancelled.');
        for (let s = 0; s < blurSamples; s += 1) {
          const offset = blurSamples > 1 ? (s / blurSamples) * shutterDuration : 0;
          const tSec = frame / fpsVal + offset;
          await evalJson(`(async () => { window.__msSeekTo(${tSec.toFixed(6)}, ${frame}); await new Promise(r => requestAnimationFrame(r)); return true; })()`);
          const png = await capturePng();
          if (!ff.stdin.write(png)) {
            await new Promise(resolve => ff.stdin.once('drain', resolve));
          }
        }
        if (frame === 0 || (frame + 1) % 15 === 0 || frame === totalFrames - 1) {
          onProgress({ stage: 'rendering', progress: 25 + Math.round(((frame + 1) / totalFrames) * 60), frame: frame + 1, totalFrames });
        }
      }
      ff.stdin.end();
      await ffDone;
    } catch (err) {
      try { ff.kill(); } catch {}
      throw err;
    }

    return {
      engine: NATIVE_RENDERER_NAME,
      version: NATIVE_RENDERER_VERSION,
      browserPath: browser.path,
      browserSource: browser.source,
      frameCount: totalFrames,
      fps: fpsArg,
      quality,
      motionBlurSamples: blurSamples,
      seedRandom,
      runtimeErrors
    };
  });
}

export async function renderCompositionToAlphaSequence({
  compositionDir,
  entryHtml = 'index.html',
  framesDir,
  width,
  height,
  frameRate = { numerator: 30, denominator: 1 },
  durationFrames,
  onProgress = () => {},
  env = process.env,
  signal
} = {}) {
  const fpsVal = Number(frameRate.numerator) / Number(frameRate.denominator);
  const totalFrames = Math.max(1, Math.round(Number(durationFrames)));
  await mkdir(framesDir, { recursive: true });

  return withChromiumPage({ compositionDir, entryHtml, width, height, alpha: true, env, signal }, async ({ evalJson, capturePng, browser, runtimeErrors }) => {
    const frames = [];
    for (let frame = 0; frame < totalFrames; frame += 1) {
      if (signal?.aborted) throw new Error('Alpha render cancelled.');
      const tSec = frame / fpsVal;
      await evalJson(`(async () => { window.__msSeekTo(${tSec.toFixed(6)}, ${frame}); await new Promise(r => requestAnimationFrame(r)); return true; })()`);
      const pngBytes = await capturePng();
      // Verify PNG IHDR color type byte 25 === 6 (RGBA)
      if (pngBytes.length < 26 || pngBytes[25] !== 6) {
        throw new Error(`Alpha frame ${frame} lost transparency (PNG color type ${pngBytes.length > 25 ? pngBytes[25] : 'unknown'}, expected 6/RGBA).`);
      }
      const outPath = path.join(framesDir, `frame-${String(frame).padStart(4, '0')}.png`);
      await writeFile(outPath, pngBytes);
      frames.push(outPath);
      if (frame === 0 || (frame + 1) % 10 === 0 || frame === totalFrames - 1) {
        onProgress({ stage: 'rendering-alpha', progress: 25 + Math.round(((frame + 1) / totalFrames) * 60), frame: frame + 1, totalFrames });
      }
    }
    return {
      engine: NATIVE_RENDERER_NAME,
      version: NATIVE_RENDERER_VERSION,
      browserPath: browser.path,
      browserSource: browser.source,
      frames,
      frameCount: frames.length,
      runtimeErrors
    };
  });
}

export async function captureCompositionSnapshots({
  compositionDir,
  entryHtml = 'index.html',
  outputDir,
  timesSeconds = [],
  width,
  height,
  fps = 30,
  env = process.env,
  signal
} = {}) {
  await mkdir(outputDir, { recursive: true });
  return withChromiumPage({ compositionDir, entryHtml, width, height, env, signal }, async ({ evalJson, capturePng }) => {
    const files = [];
    for (let i = 0; i < timesSeconds.length; i += 1) {
      const t = Math.max(0, Number(timesSeconds[i]) || 0);
      const frame = Math.round(t * fps);
      await evalJson(`(async () => { window.__msSeekTo(${t.toFixed(6)}, ${frame}); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return true; })()`);
      const png = await capturePng();
      const target = path.join(outputDir, `frame-${String(i + 1).padStart(2, '0')}.png`);
      await writeFile(target, png);
      files.push({ atSeconds: t, path: target, bytes: png.length });
    }
    return files;
  });
}

/**
 * Generates visual motion-debugging views inspired by Phantom-Con-Artist/jatraa (MIT):
 *   - 'onion': blends multiple sampled moments into one onion-skin PNG (reveals arcs & spacing).
 *   - 'slice': slit-scan strip stacking one horizontal row across frames (moving edges draw easing curves).
 *   - 'before-after': side-by-side comparison PNG + amplified pixel-diff strip between two moments.
 */
export async function captureDebugViews({
  compositionDir,
  entryHtml = 'index.html',
  outputDir,
  width,
  height,
  fps = 30,
  timesSeconds = [0, 0.25, 0.5, 0.75, 1.0],
  mode = 'onion',
  sliceY = 0.5,
  sliceHeight = 6,
  env = process.env,
  signal
} = {}) {
  await mkdir(outputDir, { recursive: true });
  const times = timesSeconds.map(t => Math.max(0, Number(t) || 0));
  if (!times.length) throw new Error('captureDebugViews requires at least one sample timestamp.');

  return withChromiumPage({ compositionDir, entryHtml, width, height, env, signal }, async ({ evalJson, capturePng }) => {
    const framesB64 = [];
    for (const t of times) {
      const frame = Math.round(t * fps);
      await evalJson(`(async () => { window.__msSeekTo(${t.toFixed(6)}, ${frame}); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return true; })()`);
      const png = await capturePng();
      framesB64.push(png.toString('base64'));
    }

    const outDataUrl = await evalJson(`(async () => {
      const mode = ${JSON.stringify(mode)};
      const W = ${Number(width)}, H = ${Number(height)};
      const imgs = [];
      for (const b64 of ${JSON.stringify(framesB64)}) {
        const im = new Image();
        im.src = 'data:image/png;base64,' + b64;
        await im.decode();
        imgs.push(im);
      }
      const c = document.createElement('canvas');
      const ctx = c.getContext('2d');
      if (mode === 'onion') {
        c.width = W; c.height = H;
        ctx.fillStyle = '#0e1116';
        ctx.fillRect(0, 0, W, H);
        imgs.forEach((im, idx) => {
          ctx.globalAlpha = idx === imgs.length - 1 ? 1.0 : Math.max(0.16, 0.65 / Math.max(1, imgs.length - idx));
          ctx.drawImage(im, 0, 0, W, H);
        });
        ctx.globalAlpha = 1;
      } else if (mode === 'slice') {
        const rowH = Math.max(2, Math.min(48, Math.round(${Number(sliceHeight) || 6})));
        const srcY = Math.max(0, Math.min(H - rowH, Math.round(H * ${Number(sliceY)} - rowH / 2)));
        c.width = W; c.height = rowH * imgs.length;
        imgs.forEach((im, idx) => {
          ctx.drawImage(im, 0, srcY, W, rowH, 0, idx * rowH, W, rowH);
        });
      } else if (mode === 'before-after') {
        const a = imgs[0], b = imgs[imgs.length - 1];
        c.width = W * 3; c.height = H;
        ctx.drawImage(a, 0, 0, W, H);
        ctx.drawImage(b, W, 0, W, H);
        const ta = document.createElement('canvas'); ta.width = W; ta.height = H;
        const tb = document.createElement('canvas'); tb.width = W; tb.height = H;
        const ca = ta.getContext('2d'), cb = tb.getContext('2d');
        ca.drawImage(a, 0, 0, W, H); cb.drawImage(b, 0, 0, W, H);
        const da = ca.getImageData(0, 0, W, H).data;
        const db = cb.getImageData(0, 0, W, H).data;
        const diff = ctx.createImageData(W, H);
        for (let i = 0; i < da.length; i += 4) {
          const d = (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2])) * 2;
          diff.data[i] = Math.min(255, d);
          diff.data[i + 1] = Math.min(255, Math.round(d * 0.25));
          diff.data[i + 2] = Math.min(255, Math.round(d * 0.75));
          diff.data[i + 3] = 255;
        }
        ctx.putImageData(diff, W * 2, 0);
      } else {
        throw new Error('Unsupported debug view mode: ' + mode);
      }
      return c.toDataURL('image/png');
    })()`);

    const pngBuf = Buffer.from(outDataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');
    const outPath = path.join(outputDir, `debug-${mode}.png`);
    await writeFile(outPath, pngBuf);
    return { mode, path: outPath, bytes: pngBuf.length, samples: times.map(t => Number(t.toFixed(3))) };
  });
}

/**
 * Measures DOM element bounding boxes across sampled frames (including active
 * multi-scene `data-composition-src` iframes) and checks zero-eval claim assertions.
 */
export async function evaluateClaimsInBrowser({
  compositionDir,
  entryHtml = 'index.html',
  width,
  height,
  fps = 30,
  durationSeconds,
  claims = [],
  sampleCount = 8,
  env = process.env,
  signal
} = {}) {
  const totalFrames = Math.max(1, Math.round(durationSeconds * fps));
  const steps = Math.max(2, Math.min(60, Math.round(Number(sampleCount) || 8)));
  const sampleTimes = [...new Set(Array.from({ length: steps }, (_, i) => (i / (steps - 1)) * Math.max(0, durationSeconds - 1 / fps)))];

  return withChromiumPage({ compositionDir, entryHtml, width, height, env, signal }, async ({ evalJson }) => {
    const snapshots = [];
    for (const t of sampleTimes) {
      const frame = Math.min(totalFrames - 1, Math.max(0, Math.round(t * fps)));
      await evalJson(`(async () => { window.__msSeekTo(${t.toFixed(6)}, ${frame}); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return true; })()`);
      const layers = await evalJson(`(() => {
        const out = {};
        const scan = (doc, win) => {
          for (const el of doc.querySelectorAll('[id], [data-layer-id]')) {
            const key = el.getAttribute('data-layer-id') || el.id;
            if (!key) continue;
            const cs = win.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (cs.display === 'none' || cs.visibility === 'hidden') continue;
            out[key] = {
              left: Number(r.left.toFixed(1)),
              top: Number(r.top.toFixed(1)),
              right: Number(r.right.toFixed(1)),
              bottom: Number(r.bottom.toFixed(1)),
              cx: Number((r.left + r.width / 2).toFixed(1)),
              cy: Number((r.top + r.height / 2).toFixed(1)),
              w: Number(r.width.toFixed(1)),
              h: Number(r.height.toFixed(1)),
              opacity: Number(parseFloat(cs.opacity || '1').toFixed(3))
            };
          }
        };
        scan(document, window);
        for (const ifr of document.querySelectorAll('iframe')) {
          try {
            if (ifr.contentDocument && getComputedStyle(ifr.parentElement || ifr).visibility !== 'hidden') {
              scan(ifr.contentDocument, ifr.contentWindow || window);
            }
          } catch {}
        }
        return out;
      })()`);
      snapshots.push({ frame, timeSeconds: t, width, height, layers });
    }
    return { engine: NATIVE_RENDERER_NAME, version: NATIVE_RENDERER_VERSION, ...evaluateClaims(claims, snapshots), snapshots };
  });
}
