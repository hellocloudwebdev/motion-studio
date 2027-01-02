// On-demand local model lifecycle controller.
// Local models NEVER auto-start with Motion Studio. The agent calls start()
// only right before inference/synthesis and stop() immediately afterward to
// free RAM/CPU/VRAM.

const activeControllers = new Map();

export function registerActiveLocalModelRun(modelKey, controller) {
  if (!modelKey || !controller) return;
  let set = activeControllers.get(modelKey);
  if (!set) { set = new Set(); activeControllers.set(modelKey, set); }
  set.add(controller);
}

export function unregisterActiveLocalModelRun(modelKey, controller) {
  const set = activeControllers.get(modelKey);
  if (!set) return;
  set.delete(controller);
  if (set.size === 0) activeControllers.delete(modelKey);
}

async function fetchJsonSafe(url, opts, fetchImpl) {
  const res = await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  const txt = await res.text();
  return txt ? JSON.parse(txt) : {};
}

export function createLocalModelLifecycle({ fetchImpl = fetch } = {}) {
  return {
    async status({ target = 'all', ollamaUrl = 'http://127.0.0.1:11434', lmStudioUrl = 'http://127.0.0.1:1234' } = {}) {
      const out = { autoStartOnBoot: false };
      if (target === 'all' || target === 'kokoro-local') {
        const running = activeControllers.get('kokoro-local')?.size || 0;
        out.kokoroLocal = {
          mode: 'on-demand-oneshot',
          running: running > 0,
          activeRuns: running,
          note: 'Runs only during synthesis and exits immediately afterward to release RAM/CPU.'
        };
      }
      if (target === 'all' || target === 'ollama') {
        try {
          const data = await fetchJsonSafe(ollamaUrl.replace(/\/+$/, '') + '/api/ps', { method: 'GET' }, fetchImpl);
          const models = Array.isArray(data?.models) ? data.models.map(m => ({ name: m.name || m.model, sizeBytes: m.size || null, expiresAt: m.expires_at || null })) : [];
          out.ollama = { reachable: true, runningModels: models };
        } catch {
          out.ollama = { reachable: false, runningModels: [] };
        }
      }
      if (target === 'all' || target === 'lm-studio') {
        try {
          const data = await fetchJsonSafe(lmStudioUrl.replace(/\/+$/, '') + '/api/v0/models', { method: 'GET' }, fetchImpl);
          const list = Array.isArray(data?.data) ? data.data : [];
          out.lmStudio = {
            reachable: true,
            loadedModels: list.filter(m => m?.state === 'loaded').map(m => ({ id: m.id, state: m.state }))
          };
        } catch {
          out.lmStudio = { reachable: false, loadedModels: [] };
        }
      }
      return out;
    },

    async start({ target, model = null, ollamaUrl = 'http://127.0.0.1:11434', keepAlive = '5m' } = {}) {
      if (target === 'kokoro-local') {
        return {
          ok: true,
          target,
          mode: 'on-demand-oneshot',
          message: 'Kokoro-82M uses on-demand startup: it will load only when generate_narration runs and shut down automatically right after audio finishes.'
        };
      }
      if (target === 'ollama') {
        if (!model) throw new Error('Specify a model name when starting an Ollama model.');
        const base = ollamaUrl.replace(/\/+$/, '');
        if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(base)) {
          throw new Error('ollamaUrl must be loopback HTTP (127.0.0.1 / localhost).');
        }
        await fetchJsonSafe(base + '/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, prompt: '', keep_alive: keepAlive, stream: false })
        }, fetchImpl);
        return { ok: true, target, model, state: 'loaded', keepAlive, message: `Loaded "${model}" in Ollama. Remember to call stop when done.` };
      }
      return { ok: false, target, message: `Managed start is not supported for "${target}". Start it manually only when needed.` };
    },

    async stop({ target = 'all', model = null, ollamaUrl = 'http://127.0.0.1:11434', reason = 'Agent finished local model task.' } = {}) {
      const stopped = [];
      if (target === 'all' || target === 'kokoro-local') {
        const set = activeControllers.get('kokoro-local');
        const count = set ? set.size : 0;
        if (set) {
          for (const ctrl of [...set]) {
            try { ctrl.abort(new Error(reason)); } catch {}
          }
          activeControllers.delete('kokoro-local');
        }
        stopped.push({ target: 'kokoro-local', cancelledActiveRuns: count, state: 'idle' });
      }
      if (target === 'all' || target === 'ollama') {
        const base = ollamaUrl.replace(/\/+$/, '');
        if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(base)) {
          throw new Error('ollamaUrl must be loopback HTTP (127.0.0.1 / localhost).');
        }
        let targets = model ? [model] : [];
        if (!targets.length) {
          try {
            const ps = await fetchJsonSafe(base + '/api/ps', { method: 'GET' }, fetchImpl);
            targets = (ps?.models || []).map(m => m?.name || m?.model).filter(Boolean);
          } catch {
            targets = [];
          }
        }
        const unloaded = [];
        for (const mName of targets) {
          try {
            await fetchJsonSafe(base + '/api/generate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: mName, prompt: '', keep_alive: 0, stream: false })
            }, fetchImpl);
            unloaded.push(mName);
          } catch { /* ignore unreachable/already unloaded */ }
        }
        stopped.push({ target: 'ollama', unloadedModels: unloaded, state: unloaded.length ? 'unloaded' : 'idle' });
      }
      if (target === 'lm-studio') {
        stopped.push({ target: 'lm-studio', state: 'unsupported', note: 'LM Studio unloading is controlled by LM Studio (or its "lms unload" CLI); no managed process was started by Motion Studio.' });
      }
      return { ok: true, stopped };
    }
  };
}
