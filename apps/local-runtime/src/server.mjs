import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProject, routeScenes, runProjectQA } from '../../../packages/core/src/index.mjs';
import { createSecretStore } from '../../../packages/orchestrator/src/secret-store.mjs';
import { deleteProviderSecret, getProviderSummary, resolveProviderSlotRuntime, saveProviderSettings } from '../../../packages/orchestrator/src/provider-config.mjs';
import { addCustomModel, downloadModel, listModels, removeModel } from '../../../packages/orchestrator/src/model-catalog.mjs';
import { createMotionStudioTools, createSession, deleteSession, forkSession, listSessions, loadSession, runAgentTurn, saveSession } from '../../../packages/agent-harness/src/index.mjs';
import { resolveCraftCommand } from '../../../packages/craft-mcp-client/src/index.mjs';
import { renderStudioUiHtml } from './studio-ui.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PROJECTS_ROOT = path.resolve(process.env.MOTION_STUDIO_PROJECTS_DIR || path.join(REPO_ROOT, 'projects'));
const host = '127.0.0.1';
const port = Number(process.env.MOTION_STUDIO_PORT || 47831);
const configDir = process.env.MOTION_STUDIO_CONFIG_DIR || undefined;
const modelsDir = process.env.MOTION_STUDIO_MODELS_DIR || undefined;
const sessionsDir = process.env.MOTION_STUDIO_SESSIONS_DIR || undefined;
const secretStore = createSecretStore(configDir ? { vaultDir: configDir } : undefined);
const token = process.env.MOTION_STUDIO_TOKEN || await secretStore.getSecret('MOTION_STUDIO_TOKEN');
const maxBody = 2 * 1024 * 1024;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const activeTurnControllers = new Map();

const UI_HOME = renderStudioUiHtml({ initialView: 'overview' });
const UI_CHAT = renderStudioUiHtml({ initialView: 'chat' });
const UI_SETTINGS = renderStudioUiHtml({ initialView: 'providers' });
const UI_MODELS = renderStudioUiHtml({ initialView: 'models' });

if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('MOTION_STUDIO_PORT must be an integer between 1024 and 65535.');
if (typeof token !== 'string' || Buffer.byteLength(token) < 32) throw new Error('MOTION_STUDIO_TOKEN must be set to a random secret of at least 32 bytes.');

function authorized(header) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const received = Buffer.from(header.slice(7), 'utf8'), expected = Buffer.from(token, 'utf8');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  res.end(body);
}
function sendHtml(res, status, html) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
  res.end(html);
}
async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > maxBody) throw new Error('Request body exceeds 2 MB limit.');
  }
  return JSON.parse(body || '{}');
}

function runFilmcraftExec(command, args, timeoutMs = 600_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', c => { stdout = (stdout + c).slice(-200_000); });
    child.stderr.on('data', c => { stderr = (stderr + c).slice(-20_000); });
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('close', code => { clearTimeout(timer); code === 0 ? resolve(stdout) : reject(new Error('filmcraft-cli failed (' + code + '): ' + (stderr || stdout).slice(-400))); });
  });
}

async function listProjectsSummary() {
  const entries = await readdir(PROJECTS_ROOT, { withFileTypes: true }).catch(() => []);
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) continue;
    try {
      const pFile = path.join(PROJECTS_ROOT, entry.name, 'project.json');
      const proj = JSON.parse(await readFile(pFile, 'utf8'));
      let deliveryStatus = null;
      try {
        const receipt = JSON.parse(await readFile(path.join(PROJECTS_ROOT, entry.name, 'deliverables', 'delivery-receipt.json'), 'utf8'));
        deliveryStatus = receipt?.status || null;
      } catch {}
      const fps = proj?.project?.frameRate;
      const frames = Number(proj?.project?.totalDurationFrames) || 0;
      const durationSeconds = fps?.numerator > 0 && fps?.denominator > 0 ? frames * fps.denominator / fps.numerator : null;
      items.push({
        id: entry.name,
        name: proj?.project?.name || entry.name,
        sceneCount: Array.isArray(proj?.scenes) ? proj.scenes.length : 0,
        durationSeconds,
        deliveryStatus
      });
    } catch {}
  }
  return items.sort((a, b) => a.id.localeCompare(b.id));
}

async function loadContainedProject(id) {
  if (!PROJECT_ID_PATTERN.test(id)) throw new Error('Invalid project id.');
  const realRoot = await realpath(PROJECTS_ROOT);
  const candidate = await realpath(path.join(PROJECTS_ROOT, id, 'project.json'));
  const rel = path.relative(realRoot, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Project path escaped projects directory.');
  return JSON.parse(await readFile(candidate, 'utf8'));
}

const server = createServer(async (req, res) => {
  let parsedUrl;
  try { parsedUrl = new URL(req.url || '/', 'http://' + host + ':' + port); }
  catch { return send(res, 400, { error: 'Invalid request URL.' }); }
  const pathname = parsedUrl.pathname;
  if (req.method === 'GET' && pathname === '/health') return send(res, 200, { ok: true, service: 'motion-studio-local-runtime' });
  if (req.method === 'GET' && pathname === '/') return sendHtml(res, 200, UI_HOME);
  if (req.method === 'GET' && pathname === '/chat') return sendHtml(res, 200, UI_CHAT);
  if (req.method === 'GET' && pathname === '/settings') return sendHtml(res, 200, UI_SETTINGS);
  if (req.method === 'GET' && pathname === '/models') return sendHtml(res, 200, UI_MODELS);
  if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const modelOpts = { ...(configDir ? { configDir } : {}), ...(modelsDir ? { modelsDir } : {}) };
    if (req.method === 'GET' && pathname === '/api/overview') {
      const version = (await readFile(path.join(REPO_ROOT, 'VERSION'), 'utf8').catch(() => '1.0.0-alpha.1')).trim();
      return send(res, 200, { version, platform: process.platform + '/' + process.arch, node: process.version, projects: await listProjectsSummary() });
    }
    const projMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})$/.exec(pathname);
    if (req.method === 'GET' && projMatch) {
      return send(res, 200, { id: projMatch[1], project: await loadContainedProject(projMatch[1]) });
    }
    if (req.method === 'GET' && pathname === '/api/providers') {
      return send(res, 200, await getProviderSummary({ ...(configDir ? { configDir } : {}), env: process.env, secretStore }));
    }
    if (req.method === 'PUT' && pathname === '/api/providers') {
      const body = await readJson(req);
      return send(res, 200, await saveProviderSettings(body, { ...(configDir ? { configDir } : {}), env: process.env, secretStore }));
    }
    const deleteMatch = /^\/api\/providers\/([a-z0-9-]+)\/secret$/.exec(pathname);
    if (req.method === 'DELETE' && deleteMatch) {
      const kind = parsedUrl.searchParams.get('kind') || 'all';
      return send(res, 200, await deleteProviderSecret(deleteMatch[1], kind, { ...(configDir ? { configDir } : {}), env: process.env, secretStore }));
    }
    if (req.method === 'GET' && pathname === '/api/models') {
      return send(res, 200, await listModels(modelOpts));
    }
    if (req.method === 'POST' && pathname === '/api/models') {
      const body = await readJson(req);
      await addCustomModel(body, modelOpts);
      return send(res, 201, await listModels(modelOpts));
    }
    const dlMatch = /^\/api\/models\/([a-z0-9_-]+)\/download$/.exec(pathname);
    if (req.method === 'POST' && dlMatch) {
      const body = await readJson(req);
      const result = await downloadModel(dlMatch[1], {
        ...modelOpts,
        downloadUrl: body.downloadUrl || null,
        onFilmcraftTtsDownload: async () => {
          const fc = await resolveCraftCommand({ app: 'filmcraft', env: process.env });
          return { stdout: await runFilmcraftExec(fc, ['exec', 'tts.downloadVoices']) };
        }
      });
      return send(res, 200, result);
    }
    const rmModelMatch = /^\/api\/models\/([a-z0-9_-]+)$/.exec(pathname);
    if (req.method === 'DELETE' && rmModelMatch) {
      const removeCustomEntry = parsedUrl.searchParams.get('entry') === 'true';
      await removeModel(rmModelMatch[1], { ...modelOpts, removeCustomEntry });
      return send(res, 200, await listModels(modelOpts));
    }
    const sessOpts = sessionsDir ? { sessionsDir } : {};
    if (req.method === 'GET' && pathname === '/api/chat/sessions') {
      return send(res, 200, { sessions: await listSessions(sessOpts) });
    }
    if (req.method === 'POST' && pathname === '/api/chat/sessions') {
      const body = await readJson(req);
      const llm = await resolveProviderSlotRuntime('llm', { ...(configDir ? { configDir } : {}), env: process.env, secretStore });
      const created = await createSession({
        title: body.title || 'New Motion Studio Chat',
        mode: body.mode || 'build',
        permissionMode: body.permissionMode || 'ask',
        projectId: body.projectId || null,
        provider: body.provider || llm.provider,
        model: body.model || llm.model,
        ...sessOpts
      });
      return send(res, 201, created);
    }
    const sessIdMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})$/.exec(pathname);
    if (sessIdMatch && req.method === 'GET') {
      return send(res, 200, await loadSession(sessIdMatch[1], sessOpts));
    }
    if (sessIdMatch && req.method === 'DELETE') {
      activeTurnControllers.get(sessIdMatch[1])?.abort();
      activeTurnControllers.delete(sessIdMatch[1]);
      return send(res, 200, await deleteSession(sessIdMatch[1], sessOpts));
    }
    const forkMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/fork$/.exec(pathname);
    if (forkMatch && req.method === 'POST') {
      const body = await readJson(req);
      return send(res, 201, await forkSession(forkMatch[1], { title: body.title || null, ...sessOpts }));
    }
    const cancelMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/cancel$/.exec(pathname);
    if (cancelMatch && req.method === 'POST') {
      const ctrl = activeTurnControllers.get(cancelMatch[1]);
      if (ctrl) ctrl.abort();
      return send(res, 200, { ok: true, cancelled: Boolean(ctrl) });
    }
    const turnMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/(message|approve)$/.exec(pathname);
    if (turnMatch && req.method === 'POST') {
      const sessionId = turnMatch[1];
      const action = turnMatch[2];
      const body = await readJson(req);
      const session = await loadSession(sessionId, sessOpts);
      if (body.mode === 'plan' || body.mode === 'build') session.mode = body.mode;
      if (body.permissionMode === 'ask' || body.permissionMode === 'allow-workspace') session.permissionMode = body.permissionMode;
      if (body.projectId !== undefined) session.projectId = body.projectId || null;
      await saveSession(session, sessOpts);

      const llmSlot = await resolveProviderSlotRuntime('llm', { ...(configDir ? { configDir } : {}), env: process.env, secretStore });
      const summary = await getProviderSummary({ ...(configDir ? { configDir } : {}), env: process.env, secretStore });
      const configuredSlots = summary.slots.map(s => ({ id: s.id, provider: s.provider, hasKey: Boolean(s.hasApiKey || s.hasAuthToken) }));
      const tools = createMotionStudioTools({ projectsRoot: PROJECTS_ROOT, configDir, modelsDir, env: process.env, secretStore });
      const wantsStream = String(req.headers.accept || '').includes('application/x-ndjson');
      const ctrl = new AbortController();
      activeTurnControllers.set(sessionId, ctrl);
      const overrideProvider = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : null;
      const overrideBaseUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : null;
      const matchesSavedEndpoint = (!overrideProvider || overrideProvider === llmSlot.provider) && (!overrideBaseUrl || overrideBaseUrl === (llmSlot.baseUrl || ''));
      const llmConfig = {
        provider: overrideProvider || llmSlot.provider,
        baseUrl: overrideBaseUrl || llmSlot.baseUrl || undefined,
        model: body.model || llmSlot.model || undefined,
        authMode: matchesSavedEndpoint ? llmSlot.authMode : 'auto',
        apiKey: matchesSavedEndpoint ? llmSlot.apiKey : '',
        authToken: matchesSavedEndpoint ? llmSlot.authToken : '',
        stream: wantsStream
      };

      try {
        if (wantsStream) {
          res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
          const result = await runAgentTurn({
            session,
            ...(action === 'approve' ? { approvalDecision: body } : { userMessage: body.message }),
            llmConfig,
            tools,
            configuredSlots,
            ...sessOpts,
            signal: ctrl.signal,
            onEvent: evt => { res.write(JSON.stringify(evt) + '\n'); }
          });
          res.write(JSON.stringify({ type: 'snapshot', status: result.status, pendingApproval: result.pendingApproval, session: result.session }) + '\n');
          res.end();
          return;
        }
        const result = await runAgentTurn({
          session,
          ...(action === 'approve' ? { approvalDecision: body } : { userMessage: body.message }),
          llmConfig,
          tools,
          configuredSlots,
          ...sessOpts,
          signal: ctrl.signal
        });
        return send(res, 200, result);
      } catch (err) {
        if (wantsStream && res.headersSent) {
          res.write(JSON.stringify({ type: 'error', error: err.message }) + '\n');
          res.end();
          return;
        }
        throw err;
      } finally {
        if (activeTurnControllers.get(sessionId) === ctrl) activeTurnControllers.delete(sessionId);
      }
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    const body = await readJson(req);
    if (pathname === '/api/validate') return send(res, 200, validateProject(body.project));
    if (pathname === '/api/route') {
      const validation = validateProject(body.project);
      if (!validation.valid) return send(res, 422, { validation });
      return send(res, 200, routeScenes(body.project, { availableEngines: body.availableEngines }));
    }
    if (pathname === '/api/qa') {
      const validation = validateProject(body.project);
      const routing = routeScenes(body.project, { availableEngines: body.availableEngines });
      return send(res, 200, { validation, routing, qa: runProjectQA(body.project, routing) });
    }
    return send(res, 404, { error: 'Not found' });
  } catch (error) { return send(res, 400, { error: error.message }); }
});
server.listen(port, host, () => console.log('Motion Studio local runtime listening on http://' + host + ':' + port));
