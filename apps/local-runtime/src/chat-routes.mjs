// Modular runtime routes for Motion Studio Agent Harness sessions and NDJSON
// turn streaming (extracted from server.mjs in Phase 3 Task 3.4).

import { resolveProviderSlotRuntime } from '../../../packages/orchestrator/src/provider-config.mjs';
import {
  SLASH_COMMANDS,
  compactSessionMessages,
  createMotionStudioTools,
  createSession,
  deleteSession,
  enqueueInbox,
  forkSession,
  listProviderModels,
  listSessions,
  loadSession,
  runAgentTurn,
  saveSession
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
  validateProjectRef,
  listSkillNames,
  runDoctorCheck,
  getConfiguredSlots,
  send,
  readJson,
  HttpError
}) {
  return {
    async handle(req, res, pathname) {
      if (req.method === 'GET' && pathname === '/api/chat/commands') {
        return send(res, 200, { commands: SLASH_COMMANDS }), true;
      }
      if (req.method === 'GET' && pathname === '/api/chat/skills') {
        return send(res, 200, { skills: await listSkillNames() }), true;
      }
      if (req.method === 'GET' && pathname === '/api/chat/models') {
        const llmSlot = await resolveProviderSlotRuntime('llm', providerOpts);
        const fallback = llmSlot.model ? [{ id: llmSlot.model, label: llmSlot.model }] : [];
        try {
          const discovered = await listProviderModels({
            provider: llmSlot.provider,
            baseUrl: llmSlot.baseUrl,
            authMode: llmSlot.authMode,
            apiKey: llmSlot.apiKey,
            authToken: llmSlot.authToken,
            timeoutMs: 6000
          });
          const merged = discovered.models.length ? discovered.models : fallback;
          return send(res, 200, { provider: llmSlot.provider, activeModel: llmSlot.model, models: merged }), true;
        } catch (err) {
          return send(res, 200, { provider: llmSlot.provider, activeModel: llmSlot.model, models: fallback, warning: err.message }), true;
        }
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
          projectId,
          provider,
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
        if (body.projectId !== undefined) session.projectId = await validateProjectRef(body.projectId);
        if (body.provider !== undefined) {
          if (body.provider === null || body.provider === '') session.provider = null;
          else if (typeof body.provider !== 'string' || !PROVIDER_ID_PATTERN.test(body.provider.trim())) throw new HttpError(400, 'Invalid provider id.');
          else session.provider = body.provider.trim();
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
        const before = session.messages.length;
        session.messages = compactSessionMessages(session.messages, 16);
        await saveSession(session, sessOpts);
        return send(res, 200, { session, before, after: session.messages.length }), true;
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
        const wantsStream = String(req.headers.accept || '').includes('application/x-ndjson');
        const writeEvent = evt => {
          if (res.writableEnded || res.destroyed) return;
          res.write(JSON.stringify(evt) + '\n');
        };
        const onClientClose = () => {
          if (!res.writableEnded) ctrl.abort();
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
          const configuredSlots = await getConfiguredSlots();
          const tools = createMotionStudioTools({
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
          const skillNames = await listSkillNames();

          const matchesSavedEndpoint = (!overrideProvider || overrideProvider === llmSlot.provider) && (!overrideBaseUrl || overrideBaseUrl === (llmSlot.baseUrl || ''));
          const requestedModel = typeof body.model === 'string' && body.model.trim()
            ? body.model.trim().slice(0, 200)
            : (session.model || llmSlot.model || undefined);
          const llmConfig = {
            provider: overrideProvider || llmSlot.provider,
            baseUrl: overrideBaseUrl || llmSlot.baseUrl || undefined,
            model: requestedModel,
            authMode: matchesSavedEndpoint ? llmSlot.authMode : 'auto',
            apiKey: matchesSavedEndpoint ? llmSlot.apiKey : '',
            authToken: matchesSavedEndpoint ? llmSlot.authToken : '',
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
            if (cancelled) latestSession.pendingApproval = null;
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
