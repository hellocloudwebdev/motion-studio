import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { validateProject, routeScenes, runProjectQA } from '../../../packages/core/src/index.mjs';
import { createSecretStore } from '../../../packages/orchestrator/src/secret-store.mjs';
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
import { createMotionStudioMcpServer } from '../../../servers/mcp-server/src/register-tools.mjs';
import {
  SLASH_COMMANDS,
  compactSessionMessages,
  createMotionStudioTools,
  createSession,
  createSkill,
  deleteSession,
  deleteSkill,
  enqueueInbox,
  forkSession,
  getSkill,
  listProviderModels,
  listSessions,
  listSkills,
  loadSession,
  runAgentTurn,
  saveSession,
  updateSkill
} from '../../../packages/agent-harness/src/index.mjs';
import { resolveCraftCommand } from '../../../packages/craft-mcp-client/src/index.mjs';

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
const modelsDir = process.env.MOTION_STUDIO_MODELS_DIR || undefined;
const sessionsDir = process.env.MOTION_STUDIO_SESSIONS_DIR || undefined;
const secretStore = createSecretStore(configDir ? { vaultDir: configDir } : undefined);
const token = process.env.MOTION_STUDIO_TOKEN || await secretStore.getSecret('MOTION_STUDIO_TOKEN');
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

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const BRAND_COLOR_KEYS = ['background', 'surface', 'accent', 'ink', 'muted', 'text', 'primary'];
const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

function sanitizeBrandColors(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const key of BRAND_COLOR_KEYS) {
    const value = raw[key];
    if (typeof value === 'string' && HEX_COLOR_PATTERN.test(value.trim())) out[key] = value.trim();
  }
  return Object.keys(out).length ? out : null;
}

async function writeFileAtomic(target, content, options) {
  const tmp = target + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8);
  try {
    await writeFile(tmp, content, options);
    await rename(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

function errorStatus(error) {
  if (Number.isInteger(error?.status)) return error.status;
  if (error?.code === 'ENOENT') return 404;
  if (typeof error?.code === 'string' && /^E[A-Z0-9]+$/.test(error.code)) return 500;
  return 400;
}

async function validateProjectRef(projectId) {
  if (projectId === null || projectId === undefined || projectId === '') return null;
  if (typeof projectId !== 'string' || !PROJECT_ID_PATTERN.test(projectId)) {
    throw new HttpError(400, 'Invalid projectId.');
  }
  await resolveProjectRoot(projectId).catch(() => {
    throw new HttpError(400, 'Unknown projectId: ' + projectId);
  });
  return projectId;
}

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

// External agents holding MCP_ACCESS_TOKEN can ONLY call /mcp (never /api/* admin or secret routes).
function mcpAuthorized(header) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const presented = header.slice(7);
  if (safeEqualStr(presented, token)) return true;
  return typeof mcpAccessToken === 'string' && mcpAccessToken.length >= 32 && safeEqualStr(presented, mcpAccessToken);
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

function readJson(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBody) {
      req.resume();
      reject(new HttpError(413, 'Request body exceeds 2 MB limit.'));
      return;
    }
    let total = 0;
    let settled = false;
    const chunks = [];
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
      fn(value);
    };
    const onData = chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBody) {
        req.resume();
        finish(reject, new HttpError(413, 'Request body exceeds 2 MB limit.'));
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (!body.trim()) return finish(resolve, {});
      try {
        finish(resolve, JSON.parse(body));
      } catch {
        finish(reject, new HttpError(400, 'Request body must be valid JSON.'));
      }
    };
    const onError = err => finish(reject, err);
    const onAborted = () => finish(reject, new HttpError(400, 'Request aborted.'));
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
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
        brandColors: sanitizeBrandColors(proj?.brand?.colors),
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

function parseSingleRange(header, total) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || total <= 0) return null;
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || total <= 0) return null;
  const end = rawEnd ? Math.min(total - 1, Number(rawEnd)) : total - 1;
  if (!Number.isSafeInteger(end) || start > end || start >= total) return null;
  return { start, end };
}

function streamFileToResponse(res, abs, options) {
  const stream = createReadStream(abs, options);
  let settled = false;
  const cleanup = () => {
    if (settled) return;
    settled = true;
    res.removeListener('close', onClientClose);
  };
  const onClientClose = () => {
    if (!res.writableEnded && !stream.destroyed) stream.destroy();
    cleanup();
  };
  res.once('close', onClientClose);
  stream.once('close', cleanup);
  stream.once('error', () => {
    cleanup();
    if (!res.headersSent) send(res, 404, { error: 'Media file not available.' });
    else if (!res.destroyed) res.destroy();
  });
  stream.pipe(res);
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
    const parsedRange = parseSingleRange(range, total);
    if (!parsedRange) {
      res.writeHead(416, { 'content-range': 'bytes */' + total });
      return res.end();
    }
    const { start, end } = parsedRange;
    res.writeHead(206, {
      'content-type': contentType,
      'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${total}`,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    });
    streamFileToResponse(res, abs, { start, end });
    return;
  }

  res.writeHead(200, {
    'content-type': contentType,
    'content-length': total,
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  streamFileToResponse(res, abs);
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
      concept: 'A short opening title sequence for ' + (name || id) + '.',
      audience: 'General audience.',
      message: 'Introduce the core idea clearly.'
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
            typography: { family: 'Inter', sizePx: 96, weight: 700 },
            engineHint: 'hyperframes',
            startFrame: 0,
            durationFrames: Math.min(150, durationFrames)
          }
        ]
      }
    ],
    delivery: {
      primaryTargetId: 'master',
      targets: [{
        id: 'master',
        format: 'mp4',
        width,
        height,
        frameRate: { numerator: fpsNum, denominator: fpsDen },
        videoCodec: 'libx264',
        audioCodec: 'aac',
        colorSpace: 'sRGB',
        alpha: false,
        audioRequired: false
      }]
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

  // ---- Stateless Streamable HTTP MCP Endpoint (accepts scoped MCP_ACCESS_TOKEN or admin token) ----
  if (pathname === '/mcp') {
    if (!mcpAuthorized(req.headers.authorization)) return send(res, 401, { error: 'Unauthorized' });
    if (req.method !== 'POST') {
      return send(res, 405, {
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed in stateless HTTP MCP mode.' },
        id: null
      }, { allow: 'POST' });
    }
    try {
      const body = await readJson(req);
      const mcpServer = createMotionStudioMcpServer({
        projectsRoot: PROJECTS_ROOT,
        skillsRoot: SKILLS_ROOT,
        configDir,
        repoRoot: REPO_ROOT
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const cleanup = () => {
        transport.close().catch(() => {});
        mcpServer.close().catch(() => {});
      };
      res.once('close', cleanup);
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    } catch (error) {
      if (res.headersSent) { if (!res.writableEnded) res.end(); return; }
      return send(res, errorStatus(error), { error: error?.message || 'MCP request failed.' });
    }
  }

  if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'Unauthorized' });

  try {
    const modelOpts = { ...(configDir ? { configDir } : {}), ...(modelsDir ? { modelsDir } : {}) };
    const sessOpts = sessionsDir ? { sessionsDir } : {};
    const providerOpts = { ...(configDir ? { configDir } : {}), env: process.env, secretStore };
    const runtimeBaseUrl = 'http://' + host + ':' + actualPort;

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
      await writeFileAtomic(path.join(targetDir, 'project.json'), JSON.stringify(project, null, 2) + '\n', 'utf8');
      return send(res, 201, { id, project, validation });
    }

    const projMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})$/.exec(pathname);
    if (projMatch && req.method === 'GET') {
      return send(res, 200, { id: projMatch[1], project: await loadContainedProject(projMatch[1]) });
    }
    if (projMatch && req.method === 'PUT') {
      const id = projMatch[1];
      const body = await readJson(req);
      const project = body?.project;
      if (!project || typeof project !== 'object' || Array.isArray(project)) {
        return send(res, 400, { saved: false, error: 'Request body must include a project object.' });
      }
      if (project.project?.id !== id) {
        return send(res, 400, { saved: false, error: 'Project id mismatch: project.project.id must equal "' + id + '".' });
      }
      const projDir = await resolveProjectRoot(id);
      const projFile = path.join(projDir, 'project.json');
      let existingRaw = null;
      try {
        existingRaw = await readFile(projFile, 'utf8');
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      let currentRevision = null;
      if (existingRaw !== null) {
        try {
          const parsed = JSON.parse(existingRaw);
          if (Number.isInteger(parsed?.project?.revision)) currentRevision = parsed.project.revision;
        } catch {
          // Corrupt on-disk project: allow a validated overwrite and keep the raw backup.
        }
      }
      const expectedRevision = body.expectedRevision !== undefined ? body.expectedRevision : body.baseRevision;
      if (expectedRevision !== undefined && expectedRevision !== null) {
        if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
          return send(res, 400, { saved: false, error: 'expectedRevision must be a positive integer.' });
        }
        if (currentRevision !== null && expectedRevision !== currentRevision) {
          return send(res, 409, {
            saved: false,
            error: 'Revision conflict: project has changed on disk since it was loaded.',
            currentRevision,
            expectedRevision
          });
        }
      }
      const incomingRevision = Number.isInteger(project.project?.revision) ? project.project.revision : null;
      if (currentRevision !== null && incomingRevision !== null && incomingRevision < currentRevision) {
        return send(res, 409, {
          saved: false,
          error: 'Revision conflict: incoming revision is older than the on-disk project.',
          currentRevision,
          incomingRevision
        });
      }
      const validation = validateProject(project);
      if (!validation.valid) return send(res, 422, { saved: false, validation });
      const nextProject = structuredClone(project);
      nextProject.project = nextProject.project && typeof nextProject.project === 'object' && !Array.isArray(nextProject.project) ? nextProject.project : {};
      // Guarantee monotonic revisions so two clients sharing the same expectedRevision cannot silently overwrite each other.
      const nextRevision = currentRevision !== null
        ? (incomingRevision !== null && incomingRevision > currentRevision ? incomingRevision : currentRevision + 1)
        : Math.max(1, incomingRevision ?? 1);
      nextProject.project.revision = nextRevision;
      if (existingRaw !== null) {
        await writeFileAtomic(projFile + '.bak', existingRaw, 'utf8');
      }
      await writeFileAtomic(projFile, JSON.stringify(nextProject, null, 2) + '\n', 'utf8');
      return send(res, 200, { saved: true, id, revision: nextRevision, validation });
    }
    if (projMatch && req.method === 'PATCH') {
      const id = projMatch[1];
      const body = await readJson(req);
      const projDir = await resolveProjectRoot(id);
      const projFile = path.join(projDir, 'project.json');
      const existingRaw = await readFile(projFile, 'utf8');
      const nextProject = JSON.parse(existingRaw);
      nextProject.project = nextProject.project && typeof nextProject.project === 'object' ? nextProject.project : { id };
      if (typeof body.name === 'string') {
        const trimmed = body.name.trim().slice(0, 160);
        if (!trimmed) throw new HttpError(400, 'Project name cannot be empty.');
        nextProject.project.name = trimmed;
      }
      if (typeof body.objective === 'string') nextProject.project.objective = body.objective.trim().slice(0, 1000);
      if (body.width !== undefined || body.height !== undefined) {
        const w = body.width !== undefined ? Number(body.width) : Number(nextProject.project.canvas?.width || 1920);
        const h = body.height !== undefined ? Number(body.height) : Number(nextProject.project.canvas?.height || 1080);
        if (!Number.isInteger(w) || w < 240 || w > 7680 || !Number.isInteger(h) || h < 240 || h > 7680) {
          throw new HttpError(400, 'Canvas dimensions must be integers between 240 and 7680.');
        }
        nextProject.project.canvas = { ...(nextProject.project.canvas || {}), width: w, height: h };
      }
      if (body.fps !== undefined) {
        const fps = Number(body.fps);
        const rate = [[23.976, 24000, 1001], [29.97, 30000, 1001], [59.94, 60000, 1001]].find(([d]) => Math.abs(fps - d) < 0.01);
        if (rate) nextProject.project.frameRate = { numerator: rate[1], denominator: rate[2] };
        else if ([24, 25, 30, 50, 60].includes(fps)) nextProject.project.frameRate = { numerator: fps, denominator: 1 };
        else throw new HttpError(400, 'fps must be one of 23.976, 24, 25, 29.97, 30, 50, 59.94, or 60.');
      }
      if (body.totalDurationFrames !== undefined) {
        const frames = Number(body.totalDurationFrames);
        if (!Number.isInteger(frames) || frames < 1 || frames > 216000) throw new HttpError(400, 'totalDurationFrames must be between 1 and 216000.');
        nextProject.project.totalDurationFrames = frames;
      }
      if (body.brandColors && typeof body.brandColors === 'object') {
        const cleanColors = sanitizeBrandColors(body.brandColors);
        if (cleanColors) nextProject.brand = { ...(nextProject.brand || {}), colors: { ...(nextProject.brand?.colors || {}), ...cleanColors } };
      }
      nextProject.project.revision = (Number.isInteger(nextProject.project.revision) ? nextProject.project.revision : 0) + 1;
      const validation = validateProject(nextProject);
      if (!validation.valid) return send(res, 422, { saved: false, validation });
      await writeFileAtomic(projFile + '.bak', existingRaw, 'utf8');
      await writeFileAtomic(projFile, JSON.stringify(nextProject, null, 2) + '\n', 'utf8');
      return send(res, 200, { saved: true, id, revision: nextProject.project.revision, project: nextProject, validation });
    }
    if (projMatch && req.method === 'DELETE') {
      const id = projMatch[1];
      const sessions = await listSessions(sessOpts).catch(() => []);
      if (sessions.some(s => s.projectId === id && activeTurnControllers.has(s.id))) {
        return send(res, 409, { error: 'Cannot delete project while an agent turn is running for it.' });
      }
      const projDir = await resolveProjectRoot(id);
      const realRoot = await realpath(PROJECTS_ROOT);
      const realTarget = await realpath(projDir);
      const rel = path.relative(realRoot, realTarget);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new HttpError(400, 'Resolved project path escaped projects directory.');
      await rm(realTarget, { recursive: true, force: true });
      return send(res, 200, { ok: true, id, deleted: true });
    }
    const dupMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/duplicate$/.exec(pathname);
    if (dupMatch && req.method === 'POST') {
      const srcId = dupMatch[1];
      const body = await readJson(req).catch(() => ({}));
      const newId = String(body.newId || (srcId + '-copy')).trim();
      if (!PROJECT_ID_PATTERN.test(newId)) throw new HttpError(400, 'newId must match /^[a-zA-Z0-9_-]{1,80}$/.');
      const src = await loadContainedProject(srcId);
      const destDir = path.join(PROJECTS_ROOT, newId);
      const rel = path.relative(PROJECTS_ROOT, path.resolve(destDir));
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new HttpError(400, 'Project path escaped projects directory.');
      const exists = await access(path.join(destDir, 'project.json')).then(() => true, () => false);
      if (exists) return send(res, 409, { error: 'Project "' + newId + '" already exists.' });
      const clone = structuredClone(src);
      clone.project = { ...(clone.project || {}), id: newId, name: String(body.name || ((clone.project?.name || srcId) + ' (Copy)')).trim().slice(0, 160), revision: 1 };
      clone.qa = { defects: [], repairHistory: [], approvals: [] };
      const validation = validateProject(clone);
      await mkdir(destDir, { recursive: true });
      await writeFileAtomic(path.join(destDir, 'project.json'), JSON.stringify(clone, null, 2) + '\n', 'utf8');
      return send(res, 201, { id: newId, project: clone, validation });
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
    const runProviderSlotTest = async (slotId, entryId = null) => {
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
    };

    const testMatch = /^\/api\/providers\/([a-z0-9-]+)\/test$/.exec(pathname);
    if (req.method === 'POST' && testMatch) {
      return send(res, 200, await runProviderSlotTest(testMatch[1]));
    }
    const deleteMatch = /^\/api\/providers\/([a-z0-9-]+)\/secret$/.exec(pathname);
    if (req.method === 'DELETE' && deleteMatch) {
      const kind = parsedUrl.searchParams.get('kind') || 'all';
      const deleted = await deleteProviderSecret(deleteMatch[1], kind, providerOpts);
      invalidateConfiguredSlots();
      return send(res, 200, deleted);
    }

    // ---- Multi-provider profiles per slot ----
    const discoverModelsForSlot = async (slotId, input = {}) => {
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
      // Never forward a stored vault secret to a different typed baseUrl or provider!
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
    };

    const slotModelsMatch = /^\/api\/providers\/([a-z0-9-]+)\/models$/.exec(pathname);
    if (slotModelsMatch && req.method === 'POST') {
      const body = await readJson(req).catch(() => ({}));
      return send(res, 200, await discoverModelsForSlot(slotModelsMatch[1], body));
    }
    const entryModelsMatch = /^\/api\/providers\/([a-z0-9-]+)\/entries\/([a-z0-9][a-z0-9_-]{0,39})\/models$/.exec(pathname);
    if (entryModelsMatch && req.method === 'GET') {
      return send(res, 200, await discoverModelsForSlot(entryModelsMatch[1], { entryId: entryModelsMatch[2] }));
    }

    const entriesRootMatch = /^\/api\/providers\/([a-z0-9-]+)\/entries$/.exec(pathname);
    if (entriesRootMatch && req.method === 'POST') {
      const body = await readJson(req);
      const saved = await saveProviderEntry(entriesRootMatch[1], body, providerOpts);
      invalidateConfiguredSlots();
      return send(res, 201, saved);
    }
    const entryMatch = /^\/api\/providers\/([a-z0-9-]+)\/entries\/([a-z0-9][a-z0-9_-]{0,39})$/.exec(pathname);
    if (entryMatch && req.method === 'PUT') {
      const body = await readJson(req);
      const saved = await saveProviderEntry(entryMatch[1], { ...body, id: entryMatch[2] }, providerOpts);
      invalidateConfiguredSlots();
      return send(res, 200, saved);
    }
    if (entryMatch && req.method === 'DELETE') {
      const saved = await deleteProviderEntry(entryMatch[1], entryMatch[2], providerOpts);
      invalidateConfiguredSlots();
      return send(res, 200, saved);
    }
    const entryActionMatch = /^\/api\/providers\/([a-z0-9-]+)\/entries\/([a-z0-9][a-z0-9_-]{0,39})\/(activate|test|secret)$/.exec(pathname);
    if (entryActionMatch) {
      const [, slotId, entryId, action] = entryActionMatch;
      if (action === 'activate' && req.method === 'POST') {
        const saved = await activateProviderEntry(slotId, entryId, providerOpts);
        invalidateConfiguredSlots();
        return send(res, 200, saved);
      }
      if (action === 'test' && req.method === 'POST') {
        return send(res, 200, await runProviderSlotTest(slotId, entryId));
      }
      if (action === 'secret' && req.method === 'DELETE') {
        const kind = parsedUrl.searchParams.get('kind') || 'all';
        const saved = await deleteProviderSecret(slotId, kind, { ...providerOpts, entryId });
        invalidateConfiguredSlots();
        return send(res, 200, saved);
      }
    }

    if (req.method === 'GET' && pathname === '/api/models') {
      return send(res, 200, await listModels(modelOpts));
    }
    if (req.method === 'GET' && pathname === '/api/settings/info') {
      const version = (await readFile(path.join(REPO_ROOT, 'VERSION'), 'utf8').catch(() => '1.0.0-alpha.1')).trim();
      const [skills, sessions, overviewProjects] = await Promise.all([
        listSkillNames().catch(() => []),
        listSessions(sessOpts).catch(() => []),
        listProjectsSummary().catch(() => [])
      ]);
      const resolvedConfigDir = path.resolve(configDir || path.join(os.homedir(), '.motion-studio-secrets'));
      const resolvedModelsDir = path.resolve(modelsDir || path.join(os.homedir(), '.motion-studio-models'));
      const resolvedSessionsDir = path.resolve(sessionsDir || path.join(os.homedir(), '.motion-studio-sessions'));
      return send(res, 200, {
        version,
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        host,
        port: actualPort,
        secretBackend: secretStore.backend || 'file',
        paths: {
          projectsRoot: PROJECTS_ROOT,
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
        mcpTokenPersisted,
        mcpServers: [{ id: 'motion-studio', transport: 'http', url: runtimeBaseUrl + '/mcp', authEnvVar: 'MOTION_STUDIO_MCP_TOKEN' }],
        mcpClients: buildClientMcpConfigs({ baseUrl: runtimeBaseUrl, authEnvVar: 'MOTION_STUDIO_MCP_TOKEN' }).clients
      });
    }

    // ---- Skills CRUD (skills/<id>/SKILL.md) ----
    if (req.method === 'GET' && pathname === '/api/skills') {
      return send(res, 200, { skills: await listSkills({ skillsRoot: SKILLS_ROOT }) });
    }
    if (req.method === 'POST' && pathname === '/api/skills') {
      const body = await readJson(req);
      const created = await createSkill(body, { skillsRoot: SKILLS_ROOT });
      return send(res, 201, { skill: created, skills: await listSkills({ skillsRoot: SKILLS_ROOT }) });
    }
    const skillMatch = /^\/api\/skills\/([a-z0-9][a-z0-9-]{1,63})$/.exec(pathname);
    if (skillMatch && req.method === 'GET') {
      return send(res, 200, { skill: await getSkill(skillMatch[1], { skillsRoot: SKILLS_ROOT }) });
    }
    if (skillMatch && req.method === 'PUT') {
      const body = await readJson(req);
      const updated = await updateSkill(skillMatch[1], body, { skillsRoot: SKILLS_ROOT });
      return send(res, 200, { skill: updated, skills: await listSkills({ skillsRoot: SKILLS_ROOT }) });
    }
    if (skillMatch && req.method === 'DELETE') {
      await deleteSkill(skillMatch[1], { skillsRoot: SKILLS_ROOT });
      return send(res, 200, { ok: true, id: skillMatch[1], skills: await listSkills({ skillsRoot: SKILLS_ROOT }) });
    }

    // ---- MCP Hub (EffectCraft, FilmCraft, and external agent/engine servers) ----
    const mcpOpts = { ...(configDir ? { configDir } : {}), repoRoot: REPO_ROOT, projectsRoot: PROJECTS_ROOT, env: process.env, secretStore };
    if (req.method === 'GET' && pathname === '/api/mcp/client-configs') {
      return send(res, 200, buildClientMcpConfigs({ baseUrl: runtimeBaseUrl, authEnvVar: 'MOTION_STUDIO_MCP_TOKEN' }));
    }
    if (req.method === 'POST' && pathname === '/api/mcp/token/reveal') {
      // Strictly requires desktop/admin MOTION_STUDIO_TOKEN (never accessible via MCP_ACCESS_TOKEN).
      return send(res, 200, { token: mcpAccessToken, envVar: 'MOTION_STUDIO_MCP_TOKEN', persisted: mcpTokenPersisted, secretBackend: secretStore.backend || 'file' });
    }
    if (req.method === 'POST' && pathname === '/api/mcp/token/rotate') {
      const next = randomBytes(32).toString('hex');
      const saved = await secretStore.setSecret(MCP_TOKEN_SECRET, next).then(() => true, () => false);
      mcpAccessToken = next;
      mcpTokenPersisted = saved;
      return send(res, 200, { ok: true, hasToken: true, persisted: mcpTokenPersisted, envVar: 'MOTION_STUDIO_MCP_TOKEN', secretBackend: secretStore.backend || 'file' });
    }
    if (req.method === 'GET' && pathname === '/api/mcp/servers') {
      return send(res, 200, await listMcpServers(mcpOpts));
    }
    if (req.method === 'POST' && pathname === '/api/mcp/servers') {
      const body = await readJson(req);
      const saved = await saveMcpServer(body, mcpOpts);
      return send(res, 201, { server: saved, ...(await listMcpServers(mcpOpts)) });
    }
    const mcpMatch = /^\/api\/mcp\/servers\/([a-z0-9][a-z0-9_-]{1,39})$/.exec(pathname);
    if (mcpMatch && req.method === 'PUT') {
      const body = await readJson(req);
      const saved = await saveMcpServer({ ...body, id: mcpMatch[1] }, mcpOpts);
      return send(res, 200, { server: saved, ...(await listMcpServers(mcpOpts)) });
    }
    if (mcpMatch && req.method === 'DELETE') {
      await deleteMcpServer(mcpMatch[1], mcpOpts);
      return send(res, 200, { ok: true, id: mcpMatch[1], ...(await listMcpServers(mcpOpts)) });
    }
    const mcpTestMatch = /^\/api\/mcp\/servers\/([a-z0-9][a-z0-9_-]{1,39})\/test$/.exec(pathname);
    if (mcpTestMatch && req.method === 'POST') {
      return send(res, 200, await probeMcpServer(mcpTestMatch[1], mcpOpts));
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
      return send(res, 201, { session });
    }
    const sessMatch = /^\/api\/chat\/sessions\/([a-zA-Z0-9_-]{4,80})$/.exec(pathname);
    if (sessMatch && req.method === 'GET') {
      return send(res, 200, { session: await loadSession(sessMatch[1], sessOpts) });
    }
    if (sessMatch && req.method === 'PATCH') {
      const body = await readJson(req);
      if (activeTurnControllers.has(sessMatch[1])) {
        return send(res, 409, { error: 'Cannot modify session while a turn is running for this session.' });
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
      return send(res, 200, { session: await saveSession(session, sessOpts) });
    }
    if (sessMatch && req.method === 'DELETE') {
      if (activeTurnControllers.has(sessMatch[1])) {
        return send(res, 409, { error: 'Cannot delete session while a turn is running for this session.' });
      }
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
      if (activeTurnControllers.has(sessionId)) {
        return send(res, 409, { error: 'A turn is already running for this session.' });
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
        // Note: /message and /approve never re-bind an existing session to a different project.
        // Use PATCH /api/chat/sessions/:id or create a new session instead.
        await saveSession(session, sessOpts);

        // Flush NDJSON headers + turn_ack immediately after session validation so clients get live feedback during vault/tool setup.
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
        if (!cachedConfiguredSlots || Date.now() - cachedConfiguredSlots.at > 60_000) {
          cacheConfiguredSlots(await getProviderSummary(providerOpts));
        }
        const configuredSlots = cachedConfiguredSlots.slots;
        const tools = createMotionStudioTools({
          projectsRoot: PROJECTS_ROOT,
          skillsRoot: SKILLS_ROOT,
          repoRoot: REPO_ROOT,
          configDir,
          modelsDir,
          env: process.env,
          secretStore,
          doctorRunner: runDoctorCheck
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

        const turnArgs = {
          session,
          ...(action === 'approve' ? { approvalDecision: body } : { userMessage: body.message }),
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
          return;
        }
        const result = await runAgentTurn(turnArgs);
        return send(res, 200, result);
      } catch (err) {
        if (!wantsStream) throw err;
        // Only treat an error as user/client cancellation when our turn AbortController actually fired.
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
        return;
      } finally {
        res.removeListener('close', onClientClose);
        if (activeTurnControllers.get(sessionId) === ctrl) activeTurnControllers.delete(sessionId);
      }
    }

    if (req.method === 'POST' && (pathname === '/api/validate' || pathname === '/api/route' || pathname === '/api/qa')) {
      const body = await readJson(req);
      if (pathname === '/api/validate') return send(res, 200, validateProject(body.project));
      if (pathname === '/api/route') {
        const validation = validateProject(body.project);
        if (!validation.valid) return send(res, 422, { validation });
        return send(res, 200, routeScenes(body.project, { availableEngines: body.availableEngines }));
      }
      const validation = validateProject(body.project);
      const routing = routeScenes(body.project, { availableEngines: body.availableEngines });
      return send(res, 200, { validation, routing, qa: runProjectQA(body.project, routing) });
    }
    return send(res, 404, { error: 'Not found' });
  } catch (error) {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    return send(res, errorStatus(error), { error: error?.message || 'Internal error' });
  }
});

let fallbackTried = false;
const allowPortFallback = process.env.MOTION_STUDIO_PORT_FALLBACK === '1' && requestedPort !== 0;
server.on('error', err => {
  if (err?.code === 'EADDRINUSE' && allowPortFallback && !fallbackTried) {
    fallbackTried = true;
    server.listen(0, host);
    return;
  }
  console.error(err?.message || err);
  process.exit(1);
});

server.listen(requestedPort, host, () => {
  const addr = server.address();
  actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  console.log('Motion Studio local runtime listening on http://' + host + ':' + actualPort);
});
