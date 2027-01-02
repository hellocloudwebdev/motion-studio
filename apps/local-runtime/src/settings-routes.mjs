// Modular runtime routes for providers, audio models, settings info, skills
// CRUD, and MCP Hub management (extracted from server.mjs in Phase 3 Task 3.4).

import { randomBytes } from 'node:crypto';
import { lstat, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  activateProviderEntry,
  deleteProviderEntry,
  deleteProviderSecret,
  getProviderSummary,
  resolveProviderSlotRuntime,
  saveProviderEntry,
  saveProviderSettings
} from '../../../packages/orchestrator/src/provider-config.mjs';
import { addCustomModel, downloadModel, importLocalModelFile, listModels, removeModel, saveUploadedModelStream } from '../../../packages/orchestrator/src/model-catalog.mjs';
import { buildClientMcpConfigs, deleteMcpServer, listMcpServers, probeMcpServer, saveMcpServer } from '../../../packages/orchestrator/src/mcp-hub.mjs';
import {
  SLASH_COMMANDS,
  createSkill,
  deleteSkill,
  getSkill,
  listProviderModels,
  listSessions,
  listSkills,
  updateSkill
} from '../../../packages/agent-harness/src/index.mjs';
import { chatTurn } from '../../../packages/agent-harness/src/llm-client.mjs';
import { FISH_AUDIO_DEFAULT_BASE_URL, FISH_AUDIO_MODELS, listFishAudioMcpTools } from '../../../packages/speech-adapter/src/fish-audio.mjs';
import { setupKokoroRuntime } from './kokoro-runtime-setup.mjs';
import {
  craftSettingsPath,
  detectCraftCliCapabilities,
  loadCraftSettings,
  resolveCraftCommand,
  resolveScultaCommand,
  saveCraftSettings
} from '../../../packages/craft-mcp-client/src/index.mjs';

export function createSettingsRoutes({
  repoRoot,
  projectsRoot,
  skillsRoot,
  configDir,
  modelsDir,
  sessionsDir,
  host,
  getActualPort,
  secretStore,
  providerOpts,
  modelOpts,
  sessOpts,
  mcpTokenSecret,
  getMcpTokenState,
  setMcpTokenState,
  governance,
  listSkillNames,
  listProjectsSummary,
  runFixedNodeOrBinary,
  send,
  readJson
}) {
  let cachedConfiguredSlots = null;
  const cacheConfiguredSlots = summary => {
    cachedConfiguredSlots = {
      at: Date.now(),
      slots: summary.slots.map(s => ({ id: s.id, provider: s.provider, hasKey: Boolean(s.hasApiKey || s.hasAuthToken) }))
    };
    return cachedConfiguredSlots.slots;
  };
  const invalidateConfiguredSlots = () => { cachedConfiguredSlots = null; };
  let cachedFilmcraftKokoro = null;
  const invalidateFilmcraftKokoro = () => { cachedFilmcraftKokoro = null; };
  const modelInstallProgress = new Map();
  const formatBytesShort = bytes => {
    const n = Number(bytes) || 0;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };
  const setProgress = (id, patch) => {
    const prev = modelInstallProgress.get(id) || { id, active: false, phase: 'idle', downloadedBytes: 0, totalBytes: null, percent: null, message: '', error: null };
    const next = { ...prev, ...patch, id, updatedAt: Date.now() };
    modelInstallProgress.set(id, next);
    return next;
  };
  const resolveFilmcraftKokoroDirs = () => {
    const home = os.homedir();
    const candidates = [];
    if (process.platform === 'win32') {
      candidates.push(path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'FilmCraft', 'models', 'kokoro-82m'));
    } else if (process.platform === 'darwin') {
      candidates.push(path.join(home, 'Library', 'Application Support', 'FilmCraft', 'models', 'kokoro-82m'));
    } else {
      candidates.push(path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'FilmCraft', 'models', 'kokoro-82m'));
      candidates.push(path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'FilmCraft', 'models', 'kokoro-82m'));
    }
    const suffix = path.join('FilmCraft', 'models', 'kokoro-82m');
    return [...new Set(candidates.map(p => path.resolve(p)).filter(p => p.endsWith(suffix)))];
  };
  const probeFilmcraftKokoroStatus = async ({ force = false } = {}) => {
    if (!force && cachedFilmcraftKokoro && Date.now() - cachedFilmcraftKokoro.at < 15_000) {
      return cachedFilmcraftKokoro.status;
    }
    let status;
    try {
      const fc = await resolveCraftCommand({ app: 'filmcraft', env: process.env });
      const raw = await runFixedNodeOrBinary(fc, ['exec', 'tts.voices'], 20_000);
      const parsed = JSON.parse(raw);
      const pkg = parsed?.package || {};
      status = {
        available: Boolean(pkg.available),
        installed: Boolean(pkg.installed),
        missingBytes: Number.isFinite(pkg.missingBytes) ? pkg.missingBytes : null,
        size: Number.isFinite(pkg.size) ? pkg.size : null
      };
    } catch (err) {
      status = { available: false, installed: false, missingBytes: null, error: String(err?.message || err) };
    }
    cachedFilmcraftKokoro = { at: Date.now(), status };
    return status;
  };
  const listModelsWithStatus = async () => listModels(modelOpts);
  const getConfiguredSlots = async () => {
    if (!cachedConfiguredSlots || Date.now() - cachedConfiguredSlots.at > 60_000) {
      cacheConfiguredSlots(await getProviderSummary(providerOpts));
    }
    return cachedConfiguredSlots.slots;
  };

  async function runProviderSlotTest(slotId, entryId = null, { ping = false } = {}) {
    const cfg = await resolveProviderSlotRuntime(slotId, entryId ? { ...providerOpts, entryId } : providerOpts);
    if (slotId === 'llm') {
      if (ping) {
        const t0 = Date.now();
        const reply = await chatTurn({
          provider: cfg.provider,
          baseUrl: cfg.baseUrl,
          model: cfg.model,
          authMode: cfg.authMode,
          apiKey: cfg.apiKey,
          authToken: cfg.authToken,
          customHeaders: cfg.customHeaders,
          messages: [{ role: 'user', content: 'Reply with OK only.' }],
          maxTokens: 32,
          temperature: 0,
          stream: false,
          maxRetries: 0,
          timeoutMs: 20_000
        });
        return {
          ok: true,
          mode: 'ping',
          slot: slotId,
          entryId: cfg.entryId,
          label: cfg.label,
          provider: cfg.provider,
          model: reply.model,
          endpoint: reply.endpoint,
          latencyMs: Date.now() - t0,
          sample: String(reply.text || '').trim().slice(0, 80)
        };
      }
      const resModels = await listProviderModels({
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        authMode: cfg.authMode,
        apiKey: cfg.apiKey,
        authToken: cfg.authToken,
        customHeaders: cfg.customHeaders
      });
      return { ok: true, mode: 'models', slot: slotId, entryId: cfg.entryId, label: cfg.label, provider: cfg.provider, modelCount: resModels.models.length, endpoint: resModels.endpoint };
    }
    if (slotId === 'audio' && cfg.transport === 'mcp' && cfg.provider !== 'local') {
      const listed = await listFishAudioMcpTools({
        mcpUrl: cfg.mcpUrl,
        baseUrl: cfg.baseUrl,
        authMode: cfg.authMode,
        apiKey: cfg.apiKey,
        authToken: cfg.authToken,
        model: cfg.model
      });
      return {
        ok: true,
        mode: 'mcp-tools',
        slot: slotId,
        entryId: cfg.entryId,
        label: cfg.label,
        provider: cfg.provider,
        transport: 'mcp',
        mcpUrl: listed.mcpUrl,
        toolCount: listed.tools.length,
        tools: listed.tools
      };
    }
    return {
      ok: true,
      slot: slotId,
      entryId: cfg.entryId,
      label: cfg.label,
      provider: cfg.provider,
      enabled: cfg.enabled,
      baseUrl: cfg.baseUrl || null,
      hasCredentials: Boolean(cfg.apiKey || cfg.authToken),
      note: 'Config validated without incurring provider spend.'
    };
  }

  async function discoverModelsForSlot(slotId, input = {}) {
    const entryId = typeof input.entryId === 'string' && input.entryId.trim() ? input.entryId.trim().toLowerCase() : null;
    let savedCfg = null;
    try {
      savedCfg = await resolveProviderSlotRuntime(slotId, entryId ? { ...providerOpts, entryId } : providerOpts);
    } catch (err) {
      if (!input.baseUrl) throw err;
    }
    const provider = typeof input.provider === 'string' && input.provider.trim()
      ? input.provider.trim()
      : (savedCfg?.provider || 'custom');
    const requestedBase = typeof input.baseUrl === 'string' && input.baseUrl.trim()
      ? input.baseUrl.trim()
      : (savedCfg?.baseUrl || '');
    const normBasePrefix = u => String(u || '').trim().replace(/\/+$/, '').replace(/\/(chat\/completions|responses|messages|images\/generations|videos\/generations|tts|audio\/speech|mcp)$/i, '');
    const normalizedReqBase = normBasePrefix(requestedBase);
    const normalizedSavedBase = normBasePrefix(savedCfg?.baseUrl);
    const canReuseVault = Boolean(savedCfg) && normalizedReqBase === normalizedSavedBase && provider === savedCfg.provider;
    const typedKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : '';
    const typedTok = typeof input.authToken === 'string' && input.authToken.trim() ? input.authToken.trim() : '';
    const apiKey = typedKey || (canReuseVault ? savedCfg.apiKey : '');
    const authToken = typedTok || (canReuseVault ? savedCfg.authToken : '');
    const authMode = typeof input.authMode === 'string' && input.authMode.trim()
      ? input.authMode.trim().toLowerCase()
      : (savedCfg?.authMode || 'auto');
    const modality = slotId === 'image-gen' ? 'image' : (slotId === 'video-gen' ? 'video' : null);

    if (slotId === 'audio' && provider === 'local') {
      const cat = await listModels(modelOpts);
      const localList = (cat.models || []).map(m => ({
        id: m.id,
        label: `${m.name || m.id}${m.installed ? ' (installed)' : ' (not installed)'}`
      }));
      return {
        ok: true,
        slot: slotId,
        entryId: savedCfg?.entryId || entryId || null,
        provider,
        endpoint: 'local:model-catalog',
        models: localList,
        totalAvailable: localList.length
      };
    }

    const fishAudioCatalog = () => FISH_AUDIO_MODELS.map(id => ({
      id,
      label: id.endsWith('-free') ? `${id} (Fish Audio free tier)` : `${id} (Fish Audio)`
    }));

    const isDefaultFishBase = (() => {
      if (!requestedBase) return true;
      try { return new URL(requestedBase).origin === FISH_AUDIO_DEFAULT_BASE_URL; }
      catch { return false; }
    })();

    if (slotId === 'audio' && provider === 'fish-audio' && isDefaultFishBase) {
      const catalog = fishAudioCatalog();
      return {
        ok: true,
        slot: slotId,
        entryId: savedCfg?.entryId || entryId || null,
        provider,
        endpoint: 'builtin:fish-audio-catalog',
        models: catalog,
        totalAvailable: catalog.length,
        warning: 'Fish Audio does not expose a REST /models endpoint; loaded the built-in Fish Audio model list.'
      };
    }

    try {
      const resModels = await listProviderModels({
        provider, baseUrl: requestedBase, authMode, apiKey, authToken, customHeaders: canReuseVault ? savedCfg?.customHeaders : null, modality, timeoutMs: 10_000
      });
      return {
        ok: true,
        slot: slotId,
        entryId: savedCfg?.entryId || entryId || null,
        provider,
        endpoint: resModels.endpoint || null,
        models: resModels.models,
        totalAvailable: resModels.totalAvailable ?? resModels.models.length,
        ...(resModels.note ? { warning: resModels.note } : {})
      };
    } catch (err) {
      if ([404, 405, 501].includes(err?.httpStatus) || /Unexpected token|not valid JSON/i.test(String(err?.message || ''))) {
        return {
          ok: false,
          slot: slotId,
          entryId: savedCfg?.entryId || entryId || null,
          provider,
          endpoint: err?.endpoint || null,
          models: [],
          warning: slotId === 'audio'
            ? `Provider "${provider}" does not expose a standard /models endpoint. Use "Fetch MCP tools" for MCP servers or enter a model ID manually.`
            : `Provider "${provider}" does not expose a standard /models endpoint. Enter a model ID manually.`
        };
      }
      const keyMismatchHint = !canReuseVault && !typedKey && !typedTok && (savedCfg?.apiKey || savedCfg?.authToken)
        && (err?.httpStatus === 401 || err?.httpStatus === 403)
        ? ' Stored credentials were withheld because Base URL or provider changed — save first or enter the key above.'
        : '';
      return {
        ok: false,
        slot: slotId,
        entryId: savedCfg?.entryId || entryId || null,
        provider,
        endpoint: err?.endpoint || null,
        models: [],
        warning: (err?.message || 'Could not fetch models from provider.') + keyMismatchHint
      };
    }
  }

  return {
    getConfiguredSlots,
    async handle(req, res, pathname, parsedUrl) {
      const runtimeBaseUrl = 'http://' + host + ':' + getActualPort();

      if (req.method === 'GET' && pathname === '/api/providers') {
        const summary = await getProviderSummary(providerOpts);
        cacheConfiguredSlots(summary);
        return send(res, 200, summary), true;
      }
      if (req.method === 'PUT' && pathname === '/api/providers') {
        const body = await readJson(req);
        const saved = await saveProviderSettings(body, providerOpts);
        invalidateConfiguredSlots();
        return send(res, 200, saved), true;
      }
      const testMatch = /^\/api\/providers\/([a-z0-9-]+)\/test$/.exec(pathname);
      if (req.method === 'POST' && testMatch) {
        const body = await readJson(req).catch(() => ({}));
        return send(res, 200, await runProviderSlotTest(testMatch[1], null, { ping: body?.ping === true })), true;
      }
      const deleteMatch = /^\/api\/providers\/([a-z0-9-]+)\/secret$/.exec(pathname);
      if (req.method === 'DELETE' && deleteMatch) {
        const kind = parsedUrl.searchParams.get('kind') || 'all';
        const deleted = await deleteProviderSecret(deleteMatch[1], kind, providerOpts);
        invalidateConfiguredSlots();
        return send(res, 200, deleted), true;
      }
      const slotModelsMatch = /^\/api\/providers\/([a-z0-9-]+)\/models$/.exec(pathname);
      if (slotModelsMatch && req.method === 'POST') {
        const body = await readJson(req).catch(() => ({}));
        return send(res, 200, await discoverModelsForSlot(slotModelsMatch[1], body)), true;
      }
      if (req.method === 'POST' && pathname === '/api/providers/audio/mcp-tools') {
        const body = await readJson(req).catch(() => ({}));
        const entryId = typeof body.entryId === 'string' && body.entryId.trim() ? body.entryId.trim().toLowerCase() : null;
        let savedCfg = null;
        try { savedCfg = await resolveProviderSlotRuntime('audio', entryId ? { ...providerOpts, entryId } : providerOpts); } catch {}
        const provider = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : (savedCfg?.provider || 'fish-audio');
        const requestedMcpUrl = typeof body.mcpUrl === 'string' && body.mcpUrl.trim()
          ? body.mcpUrl.trim()
          : (savedCfg?.mcpUrl || (provider === 'fish-audio' ? 'https://api.fish.audio/mcp' : ''));
        if (!requestedMcpUrl) {
          return send(res, 400, { error: 'Enter an MCP URL before fetching tools for a custom audio provider.' }), true;
        }
        const norm = u => String(u || '').replace(/\/+$/, '');
        const canReuseVault = Boolean(savedCfg) && norm(requestedMcpUrl) === norm(savedCfg.mcpUrl) && provider === savedCfg.provider;
        const typedKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : '';
        const typedTok = typeof body.authToken === 'string' && body.authToken.trim() ? body.authToken.trim() : '';
        const listed = await listFishAudioMcpTools({
          mcpUrl: requestedMcpUrl,
          baseUrl: body.baseUrl || (canReuseVault ? savedCfg?.baseUrl : undefined),
          model: body.model || (canReuseVault ? savedCfg?.model : undefined),
          authMode: body.authMode || (canReuseVault ? savedCfg?.authMode : 'auto'),
          apiKey: typedKey || (canReuseVault ? savedCfg?.apiKey : undefined),
          authToken: typedTok || (canReuseVault ? savedCfg?.authToken : undefined)
        });
        return send(res, 200, listed), true;
      }
      const entryModelsMatch = /^\/api\/providers\/([a-z0-9-]+)\/entries\/([a-z0-9][a-z0-9_-]{0,39})\/models$/.exec(pathname);
      if (entryModelsMatch && req.method === 'GET') {
        return send(res, 200, await discoverModelsForSlot(entryModelsMatch[1], { entryId: entryModelsMatch[2] })), true;
      }
      const entriesRootMatch = /^\/api\/providers\/([a-z0-9-]+)\/entries$/.exec(pathname);
      if (entriesRootMatch && req.method === 'POST') {
        const body = await readJson(req);
        const saved = await saveProviderEntry(entriesRootMatch[1], body, providerOpts);
        invalidateConfiguredSlots();
        return send(res, 201, saved), true;
      }
      const entryMatch = /^\/api\/providers\/([a-z0-9-]+)\/entries\/([a-z0-9][a-z0-9_-]{0,39})$/.exec(pathname);
      if (entryMatch && req.method === 'PUT') {
        const body = await readJson(req);
        const saved = await saveProviderEntry(entryMatch[1], { ...body, id: entryMatch[2] }, providerOpts);
        invalidateConfiguredSlots();
        return send(res, 200, saved), true;
      }
      if (entryMatch && req.method === 'DELETE') {
        const saved = await deleteProviderEntry(entryMatch[1], entryMatch[2], providerOpts);
        invalidateConfiguredSlots();
        return send(res, 200, saved), true;
      }
      const entryActionMatch = /^\/api\/providers\/([a-z0-9-]+)\/entries\/([a-z0-9][a-z0-9_-]{0,39})\/(activate|test|secret)$/.exec(pathname);
      if (entryActionMatch) {
        const [, slotId, entryId, action] = entryActionMatch;
        if (action === 'activate' && req.method === 'POST') {
          const saved = await activateProviderEntry(slotId, entryId, providerOpts);
          invalidateConfiguredSlots();
          return send(res, 200, saved), true;
        }
        if (action === 'test' && req.method === 'POST') {
          const body = await readJson(req).catch(() => ({}));
          return send(res, 200, await runProviderSlotTest(slotId, entryId, { ping: body?.ping === true })), true;
        }
        if (action === 'secret' && req.method === 'DELETE') {
          const kind = parsedUrl.searchParams.get('kind') || 'all';
          const saved = await deleteProviderSecret(slotId, kind, { ...providerOpts, entryId });
          invalidateConfiguredSlots();
          return send(res, 200, saved), true;
        }
      }

      if (req.method === 'GET' && pathname === '/api/models') {
        return send(res, 200, await listModelsWithStatus()), true;
      }
      if (req.method === 'POST' && pathname === '/api/models') {
        const body = await readJson(req);
        await addCustomModel(body, modelOpts);
        return send(res, 201, await listModelsWithStatus()), true;
      }
      if (req.method === 'POST' && pathname === '/api/models/import-file') {
        const body = await readJson(req);
        const imported = await importLocalModelFile(body, modelOpts);
        const listed = await listModelsWithStatus();
        return send(res, 201, { ...listed, imported }), true;
      }
      if (req.method === 'POST' && pathname === '/api/models/upload') {
        const uploaded = await saveUploadedModelStream({
          id: parsedUrl.searchParams.get('id') || '',
          name: parsedUrl.searchParams.get('name') || '',
          fileName: parsedUrl.searchParams.get('filename') || '',
          category: parsedUrl.searchParams.get('category') || 'voice',
          license: parsedUrl.searchParams.get('license') || '',
          usage: parsedUrl.searchParams.get('usage') || '',
          contentLength: req.headers['content-length']
        }, req, modelOpts);
        const listed = await listModelsWithStatus();
        return send(res, 201, { ...listed, uploaded }), true;
      }
      const progressMatch = /^\/api\/models\/([a-z0-9_-]+)\/progress$/.exec(pathname);
      if (req.method === 'GET' && progressMatch) {
        const id = progressMatch[1];
        const snap = modelInstallProgress.get(id) || { id, active: false, phase: 'idle', downloadedBytes: 0, totalBytes: null, percent: null, message: '', error: null };
        return send(res, 200, snap), true;
      }
      const dlMatch = /^\/api\/models\/([a-z0-9_-]+)\/(download|install)$/.exec(pathname);
      if (req.method === 'POST' && dlMatch) {
        const modelId = dlMatch[1];
        const body = await readJson(req).catch(() => ({}));
        setProgress(modelId, {
          active: true, phase: 'starting', downloadedBytes: 0, totalBytes: null, percent: null,
          message: 'Connecting to model server…', error: null
        });
        try {
          const isKokoroBundle = modelId === 'kokoro-82m-filmcraft';
          const result = await downloadModel(modelId, {
            ...modelOpts,
            downloadUrl: body.downloadUrl || null,
            timeoutMs: 1_200_000,
            onProgress: p => {
              const fileLabel = p.fileCount > 1 && p.fileName
                ? `${p.fileName} (${p.fileIndex}/${p.fileCount}) · `
                : (p.fileName ? `${p.fileName} · ` : '');
              const byteLabel = p.totalBytes
                ? `${formatBytesShort(p.downloadedBytes)} / ${formatBytesShort(p.totalBytes)}`
                : formatBytesShort(p.downloadedBytes);
              const rawPct = Number.isFinite(p.percent) ? p.percent : null;
              const scaledPct = isKokoroBundle && rawPct !== null
                ? Math.min(85, Math.round(rawPct * 0.85))
                : rawPct;
              setProgress(modelId, {
                active: isKokoroBundle ? true : p.phase !== 'installed',
                phase: p.phase === 'installed' && isKokoroBundle ? 'installing-runtime' : (p.phase || 'downloading'),
                downloadedBytes: p.downloadedBytes || 0,
                totalBytes: p.totalBytes ?? null,
                percent: scaledPct,
                message: p.phase === 'installed'
                  ? (isKokoroBundle ? 'Weights downloaded; setting up runtime…' : 'Installed')
                  : `${fileLabel}${byteLabel}`,
                error: null
              });
            },
            onFilmcraftTtsDownload: async () => {
              const fc = await resolveCraftCommand({ app: 'filmcraft', env: process.env });
              const stdout = await runFixedNodeOrBinary(fc, ['exec', 'tts.downloadVoices', 'wait=true'], 1_200_000);
              let parsed = null;
              try { parsed = JSON.parse(stdout); } catch { /* fall through */ }
              invalidateFilmcraftKokoro();
              const verified = await probeFilmcraftKokoroStatus({ force: true });
              const installed = verified.error ? parsed?.installed === true : Boolean(verified.installed);
              if (!installed) {
                return { installed: false, reason: verified.error || 'FilmCraft did not finish downloading Kokoro-82M.' };
              }
              return { installed: true, stdout: stdout.trim().slice(-400), status: verified };
            }
          });
          let runtimeSetup = null;
          if (isKokoroBundle && result?.modelDir && body.skipRuntimeSetup !== true) {
            runtimeSetup = await setupKokoroRuntime(result.modelDir, {
              onProgress: rp => setProgress(modelId, {
                active: true,
                phase: rp.phase || 'installing-runtime',
                downloadedBytes: result.byteSize || 0,
                totalBytes: result.byteSize || null,
                percent: Number.isFinite(rp.percent) ? rp.percent : null,
                message: rp.message || 'Installing runtime…',
                error: null
              })
            });
          }
          const doneMsg = runtimeSetup?.warnings?.length
            ? `Installed (note: ${runtimeSetup.warnings[0]})`
            : 'Installed & ready';
          setProgress(modelId, {
            active: false, phase: 'installed', downloadedBytes: result.byteSize || 0,
            totalBytes: result.byteSize || null, percent: 100, message: doneMsg, error: null
          });
          const listed = await listModelsWithStatus();
          return send(res, 200, { ...listed, ...result, ...(runtimeSetup ? { runtimeSetup } : {}) }), true;
        } catch (err) {
          setProgress(modelId, { active: false, phase: 'error', percent: null, message: String(err?.message || err), error: String(err?.message || err) });
          throw err;
        }
      }
      const rmModelMatch = /^\/api\/models\/([a-z0-9_-]+)$/.exec(pathname);
      if (req.method === 'DELETE' && rmModelMatch) {
        const removeCustomEntry = parsedUrl.searchParams.get('entry') === 'true';
        await removeModel(rmModelMatch[1], {
          ...modelOpts,
          removeCustomEntry,
          onFilmcraftTtsUninstall: async () => {
            for (const dir of resolveFilmcraftKokoroDirs()) {
              const info = await lstat(dir).catch(() => null);
              if (!info) continue;
              if (info.isSymbolicLink()) throw new Error(`Refusing to uninstall symlinked directory: ${dir}`);
              await rm(dir, { recursive: true, force: true });
            }
            invalidateFilmcraftKokoro();
          }
        });
        if (rmModelMatch[1] === 'kokoro-82m-filmcraft') {
          for (const dir of resolveFilmcraftKokoroDirs()) {
            const info = await lstat(dir).catch(() => null);
            if (!info || info.isSymbolicLink()) continue;
            await rm(dir, { recursive: true, force: true }).catch(() => {});
          }
          invalidateFilmcraftKokoro();
        }
        modelInstallProgress.delete(rmModelMatch[1]);
        return send(res, 200, await listModelsWithStatus()), true;
      }

      if (req.method === 'GET' && pathname === '/api/settings/info') {
        const version = (await readFile(path.join(repoRoot, 'VERSION'), 'utf8').catch(() => '1.0.0-alpha.1')).trim();
        const [skills, sessions, overviewProjects] = await Promise.all([
          listSkillNames().catch(() => []),
          listSessions(sessOpts).catch(() => []),
          listProjectsSummary().catch(() => [])
        ]);
        const resolvedConfigDir = path.resolve(configDir || path.join(os.homedir(), '.motion-studio-secrets'));
        const resolvedModelsDir = path.resolve(modelsDir || path.join(os.homedir(), '.motion-studio-models'));
        const resolvedSessionsDir = path.resolve(sessionsDir || path.join(os.homedir(), '.motion-studio-sessions'));
        const tokenState = getMcpTokenState();
        return send(res, 200, {
          version,
          nodeVersion: process.version,
          platform: process.platform,
          arch: process.arch,
          host,
          port: getActualPort(),
          secretBackend: secretStore.backend || 'file',
          paths: {
            projectsRoot,
            configDir: resolvedConfigDir,
            modelsDir: resolvedModelsDir,
            sessionsDir: resolvedSessionsDir
          },
          counts: {
            projects: overviewProjects.length,
            sessions: sessions.length,
            skills: skills.length,
            slashCommands: SLASH_COMMANDS.length
          },
          skills,
          slashCommands: SLASH_COMMANDS.map(({ name, description, kind }) => ({ name, description, kind })),
          policies: {
            craftOnlyStack: true,
            craftMutationsRequireApproval: true,
            maxRenderWorkersDefault: 1,
            blenderThreads: 2,
            fixedArgvZeroShell: true
          },
          mcpEndpoint: runtimeBaseUrl + '/mcp',
          mcpAuthEnvVar: 'MOTION_STUDIO_MCP_TOKEN',
          mcpTokenPersisted: tokenState.persisted,
          mcpServers: [{ id: 'motion-studio', transport: 'http', url: runtimeBaseUrl + '/mcp', authEnvVar: 'MOTION_STUDIO_MCP_TOKEN' }],
          mcpClients: buildClientMcpConfigs({ baseUrl: runtimeBaseUrl, authEnvVar: 'MOTION_STUDIO_MCP_TOKEN' }).clients
        }), true;
      }

      if (req.method === 'GET' && pathname === '/api/skills') {
        return send(res, 200, { skills: await listSkills({ skillsRoot }) }), true;
      }
      if (req.method === 'POST' && pathname === '/api/skills') {
        const body = await readJson(req);
        const created = await createSkill(body, { skillsRoot });
        return send(res, 201, { skill: created, skills: await listSkills({ skillsRoot }) }), true;
      }
      const skillMatch = /^\/api\/skills\/([a-z0-9][a-z0-9-]{1,63})$/.exec(pathname);
      if (skillMatch && req.method === 'GET') {
        return send(res, 200, { skill: await getSkill(skillMatch[1], { skillsRoot }) }), true;
      }
      if (skillMatch && req.method === 'PUT') {
        const body = await readJson(req);
        const updated = await updateSkill(skillMatch[1], body, { skillsRoot });
        return send(res, 200, { skill: updated, skills: await listSkills({ skillsRoot }) }), true;
      }
      if (skillMatch && req.method === 'DELETE') {
        await deleteSkill(skillMatch[1], { skillsRoot });
        return send(res, 200, { ok: true, id: skillMatch[1], skills: await listSkills({ skillsRoot }) }), true;
      }

      const mcpOpts = { ...(configDir ? { configDir } : {}), repoRoot, projectsRoot, env: process.env, secretStore };
      if (req.method === 'GET' && pathname === '/api/mcp/client-configs') {
        return send(res, 200, buildClientMcpConfigs({ baseUrl: runtimeBaseUrl, authEnvVar: 'MOTION_STUDIO_MCP_TOKEN' })), true;
      }
      if (req.method === 'POST' && pathname === '/api/mcp/token/reveal') {
        const allowLegacyReveal = process.env.MOTION_STUDIO_ALLOW_LEGACY_MCP_TOKEN_REVEAL === '1';
        if (!allowLegacyReveal) {
          await governance.recordAudit({
            clientName: 'local-admin',
            toolName: 'mcp.token.reveal',
            scope: 'admin',
            projectId: null,
            allowed: false,
            reason: 'legacy-reveal-disabled'
          });
          return send(res, 403, {
            error: 'Global MCP token reveal is disabled by default. Create a scoped mst_* token via MCP Access (POST /api/mcp/tokens) instead.',
            migration: {
              preferredEndpoint: 'POST /api/mcp/tokens',
              legacyOptInEnv: 'MOTION_STUDIO_ALLOW_LEGACY_MCP_TOKEN_REVEAL=1'
            }
          }), true;
        }
        await governance.recordAudit({
          clientName: 'local-admin',
          toolName: 'mcp.token.reveal',
          scope: 'admin',
          projectId: null,
          allowed: true,
          reason: 'legacy-opt-in'
        });
        const tokenState = getMcpTokenState();
        return send(res, 200, { token: tokenState.token, envVar: 'MOTION_STUDIO_MCP_TOKEN', persisted: tokenState.persisted, secretBackend: secretStore.backend || 'file' }), true;
      }
      if (req.method === 'POST' && pathname === '/api/mcp/token/rotate') {
        const next = randomBytes(32).toString('hex');
        const saved = await secretStore.setSecret(mcpTokenSecret, next).then(() => true, () => false);
        setMcpTokenState({ token: next, persisted: saved });
        await governance.recordAudit({
          clientName: 'local-admin',
          toolName: 'mcp.global_token.rotate',
          scope: 'admin',
          projectId: null,
          allowed: true,
          reason: saved ? 'rotated-persisted' : 'rotated-ephemeral'
        });
        return send(res, 200, {
          ok: true,
          hasToken: true,
          persisted: saved,
          envVar: 'MOTION_STUDIO_MCP_TOKEN',
          secretBackend: secretStore.backend || 'file'
        }), true;
      }
      if (req.method === 'GET' && pathname === '/api/mcp/servers') {
        return send(res, 200, await listMcpServers(mcpOpts)), true;
      }
      if (req.method === 'POST' && pathname === '/api/mcp/servers') {
        const body = await readJson(req);
        const saved = await saveMcpServer(body, mcpOpts);
        return send(res, 201, { server: saved, ...(await listMcpServers(mcpOpts)) }), true;
      }
      const mcpMatch = /^\/api\/mcp\/servers\/([a-z0-9][a-z0-9_-]{1,39})$/.exec(pathname);
      if (mcpMatch && req.method === 'PUT') {
        const body = await readJson(req);
        const saved = await saveMcpServer({ ...body, id: mcpMatch[1] }, mcpOpts);
        return send(res, 200, { server: saved, ...(await listMcpServers(mcpOpts)) }), true;
      }
      if (mcpMatch && req.method === 'DELETE') {
        await deleteMcpServer(mcpMatch[1], mcpOpts);
        return send(res, 200, { ok: true, id: mcpMatch[1], ...(await listMcpServers(mcpOpts)) }), true;
      }
      const mcpTestMatch = /^\/api\/mcp\/servers\/([a-z0-9][a-z0-9_-]{1,39})\/test$/.exec(pathname);
      if (mcpTestMatch && req.method === 'POST') {
        return send(res, 200, await probeMcpServer(mcpTestMatch[1], mcpOpts)), true;
      }

      // ---- Craft Software Configuration (EffectCraft, FilmCraft & Render Watchdog) ----
      const probeOneCraft = async (app, overridePath = '') => {
        const env = { ...process.env };
        if (overridePath && String(overridePath).trim()) {
          env[app === 'filmcraft' ? 'FILMCRAFT_CLI' : 'EFFECTCRAFT_CLI'] = String(overridePath).trim();
        }
        const executable = await resolveCraftCommand({ app, env });
        let version = null;
        let available = false;
        let error = null;
        try {
          const out = await runFixedNodeOrBinary(executable, ['--version'], 10_000);
          version = String(out || '').trim().split(/\r?\n/)[0] || null;
          available = true;
        } catch (err) {
          error = err?.message || String(err);
        }
        const capabilities = available ? detectCraftCliCapabilities(executable, { refresh: true }) : null;
        return { app, executable, available, version, capabilities, error };
      };
      const probeSculta = scultaSettings => {
        const res = resolveScultaCommand({ settings: { sculta: scultaSettings } });
        return {
          app: 'sculta',
          executable: res.command,
          available: res.available,
          version: res.mode === 'npx' && res.available ? res.npmPackage : (res.source || null),
          capabilities: null,
          error: !res.available && res.enabled ? `Sculta unavailable: ${res.source}` : null,
          enabled: res.enabled,
          mode: res.mode,
          source: res.source
        };
      };
      if (req.method === 'GET' && pathname === '/api/craft/settings') {
        const settings = await loadCraftSettings({ configDir });
        const [effectcraft, filmcraft] = await Promise.all([
          probeOneCraft('effectcraft', settings.effectcraft.binaryPath),
          probeOneCraft('filmcraft', settings.filmcraft.binaryPath)
        ]);
        const sculta = probeSculta(settings.sculta);
        return send(res, 200, {
          settings,
          settingsPath: craftSettingsPath(configDir),
          engines: { effectcraft, filmcraft, sculta },
          policies: { allowOfflineAllowed: false, renderTimeoutDefault: 'unlimited' }
        }), true;
      }
      if (req.method === 'PUT' && pathname === '/api/craft/settings') {
        const body = await readJson(req);
        const saved = await saveCraftSettings(body, { configDir });
        const [effectcraft, filmcraft] = await Promise.all([
          probeOneCraft('effectcraft', saved.effectcraft.binaryPath),
          probeOneCraft('filmcraft', saved.filmcraft.binaryPath)
        ]);
        const sculta = probeSculta(saved.sculta);
        return send(res, 200, {
          ok: true,
          settings: saved,
          settingsPath: craftSettingsPath(configDir),
          engines: { effectcraft, filmcraft, sculta }
        }), true;
      }
      if (req.method === 'POST' && pathname === '/api/craft/probe') {
        const body = await readJson(req).catch(() => ({}));
        const current = await loadCraftSettings({ configDir });
        const [effectcraft, filmcraft] = await Promise.all([
          probeOneCraft('effectcraft', body?.effectcraftPath || ''),
          probeOneCraft('filmcraft', body?.filmcraftPath || '')
        ]);
        const sculta = probeSculta(body?.sculta && typeof body.sculta === 'object' ? { ...current.sculta, ...body.sculta } : current.sculta);
        return send(res, 200, { ok: true, engines: { effectcraft, filmcraft, sculta } }), true;
      }

      return false;
    }
  };
}
