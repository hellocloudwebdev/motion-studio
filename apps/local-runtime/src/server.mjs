import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { validateProject, routeScenes, runProjectQA } from '../../../packages/core/src/index.mjs';
import { createSecretStore } from '../../../packages/orchestrator/src/secret-store.mjs';
import { deleteProviderSecret, getProviderSummary, saveProviderSettings } from '../../../packages/orchestrator/src/provider-config.mjs';
import { renderProvidersUiHtml } from './providers-ui.mjs';
const host = '127.0.0.1';
const port = Number(process.env.MOTION_STUDIO_PORT || 47831);
const configDir = process.env.MOTION_STUDIO_CONFIG_DIR || undefined;
const secretStore = createSecretStore(configDir ? { vaultDir: configDir } : undefined);
const token = process.env.MOTION_STUDIO_TOKEN || await secretStore.getSecret('MOTION_STUDIO_TOKEN');
const maxBody = 2 * 1024 * 1024;
const SETTINGS_HTML = renderProvidersUiHtml();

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
const server = createServer(async (req, res) => {
  let parsedUrl;
  try { parsedUrl = new URL(req.url || '/', 'http://' + host + ':' + port); }
  catch { return send(res, 400, { error: 'Invalid request URL.' }); }
  const pathname = parsedUrl.pathname;
  if (req.method === 'GET' && pathname === '/health') return send(res, 200, { ok: true, service: 'motion-studio-local-runtime' });
  if (req.method === 'GET' && (pathname === '/' || pathname === '/settings')) return sendHtml(res, 200, SETTINGS_HTML);
  if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'Unauthorized' });
  try {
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
