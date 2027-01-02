import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSecretStore } from '../../../packages/orchestrator/src/secret-store.mjs';
import { generateApprovalKeyPair } from '../../../packages/craft-mcp-client/src/index.mjs';
import { createOpLog } from '../../../packages/op-log/src/index.mjs';
import { createCraftSessionBroker } from '../../../packages/craft-session/src/index.mjs';
import { createPlatformRoutes } from './platform-routes.mjs';
import { createPhase7Routes } from './phase7-routes.mjs';
import { createRenderJobsRoutes } from './render-jobs-routes.mjs';
import { createProductionRunRoutes } from './production-run-routes.mjs';
import { createMcpEcosystemRoutes } from './mcp-ecosystem-routes.mjs';
import { createMcpHttpRoutes } from './mcp-http-routes.mjs';
import { createMediaRoutes } from './media-routes.mjs';
import { createProjectRoutes } from './project-routes.mjs';
import { createCraftRoutes } from './craft-routes.mjs';
import { createSettingsRoutes } from './settings-routes.mjs';
import { createChatRoutes } from './chat-routes.mjs';
import { createVoiceRoutes } from './voice-routes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PUBLIC_DIR = path.resolve(HERE, '../public');
const TEMPLATES_ROOT = path.join(REPO_ROOT, 'templates');
const SKILLS_ROOT = path.resolve(process.env.MOTION_STUDIO_SKILLS_DIR || path.join(REPO_ROOT, 'skills'));
const PROJECTS_ROOT = path.resolve(process.env.MOTION_STUDIO_PROJECTS_DIR || path.join(REPO_ROOT, 'projects'));

const host = '127.0.0.1';
const rawPort = process.env.MOTION_STUDIO_PORT;
const requestedPort = rawPort === undefined || rawPort === '' ? 47831 : Number(rawPort);
const configDir = process.env.MOTION_STUDIO_CONFIG_DIR || undefined;
if (!configDir) {
  console.warn('[motion-studio-runtime] MOTION_STUDIO_CONFIG_DIR is unset; scoped MCP tokens and audit logs are in-memory only and will not persist across restarts.');
}
const modelsDir = process.env.MOTION_STUDIO_MODELS_DIR || undefined;
const sessionsDir = process.env.MOTION_STUDIO_SESSIONS_DIR || undefined;
const opLogPath = process.env.MOTION_STUDIO_OPLOG_DB || path.join(configDir || path.join(os.homedir(), '.motion-studio-secrets'), 'op-log.sqlite');
const secretStore = createSecretStore(configDir ? { vaultDir: configDir } : undefined);
const approvalKeys = generateApprovalKeyPair();
const opLog = createOpLog({ dbPath: opLogPath });
const craftBroker = createCraftSessionBroker({ opLog, approvalPublicKey: approvalKeys.publicKeyPem });

const token = process.env.MOTION_STUDIO_TOKEN || await secretStore.getSecret('MOTION_STUDIO_TOKEN');
if (!Number.isInteger(requestedPort) || (requestedPort !== 0 && (requestedPort < 1024 || requestedPort > 65535))) {
  throw new Error('MOTION_STUDIO_PORT must be 0 or an integer between 1024 and 65535.');
}
if (typeof token !== 'string' || Buffer.byteLength(token) < 32) {
  throw new Error('MOTION_STUDIO_TOKEN must be set to a random secret of at least 32 bytes.');
}

const MCP_TOKEN_SECRET = 'MCP_ACCESS_TOKEN';
let mcpAccessToken = await secretStore.getSecret(MCP_TOKEN_SECRET).catch(() => null);
let mcpTokenPersisted = typeof mcpAccessToken === 'string' && Buffer.byteLength(mcpAccessToken) >= 32;
if (!mcpTokenPersisted) {
  mcpAccessToken = randomBytes(32).toString('hex');
  mcpTokenPersisted = await secretStore.setSecret(MCP_TOKEN_SECRET, mcpAccessToken).then(() => true, () => false);
}

const mediaCookieName = 'ms_media_sess';
const mediaCookieSecret = randomBytes(32).toString('hex');
const maxBody = 2 * 1024 * 1024;
const activeTurnControllers = new Map();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4', '.srt': 'text/plain; charset=utf-8', '.vtt': 'text/vtt; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.fcpxml': 'application/xml; charset=utf-8', '.xml': 'application/xml; charset=utf-8'
};
const MEDIA_ALLOWED_EXT = new Set(['.mp4', '.webm', '.mov', '.png', '.jpg', '.jpeg', '.webp', '.wav', '.mp3', '.m4a', '.srt', '.vtt', '.json', '.fcpxml', '.xml']);
const VIEW_ROUTES = { '/': 'studio', '/studio': 'studio', '/chat': 'studio', '/projects': 'projects', '/workbench': 'workbench', '/settings': 'settings', '/providers': 'settings', '/models': 'models' };
const STATIC_ASSETS = new Set([
  '/app.js', '/styles.css', '/favicon.svg', '/settings-extensions.js', '/craft-settings-ext.js',
  '/editor.js', '/editor-model.js', '/editor.css',
  '/ai-workspace-ext.js', '/ai-workspace-ext.css', '/render-queue-ext.js', '/render-queue-ext.css',
  '/mcp-governance-ext.js', '/mcp-governance-ext.css', '/rich-studio-ext.js', '/rich-studio-ext.css',
  '/voice-studio-ext.js', '/voice-studio-ext.css',
  '/production-workspace-ext.js', '/production-workspace-ext.css'
]);
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "media-src 'self' blob:", "connect-src 'self'",
  "font-src 'self' data:", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"
].join('; ');

function safeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}
function authorized(header) {
  return typeof header === 'string' && header.startsWith('Bearer ') && safeEqualStr(header.slice(7), token);
}
function mcpAuthorized(header) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const presented = header.slice(7);
  if (safeEqualStr(presented, token)) return true;
  return typeof mcpAccessToken === 'string' && mcpAccessToken.length >= 32 && safeEqualStr(presented, mcpAccessToken);
}
function mediaAuthorized(req) {
  if (authorized(req.headers.authorization)) return true;
  const cookieHeader = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === mediaCookieName) {
      return safeEqualStr(part.slice(idx + 1).trim(), mediaCookieSecret);
    }
  }
  return false;
}
function errorStatus(error) {
  if (Number.isInteger(error?.status)) return error.status;
  if (error?.code === 'ENOENT') return 404;
  if (typeof error?.code === 'string' && /^E[A-Z0-9]+$/.test(error.code)) return 500;
  return 400;
}
function send(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extraHeaders });
  res.end(body);
}
function sendHtml(res, status, html) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'content-security-policy': CSP });
  res.end(html);
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBody) { req.resume(); reject(new HttpError(413, 'Request body exceeds 2 MB limit.')); return; }
    let total = 0, settled = false;
    const chunks = [];
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData); req.removeListener('end', onEnd);
      req.removeListener('error', onError); req.removeListener('aborted', onAborted);
      fn(value);
    };
    const onData = chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBody) { req.resume(); finish(reject, new HttpError(413, 'Request body exceeds 2 MB limit.')); return; }
      chunks.push(buf);
    };
    const onEnd = () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (!body.trim()) return finish(resolve, {});
      try { finish(resolve, JSON.parse(body)); } catch { finish(reject, new HttpError(400, 'Request body must be valid JSON.')); }
    };
    const onError = err => finish(reject, err);
    const onAborted = () => finish(reject, new HttpError(400, 'Request aborted.'));
    req.on('data', onData); req.on('end', onEnd); req.on('error', onError); req.on('aborted', onAborted);
  });
}
async function writeFileAtomic(target, content, options) {
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  try { await writeFile(tmp, content, options); await rename(tmp, target); }
  catch (err) { await rm(tmp, { force: true }).catch(() => {}); throw err; }
}
function runFixedNodeOrBinary(command, args, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', c => { stdout = (stdout + c).slice(-400_000); });
    child.stderr.on('data', c => { stderr = (stderr + c).slice(-40_000); });
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('close', code => { clearTimeout(timer); code === 0 ? resolve(stdout) : reject(new Error(`${path.basename(command)} failed (${code}): ${(stderr || stdout).slice(-400)}`)); });
  });
}
const runDoctorCheck = async () => JSON.parse(await runFixedNodeOrBinary(process.execPath, [path.join(REPO_ROOT, 'scripts', 'doctor.mjs')], 30_000));
const listSkillNames = async () => (await readdir(SKILLS_ROOT, { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory()).map(e => e.name).sort();

let actualPort = requestedPort;
const modelOpts = { ...(configDir ? { configDir } : {}), ...(modelsDir ? { modelsDir } : {}) };
const sessOpts = sessionsDir ? { sessionsDir } : {};
const providerOpts = { ...(configDir ? { configDir } : {}), env: process.env, secretStore };

const platformRoutes = createPlatformRoutes({ configDir, skillsRoot: SKILLS_ROOT, send, readJson });
const phase7Routes = createPhase7Routes({ configDir, projectsRoot: PROJECTS_ROOT, sessOpts, activeTurnControllers, send, readJson });
const renderJobsRoutes = createRenderJobsRoutes({ projectsRoot: PROJECTS_ROOT, configDir, send, readJson });
const productionRunRoutes = createProductionRunRoutes({ configDir, projectsRoot: PROJECTS_ROOT, send, readJson });
const mcpEcosystemRoutes = createMcpEcosystemRoutes({
  configDir, projectsRoot: PROJECTS_ROOT, skillsRoot: SKILLS_ROOT,
  runtimeBaseUrl: `http://${host}:${Number.isInteger(requestedPort) && requestedPort > 0 ? requestedPort : 47831}`,
  send, readJson
});
const mcpHttpRoutes = createMcpHttpRoutes({
  governance: mcpEcosystemRoutes.governance, mcpAuthorized, safeEqualStr, adminToken: token,
  send, readJson, errorStatus, projectsRoot: PROJECTS_ROOT, skillsRoot: SKILLS_ROOT, configDir, repoRoot: REPO_ROOT,
  approvalPublicKey: approvalKeys.publicKeyPem, consumedApprovals: craftBroker.consumedApprovals,
  renderJobQueue: renderJobsRoutes.queue, renderSupportedEngines: renderJobsRoutes.supportedEngines
});
const projectRoutes = createProjectRoutes({
  repoRoot: REPO_ROOT, projectsRoot: PROJECTS_ROOT, templatesRoot: TEMPLATES_ROOT, mediaAllowedExt: MEDIA_ALLOWED_EXT,
  sessOpts, activeTurnControllers, runDoctorCheck, writeFileAtomic, send, readJson, HttpError
});
const mediaRoutes = createMediaRoutes({
  resolveProjectRoot: projectRoutes.resolveProjectRoot, mediaAuthorized, mediaAllowedExt: MEDIA_ALLOWED_EXT,
  mimeByExt: MIME_BY_EXT, mediaCookieName, mediaCookieSecret, send
});
const craftRoutes = createCraftRoutes({ approvalKeys, opLog, craftBroker, send, readJson });
const settingsRoutes = createSettingsRoutes({
  repoRoot: REPO_ROOT, projectsRoot: PROJECTS_ROOT, skillsRoot: SKILLS_ROOT, configDir, modelsDir, sessionsDir,
  host, getActualPort: () => actualPort, secretStore, providerOpts, modelOpts, sessOpts,
  mcpTokenSecret: MCP_TOKEN_SECRET,
  getMcpTokenState: () => ({ token: mcpAccessToken, persisted: mcpTokenPersisted }),
  setMcpTokenState: ({ token: nextTok, persisted }) => { mcpAccessToken = nextTok; mcpTokenPersisted = persisted; },
  governance: mcpEcosystemRoutes.governance, listSkillNames, listProjectsSummary: projectRoutes.listProjectsSummary,
  runFixedNodeOrBinary, send, readJson
});
const chatRoutes = createChatRoutes({
  repoRoot: REPO_ROOT, projectsRoot: PROJECTS_ROOT, skillsRoot: SKILLS_ROOT, configDir, modelsDir, secretStore,
  providerOpts, sessOpts, activeTurnControllers, approvalKeys, consumedApprovals: craftBroker.consumedApprovals,
  externalTools: phase7Routes.externalTools,
  profileStore: platformRoutes.profileStore,
  skillsRegistry: platformRoutes.skillsRegistry,
  adapterRegistry: platformRoutes.adapterRegistry,
  validateProjectRef: projectRoutes.validateProjectRef,
  listSkillNames, runDoctorCheck, getConfiguredSlots: settingsRoutes.getConfiguredSlots, send, readJson, HttpError
});
const voiceRoutes = createVoiceRoutes({
  send, readJson, HttpError, resolveProjectRoot: projectRoutes.resolveProjectRoot, secretStore, env: process.env, modelsDir, configDir
});

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
const server = createServer(async (req, res) => {
  const reqHost = String(req.headers.host || '').trim();
  if (reqHost && !LOOPBACK_HOST_RE.test(reqHost)) {
    return send(res, 403, { error: 'Forbidden host header (loopback only).' });
  }
  let parsedUrl;
  try { parsedUrl = new URL(req.url || '/', `http://${host}:${actualPort || 47831}`); }
  catch { return send(res, 400, { error: 'Invalid request URL.' }); }
  const pathname = parsedUrl.pathname;

  if (req.method === 'GET' && pathname === '/health') {
    return send(res, 200, { ok: true, service: 'motion-studio-local-runtime', port: actualPort });
  }
  if (req.method === 'GET' && VIEW_ROUTES[pathname]) {
    const template = await readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    return sendHtml(res, 200, template.replace('__INITIAL_VIEW__', VIEW_ROUTES[pathname]));
  }
  if (req.method === 'GET' && STATIC_ASSETS.has(pathname)) {
    const fileName = pathname.slice(1);
    const data = await readFile(path.join(PUBLIC_DIR, fileName)).catch(() => null);
    if (!data) return send(res, 404, { error: 'Asset not found.' });
    res.writeHead(200, { 'content-type': MIME_BY_EXT[path.extname(fileName).toLowerCase()] || 'application/octet-stream', 'content-length': data.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return res.end(data);
  }
  if (await mediaRoutes.handlePublic(req, res, pathname)) return;
  if (await mcpHttpRoutes.handle(req, res, pathname)) return;
  if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'Unauthorized' });

  try {
    if (await mediaRoutes.handleAuth(req, res, pathname)) return;
    if (await projectRoutes.handle(req, res, pathname, parsedUrl)) return;
    if (await craftRoutes.handle(req, res, pathname, parsedUrl)) return;
    if (await platformRoutes.handle(req, res, pathname, parsedUrl)) return;
    if (await phase7Routes.handle(req, res, pathname, parsedUrl)) return;
    if (await renderJobsRoutes.handle(req, res, pathname, parsedUrl)) return;
    if (await productionRunRoutes.handle(req, res, pathname, parsedUrl)) return;
    if (await mcpEcosystemRoutes.handle(req, res, pathname, parsedUrl)) return;
    if (await settingsRoutes.handle(req, res, pathname, parsedUrl)) return;
    if (await chatRoutes.handle(req, res, pathname)) return;
    if (await voiceRoutes.handle(req, res, pathname, parsedUrl)) return;
    return send(res, 404, { error: 'Not found' });
  } catch (error) {
    if (res.headersSent) { if (!res.writableEnded) res.end(); return; }
    return send(res, errorStatus(error), { error: error?.message || 'Internal error' });
  }
});

let fallbackTried = false;
const allowPortFallback = process.env.MOTION_STUDIO_PORT_FALLBACK === '1' && requestedPort !== 0;
server.on('error', err => {
  if (err?.code === 'EADDRINUSE' && allowPortFallback && !fallbackTried) { fallbackTried = true; server.listen(0, host); return; }
  console.error(err?.message || err);
  process.exit(1);
});
server.once('close', () => { craftBroker.closeAll().catch(() => {}); import('../../../packages/orchestrator/src/mcp-hub.mjs').then(m => m.closeAllMcpClients()).catch(() => {}); try { opLog.close(); } catch {} });
server.listen(requestedPort, host, () => {
  const addr = server.address();
  actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  void productionRunRoutes.reconcileOnStartup();
  console.log(`Motion Studio local runtime listening on http://${host}:${actualPort}`);
});
