// Modular runtime routes for Motion Studio Agent Harness sessions and NDJSON
// turn streaming (extracted from server.mjs in Phase 3 Task 3.4).

import { loadProviderConfig, resolveProviderSlotRuntime } from '../../../packages/orchestrator/src/provider-config.mjs';
import { listAgentRuns, loadAgentRun } from '../../../packages/orchestrator/src/agent-supervisor.mjs';
import path from 'node:path';
import {
  SLASH_COMMANDS,
  compactSessionWithMeta,
  createMotionStudioTools,
  createRunEventBuffer,
  createSession,
  deleteSession,
  enqueueInbox,
  fetchModelContextWindow,
  forkSession,
  listProviderModels,
  listSessions,
  loadSession,
  runAgentTurn,
  saveSession,
  settleStaleToolCalls
} from '../../../packages/agent-harness/src/index.mjs';
import { createSignedToolApproval } from '../../../packages/craft-mcp-client/src/index.mjs';

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function createChatRoutes({
  repoRoot,
  projectsRoot,
  skillsRoot,
  configDir,
  modelsDir,
  secretStore,
  providerOpts,
  sessOpts,
  activeTurnControllers,
  approvalKeys,
  consumedApprovals,
  externalTools,
  profileStore = null,
  skillsRegistry = null,
  adapterRegistry = null,
  validateProjectRef,
  listSkillNames,
  runDoctorCheck,
  getConfiguredSlots,
  send,
  readJson,
  HttpError
}) {
  const sessionEventBuffers = new Map();
  const getEventBuffer = sid => {
    let buf = sessionEventBuffers.get(sid);
    if (!buf) {
      buf = createRunEventBuffer({ maxEvents: 500 });
      sessionEventBuffers.set(sid, buf);
    }
    return buf;
  };
  return {
    async handle(req, res, pathname) {
      if (req.method === 'GET' && pathname === '/api/chat/commands') {
        return send(res, 200, { commands: SLASH_COMMANDS }), true;
      }
      if (req.method === 'GET' && pathname === '/api/chat/skills') {
        return send(res, 200, { skills: await listSkillNames() }), true;
      }
      if (req.method === 'GET' && pathname === '/api/chat/models') {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const reqEntryId = reqUrl.searchParams.get('entryId')?.trim().toLowerCase() || null;
        const llmSlot = await resolveProviderSlotRuntime('llm', reqEntryId ? { ...providerOpts, entryId: reqEntryId } : providerOpts).catch(() => resolveProviderSlotRuntime('llm', providerOpts));
        const fallback = llmSlot.model ? [{ id: llmSlot.model, label: llmSlot.model }] : [];
        try {
          const discovered = await listProviderModels({
            provider: llmSlot.provider,
            baseUrl: llmSlot.baseUrl,
            authMode: llmSlot.authMode,
            apiKey: llmSlot.apiKey,
            authToken: llmSlot.authToken,
            customHeaders: llmSlot.customHeaders,
            timeoutMs: 6000
          });
          const merged = discovered.models.length ? discovered.models : fallback;
          return send(res, 200, { provider: llmSlot.provider, entryId: llmSlot.entryId, activeModel: llmSlot.model, models: merged }), true;
        } catch (err) {
          return send(res, 200, { provider: llmSlot.provider, entryId: llmSlot.entryId, activeModel: llmSlot.model, models: fallback, warning: err.message }), true;
        }
      }
      if (req.method === 'GET' && pathname === '/api/chat/models/context') {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const reqEntryId = reqUrl.searchParams.get('entryId')?.trim().toLowerCase() || null;
        const llmSlot = await resolveProviderSlotRuntime('llm', reqEntryId ? { ...providerOpts, entryId: reqEntryId } : providerOpts).catch(() => resolveProviderSlotRuntime('llm', providerOpts));
        const modelId = reqUrl.searchParams.get('model')?.trim() || llmSlot.model || '';
        const info = await fetchModelContextWindow({
          provider: llmSlot.provider,
          baseUrl: llmSlot.baseUrl,
          model: modelId,
          authMode: llmSlot.authMode,
          apiKey: llmSlot.apiKey,
          authToken: llmSlot.authToken,
          customHeaders: llmSlot.customHeaders,
          timeoutMs: 6000
        });
        return send(res, 200, { ...info, entryId: llmSlot.entryId }), true;
      }
      if (req.method === 'GET' && pathname === '/api/chat/sessions') {
        return send(res, 200, { sessions: await listSessions(sessOpts) }), true;
      }
      if (req.method === 'POST' && pathname === '/api/chat/sessions') {
        const body = await readJson(req);
        const projectId = await validateProjectRef(body.projectId ?? null);
        const llmSlot = await resolveProviderSlotRuntime('llm', providerOpts);
        const provider = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : llmSlot.provider;
        if (provider && !PROVIDER_ID_PATTERN.test(provider)) throw new HttpError(400, 'Invalid provider id.');
        let model = llmSlot.model;
        if (body.model !== undefined && body.model !== null) {
          if (typeof body.model !== 'string' || body.model.length > 200) throw new HttpError(400, 'Invalid model id.');
          model = body.model.trim() || llmSlot.model;
        }
        const session = await createSession({
          title: body.title,
          mode: body.mode,
          permissionMode: body.permissionMode,
          ...(body.enabledEngines && typeof body.enabledEngines === 'object' ? { enabledEngines: body.enabledEngines } : {}),
          projectId,
          provider,
          ...(typeof body.providerEntryId === 'string' && body.providerEntryId.trim() ? { providerEntryId: body.providerEntryId.trim().toLowerCase().slice(0, 40) } : {}),
          model,
          ...sessOpts
        });
        return send(res, 201, { session }), true;
      }
      const sessMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})$/.exec(pathname);
      if (sessMatch && req.method === 'GET') {
        return send(res, 200, { session: await loadSession(sessMatch[1], sessOpts) }), true;
      }
      if (sessMatch && req.method === 'PATCH') {
        const body = await readJson(req);
        if (activeTurnControllers.has(sessMatch[1])) {
          return send(res, 409, { error: 'Cannot modify session while a turn is running for this session.' }), true;
        }
        const session = await loadSession(sessMatch[1], sessOpts);
        if (typeof body.title === 'string' && body.title.trim()) session.title = body.title.trim().slice(0, 120);
        if (body.mode === 'plan' || body.mode === 'build') session.mode = body.mode;
        if (body.permissionMode === 'ask' || body.permissionMode === 'allow-workspace') session.permissionMode = body.permissionMode;
        if (body.enabledEngines && typeof body.enabledEngines === 'object') {
          session.enabledEngines = {
            motionStudio: body.enabledEngines.motionStudio !== undefined ? Boolean(body.enabledEngines.motionStudio) : (session.enabledEngines?.motionStudio !== false),
            effectcraft: body.enabledEngines.effectcraft !== undefined ? Boolean(body.enabledEngines.effectcraft) : (session.enabledEngines?.effectcraft !== false),
            filmcraft: body.enabledEngines.filmcraft !== undefined ? Boolean(body.enabledEngines.filmcraft) : (session.enabledEngines?.filmcraft !== false),
            blender: body.enabledEngines.blender !== undefined ? Boolean(body.enabledEngines.blender) : (session.enabledEngines?.blender !== false),
            sculta: body.enabledEngines.sculta !== undefined ? Boolean(body.enabledEngines.sculta) : (session.enabledEngines?.sculta === true)
          };
        }
        if (body.projectId !== undefined) session.projectId = await validateProjectRef(body.projectId);
        if (body.provider !== undefined) {
          if (body.provider === null || body.provider === '') session.provider = null;
          else if (typeof body.provider !== 'string' || !PROVIDER_ID_PATTERN.test(body.provider.trim())) throw new HttpError(400, 'Invalid provider id.');
          else session.provider = body.provider.trim();
        }
        if (body.providerEntryId !== undefined) {
          if (body.providerEntryId === null || body.providerEntryId === '') session.providerEntryId = null;
          else if (typeof body.providerEntryId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(body.providerEntryId.trim().toLowerCase())) throw new HttpError(400, 'Invalid providerEntryId.');
          else session.providerEntryId = body.providerEntryId.trim().toLowerCase();
        }
        if (body.model !== undefined) {
          if (body.model === null || body.model === '') session.model = null;
          else if (typeof body.model !== 'string' || body.model.length > 200) throw new HttpError(400, 'Invalid model id.');
          else session.model = body.model.trim() || null;
        }
        return send(res, 200, { session: await saveSession(session, sessOpts) }), true;
      }
      if (sessMatch && req.method === 'DELETE') {
        if (activeTurnControllers.has(sessMatch[1])) {
          return send(res, 409, { error: 'Cannot delete session while a turn is running for this session.' }), true;
        }
        return send(res, 200, await deleteSession(sessMatch[1], sessOpts)), true;
      }
      const forkMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/fork$/.exec(pathname);
      if (forkMatch && req.method === 'POST') {
        const body = await readJson(req).catch(() => ({}));
        return send(res, 201, { session: await forkSession(forkMatch[1], { title: body.title || null, ...sessOpts }) }), true;
      }
      const compactMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/compact$/.exec(pathname);
      if (compactMatch && req.method === 'POST') {
        const session = await loadSession(compactMatch[1], sessOpts);
        const result = compactSessionWithMeta(session.messages, 16, { maxChars: 32_000, includeSummary: true });
        session.messages = result.messages;
        await saveSession(session, sessOpts);
        return send(res, 200, {
          session,
          before: result.beforeCount,
          after: result.afterCount,
          droppedCount: result.droppedCount,
          clippedToolCount: result.clippedToolCount,
          summary: result.summary
        }), true;
      }
      const steerMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/steer$/.exec(pathname);
      if (steerMatch && req.method === 'POST') {
        const body = await readJson(req);
        return send(res, 200, await enqueueInbox(steerMatch[1], { text: body.text, delivery: body.delivery || 'steer', ...sessOpts })), true;
      }
      const cancelMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/cancel$/.exec(pathname);
      if (cancelMatch && req.method === 'POST') {
        const ctrl = activeTurnControllers.get(cancelMatch[1]);
        if (ctrl) ctrl.abort();
        return send(res, 200, { ok: true, cancelled: Boolean(ctrl) }), true;
      }
      const agentRunsRoot = configDir ? path.join(configDir, 'agent-runs') : null;
      if (req.method === 'GET' && pathname === '/api/agent-runs') {
        return send(res, 200, { runs: await listAgentRuns(agentRunsRoot) }), true;
      }
      const agentRunMatch = /^\/api\/agent-runs\/([a-zA-Z0-9_-]{1,80})$/.exec(pathname);
      if (req.method === 'GET' && agentRunMatch) {
        const run = await loadAgentRun(agentRunsRoot, agentRunMatch[1]);
        if (!run) return send(res, 404, { error: 'Agent run not found.' }), true;
        return send(res, 200, { run }), true;
      }
      const eventsMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/events$/.exec(pathname);
      if (eventsMatch && req.method === 'GET') {
        const sid = eventsMatch[1];
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const cursor = req.headers['last-event-id'] || reqUrl.searchParams.get('since') || null;
        const buf = getEventBuffer(sid);
        const replayed = buf.replaySince(cursor);
        return send(res, 200, { sessionId: sid, ...replayed }), true;
      }
      const turnMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/(message|approve)$/.exec(pathname);
      if (turnMatch && req.method === 'POST') {
        const sessionId = turnMatch[1];
        const action = turnMatch[2];
        const body = await readJson(req);
        if (activeTurnControllers.has(sessionId)) {
          return send(res, 409, { error: 'A turn is already running for this session.' }), true;
        }
        const ctrl = new AbortController();
        activeTurnControllers.set(sessionId, ctrl);
        const eventBuffer = getEventBuffer(sessionId);
        const runId = `turn-${Date.now()}`;
        const detachOnDisconnect = body.detachOnDisconnect === true;
        const wantsStream = String(req.headers.accept || '').includes('application/x-ndjson');
        const writeEvent = evt => {
          const envelope = evt?.schemaVersion && evt?.seq ? evt : eventBuffer.append(evt, { runId, sessionId });
          if (res.writableEnded || res.destroyed) return;
          res.write(JSON.stringify(envelope) + '\n');
        };
        const onClientClose = () => {
          if (!res.writableEnded && !detachOnDisconnect) ctrl.abort();
        };
        res.once('close', onClientClose);
        let session = null;
        try {
          session = await loadSession(sessionId, sessOpts);
          if (body.mode === 'plan' || body.mode === 'build') session.mode = body.mode;
          if (body.permissionMode === 'ask' || body.permissionMode === 'allow-workspace') session.permissionMode = body.permissionMode;
          const overrideProvider = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : null;
          const overrideBaseUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : null;
          if (overrideProvider && !PROVIDER_ID_PATTERN.test(overrideProvider)) throw new HttpError(400, 'Invalid provider id.');
          await saveSession(session, sessOpts);

          if (wantsStream) {
            res.writeHead(200, {
              'content-type': 'application/x-ndjson; charset=utf-8',
              'cache-control': 'no-store',
              'x-content-type-options': 'nosniff',
              'x-accel-buffering': 'no',
              'connection': 'keep-alive'
            });
            res.flushHeaders?.();
            writeEvent({ type: 'turn_ack', sessionId, startedAt: Date.now() });
          }

          const llmSlot = await resolveProviderSlotRuntime('llm', providerOpts);
          const requestedEntryId = (typeof body.providerEntryId === 'string' && body.providerEntryId.trim() ? body.providerEntryId.trim().toLowerCase() : null)
            || session.providerEntryId
            || null;
          let effectiveSlot = llmSlot;
          if (requestedEntryId) {
            effectiveSlot = await resolveProviderSlotRuntime('llm', { ...providerOpts, entryId: requestedEntryId }).catch(() => llmSlot);
          }
          const targetProvider = overrideProvider || (requestedEntryId ? effectiveSlot.provider : (session.provider || llmSlot.provider));
          if (!requestedEntryId && targetProvider && targetProvider !== llmSlot.provider) {
            const cfg = await loadProviderConfig(providerOpts).catch(() => null);
            const llmEntries = Array.isArray(cfg?.slots?.llm?.entries) ? cfg.slots.llm.entries : [];
            const matching = llmEntries.find(e => e?.provider === targetProvider);
            if (matching?.id) {
              effectiveSlot = await resolveProviderSlotRuntime('llm', { ...providerOpts, entryId: matching.id }).catch(() => llmSlot);
            }
          }
          const configuredSlots = await getConfiguredSlots();
          const toolsRaw = createMotionStudioTools({
            projectsRoot,
            skillsRoot,
            repoRoot,
            configDir,
            modelsDir,
            env: process.env,
            secretStore,
            approvalPublicKey: approvalKeys.publicKeyPem,
            consumedApprovals,
            doctorRunner: runDoctorCheck,
            externalTools
          });
          // Apply per-chat user engine toggles (Blender, EffectCraft, FilmCraft, Motion Studio).
          const engPrefs = {
            motionStudio: session.enabledEngines?.motionStudio !== false,
            effectcraft: session.enabledEngines?.effectcraft !== false,
            filmcraft: session.enabledEngines?.filmcraft !== false,
            blender: session.enabledEngines?.blender !== false,
            sculta: session.enabledEngines?.sculta === true
          };
          const tools = toolsRaw.filter(t => {
            const n = String(t?.name || '');
            if (!engPrefs.effectcraft && (n === 'render_effectcraft_scene' || n === 'list_effectcraft_effects')) return false;
            if (!engPrefs.blender && n === 'render_blender_scene') return false;
            if (!engPrefs.motionStudio && (n === 'render_hyperframes' || n === 'render_mixed' || n === 'produce_project')) return false;
            return true;
          }).map(t => {
            if (t?.name !== 'call_mcp_tool' && t?.name !== 'list_mcp_tools') return t;
            const origExec = t.execute;
            return {
              ...t,
              execute: async (args, ctx) => {
                const sid = String(args?.serverId || '').toLowerCase();
                if (!engPrefs.effectcraft && sid.includes('effectcraft')) {
                  return { isError: true, code: 'ENGINE_DISABLED_IN_CHAT', error: 'EffectCraft is turned OFF in this chat. Toggle EffectCraft ON in the chat bar to use it.' };
                }
                if (!engPrefs.filmcraft && sid.includes('filmcraft')) {
                  return { isError: true, code: 'ENGINE_DISABLED_IN_CHAT', error: 'FilmCraft is turned OFF in this chat. Toggle FilmCraft ON in the chat bar to use it.' };
                }
                if (!engPrefs.sculta && sid.includes('sculta')) {
                  return { isError: true, code: 'ENGINE_DISABLED_IN_CHAT', error: 'Sculta is turned OFF in this chat. Toggle Sculta ON in the chat bar (and enable it in Settings → Craft Software) to use it.' };
                }
                if (!engPrefs.blender && sid.includes('blender')) {
                  return { isError: true, code: 'ENGINE_DISABLED_IN_CHAT', error: 'Blender is turned OFF in this chat. Toggle Blender ON in the chat bar to use it.' };
                }
                return origExec(args, ctx);
              }
            };
          });
          const enginePolicyNote = [
            'User engine toggles for this chat:',
            `Motion Studio=${engPrefs.motionStudio ? 'ON' : 'OFF'}`,
            `EffectCraft=${engPrefs.effectcraft ? 'ON' : 'OFF'}`,
            `FilmCraft=${engPrefs.filmcraft ? 'ON' : 'OFF'}`,
            `Blender=${engPrefs.blender ? 'ON' : 'OFF'}`,
            'Strictly do NOT use or route to any engine marked OFF.'
          ].join(' ');
          const combinedInstructions = [session.customInstructions || '', enginePolicyNote].filter(Boolean).join('\n\n');
          const skillNames = await listSkillNames();

          let agentProfile = null;
          if (profileStore && session.agentProfileId) {
            agentProfile = await profileStore.get(session.agentProfileId).catch(() => null);
          }

          let activeSkills = [];
          if (skillsRegistry) {
            const lastUserText = action === 'message' && typeof body.message === 'string'
              ? body.message
              : String([...(session.messages || [])].reverse().find(m => m?.role === 'user' && !m?.meta?.compacted)?.content || '');
            const enabledAdapters = adapterRegistry
              ? adapterRegistry.list({ projectId: session.projectId, threadId: session.id, onlyEnabled: true }).map(a => a.id)
              : undefined;
            const picked = await skillsRegistry.selectSkillsForTask({
              task: lastUserText,
              projectId: session.projectId,
              threadId: session.id,
              ...(Array.isArray(agentProfile?.preferredSkills) && agentProfile.preferredSkills.length ? { explicitSkills: agentProfile.preferredSkills } : {}),
              ...(Array.isArray(agentProfile?.capabilities) && agentProfile.capabilities.length ? { requiredCapabilities: agentProfile.capabilities } : {}),
              ...(enabledAdapters ? { enabledAdapters } : {})
            }).catch(() => ({ selected: [] }));
            activeSkills = Array.isArray(picked?.selected) ? picked.selected : [];
          }

          const matchesSavedEndpoint = (!overrideProvider || overrideProvider === effectiveSlot.provider)
            && targetProvider === effectiveSlot.provider
            && (!overrideBaseUrl || overrideBaseUrl === (effectiveSlot.baseUrl || ''));
          const requestedModel = typeof body.model === 'string' && body.model.trim()
            ? body.model.trim().slice(0, 200)
            : (session.model || effectiveSlot.model || undefined);
          const llmConfig = {
            provider: targetProvider,
            baseUrl: overrideBaseUrl || (matchesSavedEndpoint ? effectiveSlot.baseUrl || undefined : undefined),
            model: requestedModel,
            authMode: matchesSavedEndpoint ? effectiveSlot.authMode : 'auto',
            apiKey: matchesSavedEndpoint ? effectiveSlot.apiKey : '',
            authToken: matchesSavedEndpoint ? effectiveSlot.authToken : '',
            customHeaders: matchesSavedEndpoint ? effectiveSlot.customHeaders : null,
            temperature: effectiveSlot.temperature ?? 0.2,
            maxTokens: effectiveSlot.maxTokens ?? 4096,
            stream: wantsStream
          };

          const approvalSigner = action === 'approve' && body.decision === 'allow'
            ? ({ projectId: apProjectId, runId: apRunId, app: apApp, toolName: apToolName, args: apArgs }) => createSignedToolApproval({
              projectId: apProjectId || session.projectId || session.id,
              runId: apRunId || session.id,
              app: apApp,
              toolName: apToolName,
              args: apArgs,
              approvedBy: 'producer',
              issuedBy: 'human-ui',
              privateKey: approvalKeys.privateKeyPem,
              singleUse: true
            })
            : null;
          const turnArgs = {
            session,
            ...(action === 'approve' ? { approvalDecision: body, approvalSigner } : { userMessage: body.message }),
            llmConfig,
            tools,
            configuredSlots,
            skillNames,
            activeSkills,
            agentProfile,
            customInstructions: combinedInstructions,
            attachments: session.attachments,
            runId,
            eventBuffer,
            exposeRawReasoning: false,
            ...sessOpts,
            signal: ctrl.signal
          };
          if (wantsStream) {
            const result = await runAgentTurn({ ...turnArgs, onEvent: writeEvent });
            writeEvent({ type: 'snapshot', status: result.status, pendingApproval: result.pendingApproval, session: result.session });
            if (!res.writableEnded) res.end();
            return true;
          }
          const result = await runAgentTurn(turnArgs);
          return send(res, 200, result), true;
        } catch (err) {
          if (!wantsStream) throw err;
          const cancelled = ctrl.signal.aborted;
          if (!res.headersSent && !cancelled) throw err;
          let latestSession = session;
          if (!latestSession) {
            latestSession = await loadSession(sessionId, sessOpts).catch(() => null);
          } else {
            if (cancelled) {
              latestSession.pendingApproval = null;
              latestSession.pendingToolQueue = [];
              settleStaleToolCalls(latestSession);
            }
            await saveSession(latestSession, sessOpts).catch(() => {});
          }
          if (!res.headersSent) {
            res.writeHead(200, {
              'content-type': 'application/x-ndjson; charset=utf-8',
              'cache-control': 'no-store',
              'x-content-type-options': 'nosniff',
              'x-accel-buffering': 'no'
            });
          }
          const message = cancelled ? 'Turn cancelled.' : (err?.message || String(err));
          if (!cancelled) writeEvent({ type: 'error', error: message });
          writeEvent({
            type: 'snapshot',
            status: cancelled ? 'cancelled' : 'failed',
            ...(cancelled ? {} : { error: message }),
            pendingApproval: latestSession?.pendingApproval || null,
            session: latestSession
          });
          if (!res.writableEnded) res.end();
          return true;
        } finally {
          res.removeListener('close', onClientClose);
          if (activeTurnControllers.get(sessionId) === ctrl) activeTurnControllers.delete(sessionId);
        }
      }

      return false;
    }
  };
}
