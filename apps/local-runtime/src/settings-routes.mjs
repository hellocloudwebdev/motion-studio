// Modular runtime routes for providers, audio models, settings info, skills
// CRUD, and MCP Hub management (extracted from server.mjs in Phase 3 Task 3.4).

import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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
import { addCustomModel, downloadModel, listModels, removeModel } from '../../../packages/orchestrator/src/model-catalog.mjs';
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
import { resolveCraftCommand } from '../../../packages/craft-mcp-client/src/index.mjs';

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
  const getConfiguredSlots = async () => {
    if (!cachedConfiguredSlots || Date.now() - cachedConfiguredSlots.at > 60_000) {
      cacheConfiguredSlots(await getProviderSummary(providerOpts));
    }
    return cachedConfiguredSlots.slots;
  };

  async function runProviderSlotTest(slotId, entryId = null) {
    const cfg = await resolveProviderSlotRuntime(slotId, entryId ? { ...providerOpts, entryId } : providerOpts);
    if (slotId === 'llm') {
      const resModels = await listProviderModels({
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        authMode: cfg.authMode,
        apiKey: cfg.apiKey,
        authToken: cfg.authToken
      });
      return { ok: true, slot: slotId, entryId: cfg.entryId, label: cfg.label, provider: cfg.provider, modelCount: resModels.models.length, endpoint: resModels.endpoint };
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
    const normalizedReqBase = requestedBase.replace(/\/+$/, '');
    const normalizedSavedBase = String(savedCfg?.baseUrl || '').replace(/\/+$/, '');
    const canReuseVault = Boolean(savedCfg) && normalizedReqBase === normalizedSavedBase && provider === savedCfg.provider;
    const typedKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : '';
    const typedTok = typeof input.authToken === 'string' && input.authToken.trim() ? input.authToken.trim() : '';
    const apiKey = typedKey || (canReuseVault ? savedCfg.apiKey : '');
    const authToken = typedTok || (canReuseVault ? savedCfg.authToken : '');
    const authMode = typeof input.authMode === 'string' && input.authMode.trim()
      ? input.authMode.trim().toLowerCase()
      : (savedCfg?.authMode || 'auto');
    const modality = slotId === 'image-gen' ? 'image' : (slotId === 'video-gen' ? 'video' : null);

    try {
      const resModels = await listProviderModels({
        provider, baseUrl: requestedBase, authMode, apiKey, authToken, modality, timeoutMs: 10_000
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
          warning: `Provider "${provider}" does not expose a standard /models endpoint. Enter a model ID manually.`
        };
      }
      return {
        ok: false,
        slot: slotId,
        entryId: savedCfg?.entryId || entryId || null,
        provider,
        endpoint: err?.endpoint || null,
        models: [],
        warning: err?.message || 'Could not fetch models from provider.'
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
        return send(res, 200, await runProviderSlotTest(testMatch[1])), true;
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
          return send(res, 200, await runProviderSlotTest(slotId, entryId)), true;
        }
        if (action === 'secret' && req.method === 'DELETE') {
          const kind = parsedUrl.searchParams.get('kind') || 'all';
          const saved = await deleteProviderSecret(slotId, kind, { ...providerOpts, entryId });
          invalidateConfiguredSlots();
          return send(res, 200, saved), true;
        }
      }

      if (req.method === 'GET' && pathname === '/api/models') {
        return send(res, 200, await listModels(modelOpts)), true;
      }
      if (req.method === 'POST' && pathname === '/api/models') {
        const body = await readJson(req);
        await addCustomModel(body, modelOpts);
        return send(res, 201, await listModels(modelOpts)), true;
      }
      const dlMatch = /^\/api\/models\/([a-z0-9_-]+)\/download$/.exec(pathname);
      if (req.method === 'POST' && dlMatch) {
        const body = await readJson(req);
        const result = await downloadModel(dlMatch[1], {
          ...modelOpts,
          downloadUrl: body.downloadUrl || null,
          onFilmcraftTtsDownload: async () => {
            const fc = await resolveCraftCommand({ app: 'filmcraft', env: process.env });
            return { stdout: await runFixedNodeOrBinary(fc, ['exec', 'tts.downloadVoices'], 600_000) };
          }
        });
        return send(res, 200, result), true;
      }
      const rmModelMatch = /^\/api\/models\/([a-z0-9_-]+)$/.exec(pathname);
      if (req.method === 'DELETE' && rmModelMatch) {
        const removeCustomEntry = parsedUrl.searchParams.get('entry') === 'true';
        await removeModel(rmModelMatch[1], { ...modelOpts, removeCustomEntry });
        return send(res, 200, await listModels(modelOpts)), true;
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
        return send(res, 200, { ok: true, hasToken: true, persisted: saved, envVar: 'MOTION_STUDIO_MCP_TOKEN', secretBackend: secretStore.backend || 'file' }), true;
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

      return false;
    }
  };
}
