// Modular runtime routes for Ed25519 approvals, SQLite op-log/SSE, and live
// Craft sessions (extracted from server.mjs in Phase 3 Task 3.4).

import { randomBytes } from 'node:crypto';
import { createSignedToolApproval } from '../../../packages/craft-mcp-client/src/index.mjs';

export function createCraftRoutes({ approvalKeys, opLog, craftBroker, send, readJson }) {
  return {
    async handle(req, res, pathname, parsedUrl) {
      if (req.method === 'GET' && pathname === '/api/approvals/public-key') {
        return send(res, 200, { algorithm: 'ed25519', publicKeyPem: approvalKeys.publicKeyPem }), true;
      }
      if (req.method === 'POST' && pathname === '/api/approvals/issue') {
        const body = await readJson(req);
        const approval = createSignedToolApproval({
          projectId: String(body.projectId || '').trim(),
          runId: String(body.runId || '').trim(),
          app: String(body.app || body.serverId || '').trim().toLowerCase(),
          toolName: String(body.toolName || '').trim(),
          args: body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {},
          approvedBy: String(body.approvedBy || 'producer').trim(),
          issuedBy: 'human-ui',
          privateKey: approvalKeys.privateKeyPem,
          singleUse: body.singleUse !== false,
          expiresInMs: body.expiresInMs !== undefined ? Number(body.expiresInMs) : 600000
        });
        return send(res, 201, { approval }), true;
      }

      if (req.method === 'GET' && pathname === '/api/op-log') {
        const projectId = parsedUrl.searchParams.get('projectId') || null;
        const app = parsedUrl.searchParams.get('app') || null;
        const status = parsedUrl.searchParams.get('status') || null;
        const afterSeq = Number(parsedUrl.searchParams.get('afterSeq') || 0);
        const limit = Number(parsedUrl.searchParams.get('limit') || 200);
        return send(res, 200, {
          ops: opLog.listOps({ projectId, app, status, afterSeq, limit }),
          sessions: craftBroker.listSessions()
        }), true;
      }
      if (req.method === 'GET' && pathname === '/api/op-log/stream') {
        const filterProjectId = parsedUrl.searchParams.get('projectId') || null;
        const filterApp = parsedUrl.searchParams.get('app') || null;
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-accel-buffering': 'no',
          'connection': 'keep-alive'
        });
        res.flushHeaders?.();
        const sendSse = (event, data) => {
          if (res.writableEnded || res.destroyed) return;
          res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
        };
        sendSse('snapshot', {
          ops: opLog.listOps({ projectId: filterProjectId, app: filterApp, limit: 100 }),
          sessions: craftBroker.listSessions().filter(s => (!filterProjectId || s.projectId === filterProjectId) && (!filterApp || s.app === filterApp))
        });
        const unsubscribe = opLog.subscribe(evt => {
          if (evt.type === 'op') {
            if (filterProjectId && evt.op.projectId !== filterProjectId) return;
            if (filterApp && evt.op.app !== filterApp) return;
            sendSse('op', evt);
          } else if (evt.type === 'session_state') {
            if (filterProjectId && evt.state.projectId !== filterProjectId) return;
            if (filterApp && evt.state.app !== filterApp) return;
            sendSse('session_state', evt.state);
          }
        });
        const keepAlive = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
        }, 15_000);
        keepAlive.unref?.();
        res.once('close', () => {
          clearInterval(keepAlive);
          unsubscribe();
        });
        return true;
      }

      if (req.method === 'GET' && pathname === '/api/craft/sessions') {
        return send(res, 200, { sessions: craftBroker.listSessions() }), true;
      }
      const craftSessMatch = /^\/api\/craft\/sessions\/([a-zA-Z0-9_-]{1,80})\/(effectcraft|filmcraft)\/(connect|disconnect|pause|resume|reconcile|undo|frame|execute|status)$/.exec(pathname);
      if (craftSessMatch) {
        const [, projectId, app, action] = craftSessMatch;
        const session = craftBroker.getSession(projectId, app);
        if (action === 'status' && req.method === 'GET') {
          return send(res, 200, { session: session.status() }), true;
        }
        if (action === 'connect' && req.method === 'POST') {
          const body = await readJson(req).catch(() => ({}));
          const mode = body.mode === 'headless' ? 'headless' : 'live';
          await session.ensureConnected({
            connectMode: mode,
            connectBridge: body.bridge ?? null,
            projectPath: typeof body.projectPath === 'string' && body.projectPath.trim() ? body.projectPath.trim() : null
          });
          return send(res, 200, { ok: true, session: session.status() }), true;
        }
        if (action === 'disconnect' && req.method === 'POST') {
          return send(res, 200, { ok: true, session: await session.disconnect() }), true;
        }
        if (action === 'pause' && req.method === 'POST') {
          const state = session.pause();
          return send(res, 200, { ok: true, state, session: session.status() }), true;
        }
        if (action === 'resume' && req.method === 'POST') {
          const state = session.resume();
          return send(res, 200, { ok: true, state, session: session.status() }), true;
        }
        if (action === 'reconcile' && req.method === 'POST') {
          return send(res, 200, await session.reconcileAfterUnknownOutcome()), true;
        }
        if (action === 'frame' && req.method === 'GET') {
          const timeParam = parsedUrl.searchParams.get('time');
          const maxSide = Number(parsedUrl.searchParams.get('maxSide') || 960);
          const frame = await session.renderPreviewFrame({
            ...(timeParam !== null && timeParam !== '' ? { time: Number(timeParam), seconds: Number(timeParam) } : {}),
            maxSide: Number.isFinite(maxSide) && maxSide >= 64 && maxSide <= 4096 ? Math.round(maxSide) : 960
          });
          return send(res, 200, frame), true;
        }
        if (action === 'undo' && req.method === 'POST') {
          const body = await readJson(req).catch(() => ({}));
          const runId = typeof body.runId === 'string' && body.runId.trim() ? body.runId.trim() : randomBytes(8).toString('hex');
          const target = opLog.getLatestUndoableOp({ projectId, app });
          if (!target) return send(res, 404, { ok: false, reason: 'No undoable AI step recorded.' }), true;
          const undoTool = app === 'effectcraft' ? 'history' : 'command_run';
          const undoArgs = app === 'effectcraft'
            ? { goto: /^\d+$/.test(String(target.historyStateBefore)) ? Number(target.historyStateBefore) : target.historyStateBefore }
            : { id: 'edit.undo', params: {} };
          const approval = body.approval || createSignedToolApproval({
            projectId,
            runId,
            app,
            toolName: undoTool,
            args: undoArgs,
            approvedBy: String(body.approvedBy || 'producer').trim(),
            issuedBy: 'human-ui',
            privateKey: approvalKeys.privateKeyPem,
            singleUse: true
          });
          const undone = await session.undoLastAiStep({
            expectStateId: body.expectStateId ?? null,
            approval,
            runId
          });
          return send(res, undone.ok ? 200 : (undone.conflict ? 409 : 400), undone), true;
        }
        if (action === 'execute' && req.method === 'POST') {
          const body = await readJson(req);
          const runId = typeof body.runId === 'string' && body.runId.trim() ? body.runId.trim() : randomBytes(8).toString('hex');
          const outcome = await session.runIntentBatch({
            label: body.label || 'AI batch',
            steps: body.steps,
            approval: body.approval ?? null,
            runId,
            verifyFrame: body.verifyFrame === true,
            frameOptions: body.frameOptions && typeof body.frameOptions === 'object' ? body.frameOptions : {}
          });
          return send(res, outcome.ok ? 200 : 400, outcome), true;
        }
      }

      return false;
    }
  };
}
