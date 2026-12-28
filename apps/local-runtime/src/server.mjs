import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProject, routeScenes, runProjectQA } from '../../../packages/core/src/index.mjs';
import { createSecretStore } from '../../../packages/orchestrator/src/secret-store.mjs';
import { deleteProviderSecret, getProviderSummary, resolveProviderSlotRuntime, saveProviderSettings } from '../../../packages/orchestrator/src/provider-config.mjs';
import { addCustomModel, downloadModel, listModels, removeModel } from '../../../packages/orchestrator/src/model-catalog.mjs';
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
import { resolveCraftCommand } from '../../../packages/craft-mcp-client/src/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PUBLIC_DIR = path.resolve(HERE, '../public');
const TEMPLATES_ROOT = path.join(REPO_ROOT, 'templates');
const SKILLS_ROOT = path.join(REPO_ROOT, 'skills');
const PROJECTS_ROOT = path.resolve(process.env.MOTION_STUDIO_PROJECTS_DIR || path.join(REPO_ROOT, 'projects'));

const host = '127.0.0.1';
const rawPort = process.env.MOTION_STUDIO_PORT;
const requestedPort = rawPort === undefined || rawPort === '' ? 47831 : Number(rawPort);
const configDir = process.env.MOTION_STUDIO_CONFIG_DIR || undefined;
const modelsDir = process.env.MOTION_STUDIO_MODELS_DIR || undefined;
const sessionsDir = process.env.MOTION_STUDIO_SESSIONS_DIR || undefined;
const secretStore = createSecretStore(configDir ? { vaultDir: configDir } : undefined);
const token = process.env.MOTION_STUDIO_TOKEN || await secretStore.getSecret('MOTION_STUDIO_TOKEN');
const mediaCookieName = 'ms_media_sess';
const mediaCookieSecret = randomBytes(32).toString('hex');
const maxBody = 2 * 1024 * 1024;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,79}$/;
const activeTurnControllers = new Map();
let cachedConfiguredSlots = null;
const cacheConfiguredSlots = summary => {
  cachedConfiguredSlots = {
    at: Date.now(),
    slots: summary.slots.map(s => ({ id: s.id, provider: s.provider, hasKey: Boolean(s.hasApiKey || s.hasAuthToken) }))
  };
  return cachedConfiguredSlots.slots;
};
const invalidateConfiguredSlots = () => { cachedConfiguredSlots = null; };

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.fcpxml': 'application/xml; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8'
};

const MEDIA_ALLOWED_EXT = new Set(['.mp4', '.webm', '.mov', '.png', '.jpg', '.jpeg', '.webp', '.wav', '.mp3', '.m4a', '.srt', '.vtt', '.json', '.fcpxml', '.xml']);

const VIEW_ROUTES = {
  '/': 'studio',
  '/studio': 'studio',
  '/chat': 'studio',
  '/projects': 'projects',
  '/workbench': 'workbench',
  '/settings': 'settings',
  '/providers': 'settings',
  '/models': 'models'
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

if (!Number.isInteger(requestedPort) || (requestedPort !== 0 && (requestedPort < 1024 || requestedPort > 65535))) {
  throw new Error('MOTION_STUDIO_PORT must be 0 or an integer between 1024 and 65535.');
}
if (typeof token !== 'string' || Buffer.byteLength(token) < 32) {
  throw new Error('MOTION_STUDIO_TOKEN must be set to a random secret of at least 32 bytes.');
}

function safeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function authorized(header) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  return safeEqualStr(header.slice(7), token);
}

function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

function mediaAuthorized(req) {
  if (authorized(req.headers.authorization)) return true;
  const cookies = parseCookies(req.headers.cookie);
  return safeEqualStr(cookies[mediaCookieName] || '', mediaCookieSecret);
}

function send(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(html),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'content-security-policy': CSP
  });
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

function runFixedNodeOrBinary(command, args, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', c => { stdout = (stdout + c).slice(-400_000); });
    child.stderr.on('data', c => { stderr = (stderr + c).slice(-40_000); });
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(path.basename(command) + ' failed (' + code + '): ' + (stderr || stdout).slice(-400)));
    });
  });
}

async function runDoctorCheck() {
  const doctorScript = path.join(REPO_ROOT, 'scripts', 'doctor.mjs');
  const raw = await runFixedNodeOrBinary(process.execPath, [doctorScript], 30_000);
  return JSON.parse(raw);
}

async function listSkillNames() {
  const entries = await readdir(SKILLS_ROOT, { withFileTypes: true }).catch(() => []);
  return entries.filter(e => e.isDirectory()).map(e => e.name).sort();
}

async function listTemplates() {
  const entries = await readdir(TEMPLATES_ROOT, { withFileTypes: true }).catch(() => []);
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const pFile = path.join(TEMPLATES_ROOT, entry.name, 'project.json');
      const proj = JSON.parse(await readFile(pFile, 'utf8'));
      const fps = proj?.project?.frameRate;
      const frames = Number(proj?.project?.totalDurationFrames) || 0;
      const canvas = proj?.project?.canvas || {};
      items.push({
        id: entry.name,
        name: proj?.project?.name || entry.name,
        width: canvas.width || 1920,
        height: canvas.height || 1080,
        sceneCount: Array.isArray(proj?.scenes) ? proj.scenes.length : 0,
        totalDurationFrames: frames,
        durationSeconds: fps?.numerator > 0 && fps?.denominator > 0 ? frames * fps.denominator / fps.numerator : null
      });
    } catch {}
  }
  return items.sort((a, b) => a.id.localeCompare(b.id));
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
      const firstScene = Array.isArray(proj?.scenes) ? proj.scenes[0] : null;
      const firstTextLayer = Array.isArray(firstScene?.layers) ? firstScene.layers.find(l => l?.kind === 'text' && (l?.content?.text || typeof l?.content === 'string')) : null;
      const firstText = firstTextLayer ? (typeof firstTextLayer.content === 'string' ? firstTextLayer.content : firstTextLayer.content?.text || '') : '';
      items.push({
        id: entry.name,
        name: proj?.project?.name || entry.name,
        width: proj?.project?.canvas?.width || 1920,
        height: proj?.project?.canvas?.height || 1080,
        sceneCount: Array.isArray(proj?.scenes) ? proj.scenes.length : 0,
        totalDurationFrames: frames,
        durationSeconds,
        deliveryStatus,
        brandColors: proj?.brand?.colors || null,
        previewTitle: String(firstText || firstScene?.name || proj?.project?.name || entry.name).slice(0, 64),
        engines: [...new Set((proj?.scenes || []).flatMap(s => (s.layers || []).map(l => l?.engineHint).filter(Boolean)))]
      });
    } catch {}
  }
  return items.sort((a, b) => a.id.localeCompare(b.id));
}

async function resolveProjectRoot(id) {
  if (!PROJECT_ID_PATTERN.test(id)) throw new Error('Invalid project id.');
  const realRoot = await realpath(PROJECTS_ROOT);
  const candidate = await realpath(path.join(PROJECTS_ROOT, id));
  const rel = path.relative(realRoot, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Project path escaped projects directory.');
  return candidate;
}

async function loadContainedProject(id) {
  const projDir = await resolveProjectRoot(id);
  const projFile = await realpath(path.join(projDir, 'project.json'));
  const rel = path.relative(projDir, projFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Project file escaped project directory.');
  return JSON.parse(await readFile(projFile, 'utf8'));
}

async function listProjectArtifacts(id) {
  const projDir = await resolveProjectRoot(id);
  const collect = async (subRel, depth = 0) => {
    const abs = path.join(projDir, subRel);
    const entries = await readdir(abs, { withFileTypes: true }).catch(() => []);
    const out = [];
    for (const entry of entries) {
      const nextRel = path.posix.join(subRel, entry.name);
      if (entry.isDirectory() && depth < 3) {
        out.push(...(await collect(nextRel, depth + 1)));
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!MEDIA_ALLOWED_EXT.has(ext)) continue;
        const info = await stat(path.join(abs, entry.name)).catch(() => null);
        if (!info) continue;
        out.push({
          relPath: nextRel,
          name: entry.name,
          ext,
          kind: ['.mp4', '.webm', '.mov'].includes(ext) ? 'video'
            : ['.wav', '.mp3', '.m4a'].includes(ext) ? 'audio'
            : ['.png', '.jpg', '.jpeg', '.webp'].includes(ext) ? 'image'
            : ['.fcpxml', '.xml'].includes(ext) ? 'interchange'
            : ['.srt', '.vtt'].includes(ext) ? 'captions'
            : 'data',
          sizeBytes: info.size,
          mtime: info.mtime.toISOString(),
          url: '/api/projects/' + encodeURIComponent(id) + '/media/' + nextRel.split('/').map(encodeURIComponent).join('/')
        });
      }
    }
    return out;
  };
  const deliverables = await collect('deliverables');
  const renders = await collect('renders');
  const all = [...deliverables, ...renders].sort((a, b) => b.mtime.localeCompare(a.mtime));
  return { projectId: id, artifacts: all };
}

async function streamContainedMedia(req, res, projectId, rawRelPath) {
  const projDir = await resolveProjectRoot(projectId);
  const decodedRel = rawRelPath.split('/').map(seg => {
    try { return decodeURIComponent(seg); } catch { return ''; }
  }).join('/');
  if (!decodedRel || decodedRel.includes('\0') || decodedRel.includes('..') || path.isAbsolute(decodedRel)) {
    return send(res, 400, { error: 'Invalid media path.' });
  }
  const abs = await realpath(path.join(projDir, decodedRel)).catch(() => null);
  if (!abs) return send(res, 404, { error: 'Media file not found.' });
  const rel = path.relative(projDir, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return send(res, 403, { error: 'Media path escaped project.' });
  const ext = path.extname(abs).toLowerCase();
  if (!MEDIA_ALLOWED_EXT.has(ext)) return send(res, 403, { error: 'Unsupported media file type.' });

  const info = await stat(abs);
  if (!info.isFile()) return send(res, 404, { error: 'Not a file.' });
  const contentType = MIME_BY_EXT[ext] || 'application/octet-stream';
  const total = info.size;
  const range = req.headers.range;

  if (range && typeof range === 'string') {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { 'content-range': 'bytes */' + total });
      return res.end();
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
      res.writeHead(416, { 'content-range': 'bytes */' + total });
      return res.end();
    }
    res.writeHead(206, {
      'content-type': contentType,
      'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${total}`,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    });
    createReadStream(abs, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'content-type': contentType,
    'content-length': total,
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  createReadStream(abs).pipe(res);
}

function buildStarterProject({ id, name, width = 1920, height = 1080, fpsNum = 30, fpsDen = 1, durationFrames = 300 }) {
  return {
    schemaVersion: '1.0.0',
    project: {
      id,
      name: name || id,
      objective: 'New Motion Studio production created in desktop app.',
      canvas: { width, height, aspectRatio: `${width}:${height}` },
      frameRate: { numerator: fpsNum, denominator: fpsDen },
      totalDurationFrames: durationFrames,
      colorSpace: 'sRGB',
      revision: 1
    },
    creative: {
      concept: '',
      audience: '',
      message: ''
    },
    brand: {
      name: name || id,
      colors: { primary: '#38bdf8', background: '#0b0e12', text: '#eef2f6' },
      fonts: { heading: 'Inter', body: 'Inter' }
    },
    assets: [],
    scenes: [
      {
        id: 'scene-01-open',
        name: 'Opening Title',
        intent: 'Introduce the core message clearly.',
        startFrame: 0,
        durationFrames: Math.min(150, durationFrames),
        layers: [
          {
            id: 'layer-title',
            kind: 'text',
            content: { text: name || 'Motion Studio' },
            engineHint: 'hyperframes',
            startFrame: 0,
            durationFrames: Math.min(150, durationFrames)
          }
        ]
      }
    ],
    delivery: {
      profiles: [{ id: 'master', width, height, codec: 'h264', container: 'mp4', alpha: false, audioRequired: false }]
    },
    qa: { defects: [], repairHistory: [], approvals: [] }
  };
}

let actualPort = requestedPort;
const server = createServer(async (req, res) => {
  let parsedUrl;
  try { parsedUrl = new URL(req.url || '/', 'http://' + host + ':' + (actualPort || 47831)); }
  catch { return send(res, 400, { error: 'Invalid request URL.' }); }
  const pathname = parsedUrl.pathname;

  if (req.method === 'GET' && pathname === '/health') {
    return send(res, 200, { ok: true, service: 'motion-studio-local-runtime', port: actualPort });
  }

  // Static UI assets (strict allowlist)
  if (req.method === 'GET' && VIEW_ROUTES[pathname]) {
    const template = await readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    const html = template.replace('__INITIAL_VIEW__', VIEW_ROUTES[pathname]);
    return sendHtml(res, 200, html);
  }
  if (req.method === 'GET' && (pathname === '/app.js' || pathname === '/styles.css' || pathname === '/favicon.svg')) {
    const fileName = pathname.slice(1);
    const full = path.join(PUBLIC_DIR, fileName);
    const data = await readFile(full).catch(() => null);
    if (!data) return send(res, 404, { error: 'Asset not found.' });
    const ext = path.extname(fileName).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME_BY_EXT[ext] || 'application/octet-stream',
      'content-length': data.length,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    });
    return res.end(data);
  }

  // Range-capable media streaming (accepts Bearer OR HttpOnly ephemeral cookie)
  const mediaMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/media\/(.+)$/.exec(pathname);
  if (req.method === 'GET' && mediaMatch) {
    if (!mediaAuthorized(req)) return send(res, 401, { error: 'Unauthorized' });
    try { return await streamContainedMedia(req, res, mediaMatch[1], mediaMatch[2]); }
    catch (err) { return send(res, 400, { error: err.message }); }
  }

  if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'Unauthorized' });

  try {
    const modelOpts = { ...(configDir ? { configDir } : {}), ...(modelsDir ? { modelsDir } : {}) };
    const sessOpts = sessionsDir ? { sessionsDir } : {};
    const providerOpts = { ...(configDir ? { configDir } : {}), env: process.env, secretStore };

    if (req.method === 'POST' && pathname === '/api/auth/media-cookie') {
      return send(res, 200, { ok: true }, {
        'set-cookie': `${mediaCookieName}=${mediaCookieSecret}; HttpOnly; SameSite=Strict; Path=/api/`
      });
    }

    if (req.method === 'GET' && pathname === '/api/overview') {
      const version = (await readFile(path.join(REPO_ROOT, 'VERSION'), 'utf8').catch(() => '1.0.0-alpha.1')).trim();
      return send(res, 200, {
        version,
        platform: process.platform + '/' + process.arch,
        node: process.version,
        projects: await listProjectsSummary()
      });
    }

    if (req.method === 'GET' && pathname === '/api/doctor') {
      return send(res, 200, await runDoctorCheck());
    }

    if (req.method === 'GET' && pathname === '/api/templates') {
      return send(res, 200, { templates: await listTemplates() });
    }

    if (req.method === 'POST' && pathname === '/api/projects') {
      const body = await readJson(req);
      const id = String(body.id || '').trim();
      if (!PROJECT_ID_PATTERN.test(id)) throw new Error('Project ID must match /^[a-zA-Z0-9_-]{1,80}$/.');
      await mkdir(PROJECTS_ROOT, { recursive: true });
      const targetDir = path.join(PROJECTS_ROOT, id);
      const rel = path.relative(PROJECTS_ROOT, path.resolve(targetDir));
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Project path escaped projects directory.');
      const exists = await access(path.join(targetDir, 'project.json')).then(() => true, () => false);
      if (exists) return send(res, 409, { error: 'Project "' + id + '" already exists.' });

      let project;
      if (body.templateId && body.templateId !== 'blank') {
        const tmplId = String(body.templateId).trim();
        if (!PROJECT_ID_PATTERN.test(tmplId)) throw new Error('Invalid templateId.');
        const tmplRaw = await readFile(path.join(TEMPLATES_ROOT, tmplId, 'project.json'), 'utf8');
        project = JSON.parse(tmplRaw);
        project.project = { ...(project.project || {}), id, name: String(body.name || project.project?.name || id).trim() };
      } else {
        project = buildStarterProject({
          id,
          name: String(body.name || id).trim(),
          width: Number(body.width) || 1920,
          height: Number(body.height) || 1080,
          durationFrames: Number(body.durationFrames) || 300
        });
      }
      const validation = validateProject(project);
      await mkdir(targetDir, { recursive: true });
      await writeFile(path.join(targetDir, 'project.json'), JSON.stringify(project, null, 2) + '\n', 'utf8');
      return send(res, 201, { id, project, validation });
    }

    const projMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})$/.exec(pathname);
    if (projMatch && req.method === 'GET') {
      return send(res, 200, { id: projMatch[1], project: await loadContainedProject(projMatch[1]) });
    }
    if (projMatch && req.method === 'PUT') {
      const id = projMatch[1];
      const body = await readJson(req);
      const projDir = await resolveProjectRoot(id);
      const project = body.project;
      const validation = validateProject(project);
      if (!validation.valid) return send(res, 422, { saved: false, validation });
      await writeFile(path.join(projDir, 'project.json'), JSON.stringify(project, null, 2) + '\n', 'utf8');
      return send(res, 200, { saved: true, id, validation });
    }

    const artMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/artifacts$/.exec(pathname);
    if (artMatch && req.method === 'GET') {
      return send(res, 200, await listProjectArtifacts(artMatch[1]));
    }

    if (req.method === 'GET' && pathname === '/api/providers') {
      const summary = await getProviderSummary(providerOpts);
      cacheConfiguredSlots(summary);
      return send(res, 200, summary);
    }
    if (req.method === 'PUT' && pathname === '/api/providers') {
      const body = await readJson(req);
      const saved = await saveProviderSettings(body, providerOpts);
      invalidateConfiguredSlots();
      return send(res, 200, saved);
    }
    const testMatch = /^\/api\/providers\/([a-z0-9-]+)\/test$/.exec(pathname);
    if (req.method === 'POST' && testMatch) {
      const slotId = testMatch[1];
      const cfg = await resolveProviderSlotRuntime(slotId, providerOpts);
      if (slotId === 'llm') {
        const resModels = await listProviderModels({
          provider: cfg.provider,
          baseUrl: cfg.baseUrl,
          authMode: cfg.authMode,
          apiKey: cfg.apiKey,
          authToken: cfg.authToken
        });
        return send(res, 200, { ok: true, slot: slotId, provider: cfg.provider, modelCount: resModels.models.length, endpoint: resModels.endpoint });
      }
      return send(res, 200, {
        ok: true,
        slot: slotId,
        provider: cfg.provider,
        enabled: cfg.enabled,
        baseUrl: cfg.baseUrl || null,
        hasCredentials: Boolean(cfg.apiKey || cfg.authToken),
        note: 'Config validated without incurring provider spend.'
      });
    }
    const deleteMatch = /^\/api\/providers\/([a-z0-9-]+)\/secret$/.exec(pathname);
    if (req.method === 'DELETE' && deleteMatch) {
      const kind = parsedUrl.searchParams.get('kind') || 'all';
      const deleted = await deleteProviderSecret(deleteMatch[1], kind, providerOpts);
      invalidateConfiguredSlots();
      return send(res, 200, deleted);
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
          return { stdout: await runFixedNodeOrBinary(fc, ['exec', 'tts.downloadVoices'], 600_000) };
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

    // ---- Motion Studio Agent Harness API ----
    if (req.method === 'GET' && pathname === '/api/chat/commands') {
      return send(res, 200, { commands: SLASH_COMMANDS });
    }
    if (req.method === 'GET' && pathname === '/api/chat/skills') {
      return send(res, 200, { skills: await listSkillNames() });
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
        return send(res, 200, { provider: llmSlot.provider, activeModel: llmSlot.model, models: merged });
      } catch (err) {
        return send(res, 200, { provider: llmSlot.provider, activeModel: llmSlot.model, models: fallback, warning: err.message });
      }
    }
    if (req.method === 'GET' && pathname === '/api/chat/sessions') {
      return send(res, 200, { sessions: await listSessions(sessOpts) });
    }
    if (req.method === 'POST' && pathname === '/api/chat/sessions') {
      const body = await readJson(req);
      const llmSlot = await resolveProviderSlotRuntime('llm', providerOpts);
      const session = await createSession({
        title: body.title,
        mode: body.mode,
        permissionMode: body.permissionMode,
        projectId: body.projectId,
        provider: body.provider || llmSlot.provider,
        model: body.model || llmSlot.model,
        ...sessOpts
      });
      return send(res, 201, { session });
    }
    const sessMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})$/.exec(pathname);
    if (sessMatch && req.method === 'GET') {
      return send(res, 200, { session: await loadSession(sessMatch[1], sessOpts) });
    }
    if (sessMatch && req.method === 'PATCH') {
      const body = await readJson(req);
      const session = await loadSession(sessMatch[1], sessOpts);
      if (typeof body.title === 'string' && body.title.trim()) session.title = body.title.trim().slice(0, 120);
      if (body.mode === 'plan' || body.mode === 'build') session.mode = body.mode;
      if (body.permissionMode === 'ask' || body.permissionMode === 'allow-workspace') session.permissionMode = body.permissionMode;
      if (body.projectId !== undefined) session.projectId = body.projectId || null;
      if (body.provider !== undefined) session.provider = body.provider || null;
      if (body.model !== undefined) session.model = body.model || null;
      return send(res, 200, { session: await saveSession(session, sessOpts) });
    }
    if (sessMatch && req.method === 'DELETE') {
      return send(res, 200, await deleteSession(sessMatch[1], sessOpts));
    }
    const forkMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/fork$/.exec(pathname);
    if (forkMatch && req.method === 'POST') {
      const body = await readJson(req).catch(() => ({}));
      return send(res, 201, { session: await forkSession(forkMatch[1], { title: body.title || null, ...sessOpts }) });
    }
    const compactMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/compact$/.exec(pathname);
    if (compactMatch && req.method === 'POST') {
      const session = await loadSession(compactMatch[1], sessOpts);
      const before = session.messages.length;
      session.messages = compactSessionMessages(session.messages, 16);
      await saveSession(session, sessOpts);
      return send(res, 200, { session, before, after: session.messages.length });
    }
    const steerMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})\/steer$/.exec(pathname);
    if (steerMatch && req.method === 'POST') {
      const body = await readJson(req);
      return send(res, 200, await enqueueInbox(steerMatch[1], { text: body.text, delivery: body.delivery || 'steer', ...sessOpts }));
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

      const wantsStream = String(req.headers.accept || '').includes('application/x-ndjson');
      if (wantsStream) {
        res.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-accel-buffering': 'no',
          'connection': 'keep-alive'
        });
        res.flushHeaders?.();
        res.write(JSON.stringify({ type: 'turn_ack', sessionId, startedAt: Date.now() }) + '\n');
      }

      let ctrl = null;
      try {
        const llmSlot = await resolveProviderSlotRuntime('llm', providerOpts);
        if (!cachedConfiguredSlots || Date.now() - cachedConfiguredSlots.at > 60_000) {
          cacheConfiguredSlots(await getProviderSummary(providerOpts));
        }
        const configuredSlots = cachedConfiguredSlots.slots;
        const tools = createMotionStudioTools({
          projectsRoot: PROJECTS_ROOT,
          configDir,
          modelsDir,
          env: process.env,
          secretStore,
          doctorRunner: runDoctorCheck
        });
        const skillNames = await listSkillNames();
        ctrl = new AbortController();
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

        if (wantsStream) {
          const result = await runAgentTurn({
            session,
            ...(action === 'approve' ? { approvalDecision: body } : { userMessage: body.message }),
            llmConfig,
            tools,
            configuredSlots,
            skillNames,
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
          skillNames,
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
        if (ctrl && activeTurnControllers.get(sessionId) === ctrl) activeTurnControllers.delete(sessionId);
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
  } catch (error) {
    return send(res, 400, { error: error.message });
  }
});

server.listen(requestedPort, host, () => {
  const addr = server.address();
  actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  console.log('Motion Studio local runtime listening on http://' + host + ':' + actualPort);
});
