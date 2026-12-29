import {
  createPatchProposalStore,
  createProposeIrPatchTool,
  listSessions,
  loadSession,
  saveSession
} from '../../../packages/agent-harness/src/index.mjs';

// Phase 7 modular route handler: conversation search, message edit, regenerate,
// per-session context (agentProfileId, customInstructions, attachments), and
// transactional CAS IR patch proposals (create/list/apply/reject/revert).

const MAX_ATTACHMENTS = 12;
const MAX_ATTACHMENT_TEXT = 16_000;

export function createPhase7Routes({ configDir, projectsRoot, sessOpts, activeTurnControllers, send, readJson }) {
  const proposalStore = createPatchProposalStore({
    ...(configDir ? { configDir } : {}),
    projectsRoot
  });
  const proposeTool = createProposeIrPatchTool({ proposalStore });

  return {
    proposalStore,
    externalTools: [proposeTool],
    async handle(req, res, pathname, parsedUrl) {
      // ---- Conversation Search ----
      if (req.method === 'GET' && pathname === '/api/chat/sessions/search') {
        const q = String(parsedUrl.searchParams.get('q') || '').trim().toLowerCase();
        const projectFilter = parsedUrl.searchParams.get('projectId') || null;
        const all = await listSessions(sessOpts);
        const matches = [];
        for (const summary of all) {
          if (projectFilter && summary.projectId !== projectFilter) continue;
          if (!q) {
            matches.push({ ...summary, snippet: '' });
            continue;
          }
          if (String(summary.title || '').toLowerCase().includes(q)) {
            matches.push({ ...summary, snippet: summary.title });
            continue;
          }
          try {
            const full = await loadSession(summary.id, sessOpts);
            const hitMsg = (full.messages || []).find(m =>
              typeof m?.content === 'string' && m.content.toLowerCase().includes(q)
            );
            if (hitMsg) {
              const idx = hitMsg.content.toLowerCase().indexOf(q);
              const start = Math.max(0, idx - 32);
              const snippet = hitMsg.content.slice(start, start + 120).replace(/\s+/g, ' ').trim();
              matches.push({ ...summary, snippet });
            }
          } catch { /* skip unreadable session */ }
        }
        return send(res, 200, { query: q, results: matches }), true;
      }

      // ---- Session Edit / Regenerate / Context ----
      const editMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/edit-message$/.exec(pathname);
      if (editMatch && req.method === 'POST') {
        const sid = editMatch[1];
        if (activeTurnControllers.has(sid)) {
          return send(res, 409, { error: 'Cannot edit messages while a turn is running.' }), true;
        }
        const body = await readJson(req);
        const idx = Number(body.index);
        const text = String(body.text || '').trim();
        if (!Number.isInteger(idx) || idx < 0 || !text) {
          return send(res, 400, { error: 'Valid non-negative index and non-empty text are required.' }), true;
        }
        const session = await loadSession(sid, sessOpts);
        if (!session.messages[idx] || session.messages[idx].role !== 'user') {
          return send(res, 400, { error: 'Target index must reference a user message.' }), true;
        }
        session.messages = session.messages.slice(0, idx);
        session.pendingApproval = null;
        session.pendingToolQueue = [];
        const saved = await saveSession(session, sessOpts);
        return send(res, 200, { session: saved, prompt: text }), true;
      }

      const regenMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/regenerate$/.exec(pathname);
      if (regenMatch && req.method === 'POST') {
        const sid = regenMatch[1];
        if (activeTurnControllers.has(sid)) {
          return send(res, 409, { error: 'Cannot regenerate while a turn is running.' }), true;
        }
        const session = await loadSession(sid, sessOpts);
        let lastUserIdx = -1;
        for (let i = session.messages.length - 1; i >= 0; i -= 1) {
          if (session.messages[i]?.role === 'user') { lastUserIdx = i; break; }
        }
        if (lastUserIdx < 0) {
          return send(res, 400, { error: 'No user message available to regenerate.' }), true;
        }
        const prompt = String(session.messages[lastUserIdx].content || '');
        session.messages = session.messages.slice(0, lastUserIdx);
        session.pendingApproval = null;
        session.pendingToolQueue = [];
        const saved = await saveSession(session, sessOpts);
        return send(res, 200, { session: saved, prompt }), true;
      }

      const ctxMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/context$/.exec(pathname);
      if (ctxMatch && req.method === 'PATCH') {
        const sid = ctxMatch[1];
        if (activeTurnControllers.has(sid)) {
          return send(res, 409, { error: 'Cannot modify session context while a turn is running.' }), true;
        }
        const body = await readJson(req);
        const session = await loadSession(sid, sessOpts);
        if (body.agentProfileId !== undefined) {
          session.agentProfileId = body.agentProfileId === null || body.agentProfileId === ''
            ? null
            : String(body.agentProfileId).trim().slice(0, 64);
        }
        if (body.customInstructions !== undefined) {
          session.customInstructions = String(body.customInstructions || '').trim().slice(0, 4000);
        }
        if (Array.isArray(body.attachments)) {
          session.attachments = body.attachments.slice(0, MAX_ATTACHMENTS).map(att => ({
            id: String(att?.id || '').slice(0, 64) || 'att-' + Math.random().toString(36).slice(2, 8),
            name: String(att?.name || 'reference').slice(0, 120),
            kind: ['image', 'video', 'audio', 'text', 'asset'].includes(att?.kind) ? att.kind : 'text',
            ...(typeof att?.uri === 'string' && !att.uri.includes('..') ? { uri: att.uri.slice(0, 300) } : {}),
            ...(typeof att?.excerpt === 'string' ? { excerpt: att.excerpt.slice(0, MAX_ATTACHMENT_TEXT) } : {})
          }));
        }
        const saved = await saveSession(session, sessOpts);
        return send(res, 200, { session: saved }), true;
      }

      // ---- Transactional IR Patch Proposals ----
      const propRootMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/proposals$/.exec(pathname);
      if (propRootMatch && req.method === 'GET') {
        return send(res, 200, { proposals: await proposalStore.list(propRootMatch[1]) }), true;
      }
      if (propRootMatch && req.method === 'POST') {
        const body = await readJson(req);
        const proposal = await proposalStore.create({
          projectId: propRootMatch[1],
          ops: body.ops,
          summary: body.summary,
          rationale: body.rationale,
          authorProfile: body.authorProfile || null,
          sessionId: body.sessionId || null
        });
        return send(res, 201, { proposal }), true;
      }

      const propActionMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/proposals\/([a-zA-Z0-9_-]{3,80})\/(apply|reject|revert)$/.exec(pathname);
      if (propActionMatch && req.method === 'POST') {
        const [, projectId, proposalId, action] = propActionMatch;
        const body = await readJson(req).catch(() => ({}));
        if (action === 'apply') {
          const resApply = await proposalStore.apply({ projectId, proposalId });
          return send(res, resApply.conflict ? 409 : 200, resApply), true;
        }
        if (action === 'reject') {
          return send(res, 200, await proposalStore.reject({ projectId, proposalId, reason: body.reason || '' })), true;
        }
        if (action === 'revert') {
          const resRev = await proposalStore.revert({ projectId, proposalId });
          return send(res, resRev.conflict ? 409 : 200, resRev), true;
        }
      }

      return false;
    }
  };
}
