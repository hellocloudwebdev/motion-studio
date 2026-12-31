// Modular runtime routes for overview, templates, project CRUD, artifacts,
// and IR validate/route/qa (extracted from server.mjs in Phase 3 Task 3.4).

import { access, mkdir, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { validateProject, routeScenes, runProjectQA } from '../../../packages/core/src/index.mjs';
import { listSessions } from '../../../packages/agent-harness/src/index.mjs';
import { scopesOf } from '../../../packages/render-manager/src/scopes.mjs';
import { resolveMediaExecutable } from '../../../packages/ffmpeg/src/resolve.mjs';

const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const BRAND_COLOR_KEYS = ['background', 'surface', 'accent', 'ink', 'muted', 'text', 'primary'];

export function sanitizeBrandColors(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const key of BRAND_COLOR_KEYS) {
    const value = raw[key];
    if (typeof value === 'string' && HEX_COLOR_PATTERN.test(value.trim())) out[key] = value.trim();
  }
  return Object.keys(out).length ? out : null;
}

export function buildStarterProject({ id, name, width = 1920, height = 1080, fpsNum = 30, fpsDen = 1, durationFrames = 300 }) {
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

export function createProjectRoutes({
  repoRoot,
  projectsRoot,
  templatesRoot,
  mediaAllowedExt,
  sessOpts,
  activeTurnControllers,
  runDoctorCheck,
  writeFileAtomic,
  send,
  readJson,
  HttpError
}) {
  async function resolveProjectRoot(id) {
    if (!PROJECT_ID_PATTERN.test(id)) throw new Error('Invalid project id.');
    const realRoot = await realpath(projectsRoot);
    const candidate = await realpath(path.join(projectsRoot, id));
    const rel = path.relative(realRoot, candidate);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Project path escaped projects directory.');
    return candidate;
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

  async function loadContainedProject(id) {
    const projDir = await resolveProjectRoot(id);
    const projFile = await realpath(path.join(projDir, 'project.json'));
    const rel = path.relative(projDir, projFile);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Project file escaped project directory.');
    return JSON.parse(await readFile(projFile, 'utf8'));
  }

  async function listTemplates() {
    const entries = await readdir(templatesRoot, { withFileTypes: true }).catch(() => []);
    const items = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const pFile = path.join(templatesRoot, entry.name, 'project.json');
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
    const entries = await readdir(projectsRoot, { withFileTypes: true }).catch(() => []);
    const items = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) continue;
      try {
        const pFile = path.join(projectsRoot, entry.name, 'project.json');
        const proj = JSON.parse(await readFile(pFile, 'utf8'));
        let deliveryStatus = null;
        try {
          const receipt = JSON.parse(await readFile(path.join(projectsRoot, entry.name, 'deliverables', 'delivery-receipt.json'), 'utf8'));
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
          if (!mediaAllowedExt.has(ext)) continue;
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

  return {
    resolveProjectRoot,
    validateProjectRef,
    listProjectsSummary,
    async handle(req, res, pathname, parsedUrl = null) {
      if (req.method === 'GET' && pathname === '/api/overview') {
        const version = (await readFile(path.join(repoRoot, 'VERSION'), 'utf8').catch(() => '1.0.0-alpha.1')).trim();
        return send(res, 200, {
          version,
          platform: process.platform + '/' + process.arch,
          node: process.version,
          projects: await listProjectsSummary()
        }), true;
      }

      if (req.method === 'GET' && pathname === '/api/doctor') {
        return send(res, 200, await runDoctorCheck()), true;
      }

      if (req.method === 'GET' && pathname === '/api/templates') {
        return send(res, 200, { templates: await listTemplates() }), true;
      }

      if (req.method === 'POST' && pathname === '/api/projects') {
        const body = await readJson(req);
        const id = String(body.id || '').trim();
        if (!PROJECT_ID_PATTERN.test(id)) throw new Error('Project ID must match /^[a-zA-Z0-9_-]{1,80}$/.');
        await mkdir(projectsRoot, { recursive: true });
        const targetDir = path.join(projectsRoot, id);
        const rel = path.relative(projectsRoot, path.resolve(targetDir));
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Project path escaped projects directory.');
        const exists = await access(path.join(targetDir, 'project.json')).then(() => true, () => false);
        if (exists) return send(res, 409, { error: 'Project "' + id + '" already exists.' }), true;

        let project;
        if (body.templateId && body.templateId !== 'blank') {
          const tmplId = String(body.templateId).trim();
          if (!PROJECT_ID_PATTERN.test(tmplId)) throw new Error('Invalid templateId.');
          const tmplRaw = await readFile(path.join(templatesRoot, tmplId, 'project.json'), 'utf8');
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
        return send(res, 201, { id, project, validation }), true;
      }

      const projMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})$/.exec(pathname);
      if (projMatch && req.method === 'GET') {
        return send(res, 200, { id: projMatch[1], project: await loadContainedProject(projMatch[1]) }), true;
      }
      if (projMatch && req.method === 'PUT') {
        const id = projMatch[1];
        const body = await readJson(req);
        const project = body?.project;
        if (!project || typeof project !== 'object' || Array.isArray(project)) {
          return send(res, 400, { saved: false, error: 'Request body must include a project object.' }), true;
        }
        if (project.project?.id !== id) {
          return send(res, 400, { saved: false, error: 'Project id mismatch: project.project.id must equal "' + id + '".' }), true;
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
          } catch {}
        }
        const expectedRevision = body.expectedRevision !== undefined ? body.expectedRevision : body.baseRevision;
        if (expectedRevision !== undefined && expectedRevision !== null) {
          if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
            return send(res, 400, { saved: false, error: 'expectedRevision must be a positive integer.' }), true;
          }
          if (currentRevision !== null && expectedRevision !== currentRevision) {
            return send(res, 409, {
              saved: false,
              error: 'Revision conflict: project has changed on disk since it was loaded.',
              currentRevision,
              expectedRevision
            }), true;
          }
        }
        const incomingRevision = Number.isInteger(project.project?.revision) ? project.project.revision : null;
        if (currentRevision !== null && incomingRevision !== null && incomingRevision < currentRevision) {
          return send(res, 409, {
            saved: false,
            error: 'Revision conflict: incoming revision is older than the on-disk project.',
            currentRevision,
            incomingRevision
          }), true;
        }
        const validation = validateProject(project);
        if (!validation.valid) return send(res, 422, { saved: false, validation }), true;
        const nextProject = structuredClone(project);
        nextProject.project = nextProject.project && typeof nextProject.project === 'object' && !Array.isArray(nextProject.project) ? nextProject.project : {};
        const nextRevision = currentRevision !== null
          ? (incomingRevision !== null && incomingRevision > currentRevision ? incomingRevision : currentRevision + 1)
          : Math.max(1, incomingRevision ?? 1);
        nextProject.project.revision = nextRevision;
        if (existingRaw !== null) {
          await writeFileAtomic(projFile + '.bak', existingRaw, 'utf8');
        }
        await writeFileAtomic(projFile, JSON.stringify(nextProject, null, 2) + '\n', 'utf8');
        return send(res, 200, { saved: true, id, revision: nextRevision, validation }), true;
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
        if (!validation.valid) return send(res, 422, { saved: false, validation }), true;
        await writeFileAtomic(projFile + '.bak', existingRaw, 'utf8');
        await writeFileAtomic(projFile, JSON.stringify(nextProject, null, 2) + '\n', 'utf8');
        return send(res, 200, { saved: true, id, revision: nextProject.project.revision, project: nextProject, validation }), true;
      }
      if (projMatch && req.method === 'DELETE') {
        const id = projMatch[1];
        const sessions = await listSessions(sessOpts).catch(() => []);
        if (sessions.some(s => s.projectId === id && activeTurnControllers.has(s.id))) {
          return send(res, 409, { error: 'Cannot delete project while an agent turn is running for it.' }), true;
        }
        const projDir = await resolveProjectRoot(id);
        const realRoot = await realpath(projectsRoot);
        const realTarget = await realpath(projDir);
        const rel = path.relative(realRoot, realTarget);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new HttpError(400, 'Resolved project path escaped projects directory.');
        await rm(realTarget, { recursive: true, force: true });
        return send(res, 200, { ok: true, id, deleted: true }), true;
      }

      const dupMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/duplicate$/.exec(pathname);
      if (dupMatch && req.method === 'POST') {
        const srcId = dupMatch[1];
        const body = await readJson(req).catch(() => ({}));
        const newId = String(body.newId || (srcId + '-copy')).trim();
        if (!PROJECT_ID_PATTERN.test(newId)) throw new HttpError(400, 'newId must match /^[a-zA-Z0-9_-]{1,80}$/.');
        const src = await loadContainedProject(srcId);
        const destDir = path.join(projectsRoot, newId);
        const rel = path.relative(projectsRoot, path.resolve(destDir));
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new HttpError(400, 'Project path escaped projects directory.');
        const exists = await access(path.join(destDir, 'project.json')).then(() => true, () => false);
        if (exists) return send(res, 409, { error: 'Project "' + newId + '" already exists.' }), true;
        const clone = structuredClone(src);
        clone.project = { ...(clone.project || {}), id: newId, name: String(body.name || ((clone.project?.name || srcId) + ' (Copy)')).trim().slice(0, 160), revision: 1 };
        clone.qa = { defects: [], repairHistory: [], approvals: [] };
        const validation = validateProject(clone);
        await mkdir(destDir, { recursive: true });
        await writeFileAtomic(path.join(destDir, 'project.json'), JSON.stringify(clone, null, 2) + '\n', 'utf8');
        return send(res, 201, { id: newId, project: clone, validation }), true;
      }

      const artMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/artifacts$/.exec(pathname);
      if (artMatch && req.method === 'GET') {
        return send(res, 200, await listProjectArtifacts(artMatch[1])), true;
      }

      const scopesMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/scopes$/.exec(pathname);
      if (scopesMatch && req.method === 'GET') {
        const mediaRel = String(parsedUrl?.searchParams?.get('media') || '').trim().replace(/\\/g, '/');
        if (!mediaRel || mediaRel.includes('\0')) throw new HttpError(400, 'media query parameter is required.');
        const projDir = await resolveProjectRoot(scopesMatch[1]);
        const realRoot = await realpath(projDir);
        const realTarget = await realpath(path.resolve(projDir, mediaRel));
        const rel = path.relative(realRoot, realTarget);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new HttpError(403, 'Media path escapes project directory.');
        const ext = path.extname(realTarget).toLowerCase();
        if (!mediaAllowedExt.has(ext)) throw new HttpError(400, 'Unsupported media extension for scopes.');
        const seekSecRaw = parsedUrl?.searchParams?.get('t');
        const seekSec = seekSecRaw !== null && seekSecRaw !== '' && Number.isFinite(Number(seekSecRaw)) ? Math.max(0, Number(seekSecRaw)) : null;

        const ffExe = resolveMediaExecutable('ffmpeg').executable || 'ffmpeg';
        const fpExe = resolveMediaExecutable('ffprobe').executable || 'ffprobe';
        const probeOut = await new Promise((resolve, reject) => {
          const p = spawn(fpExe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', realTarget], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
          let out = '', err = '';
          p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
          p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
          p.once('error', reject);
          p.once('close', c => c === 0 ? resolve(out) : reject(new Error(err || `ffprobe exited ${c}`)));
        });
        const stream = JSON.parse(probeOut).streams?.[0];
        if (!stream?.width || !stream?.height) throw new HttpError(422, 'Media file has no video/image stream.');
        const w = Math.min(256, Math.max(16, Math.round(stream.width / Math.max(1, stream.width / 256))));
        const h = Math.max(2, Math.round((stream.height * w) / stream.width));
        const ffArgs = [
          '-hide_banner', '-loglevel', 'error',
          ...(seekSec !== null && !['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ? ['-ss', seekSec.toFixed(3)] : []),
          '-i', realTarget, '-frames:v', '1', '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'
        ];
        const rgba = await new Promise((resolve, reject) => {
          const chunks = []; let err = '';
          const p = spawn(ffExe, ffArgs, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
          p.stdout.on('data', c => chunks.push(c));
          p.stderr.setEncoding('utf8'); p.stderr.on('data', d => err += d);
          p.once('error', reject);
          p.once('close', c => c === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(err || `ffmpeg exited ${c}`)));
        });
        const sc = scopesOf(rgba, w, h);
        // Compact 64-column avg/min/max bands + capped vectorscope points for crisp 60fps UI draw.
        const cols = sc.columns;
        const step = Math.max(1, Math.floor(cols / 64));
        const waveCols = [];
        for (let c = 0; c < cols; c += step) {
          const colStats = [];
          for (let ch = 0; ch < 4; ch += 1) {
            let sum = 0, cnt = 0, mn = 255, mx = 0;
            const off = ch * cols * 256 + c * 256;
            for (let lv = 0; lv < 256; lv += 1) {
              const n = sc.waves[off + lv];
              if (n > 0) { sum += lv * n; cnt += n; if (lv < mn) mn = lv; if (lv > mx) mx = lv; }
            }
            colStats.push(cnt ? [mn, Math.round(sum / cnt), mx] : [0, 0, 0]);
          }
          waveCols.push(colStats);
        }
        const vectorPts = [];
        for (let y = 0; y < 256 && vectorPts.length < 1800; y += 2) {
          for (let x = 0; x < 256 && vectorPts.length < 1800; x += 2) {
            const cnt = sc.vectors[y * 256 + x] + sc.vectors[y * 256 + x + 1] + sc.vectors[(y + 1) * 256 + x] + sc.vectors[(y + 1) * 256 + x + 1];
            if (cnt > 0) vectorPts.push([x, y, Math.min(255, cnt)]);
          }
        }
        return send(res, 200, { width: w, height: h, seekSeconds: seekSec, levels: sc.levels, waveCols, vectorPts }), true;
      }

      if (req.method === 'POST' && (pathname === '/api/validate' || pathname === '/api/route' || pathname === '/api/qa')) {
        const body = await readJson(req);
        if (pathname === '/api/validate') return send(res, 200, validateProject(body.project)), true;
        if (pathname === '/api/route') {
          const validation = validateProject(body.project);
          if (!validation.valid) return send(res, 422, { validation }), true;
          return send(res, 200, routeScenes(body.project, { availableEngines: body.availableEngines })), true;
        }
        const validation = validateProject(body.project);
        const routing = routeScenes(body.project, { availableEngines: body.availableEngines });
        return send(res, 200, { validation, routing, qa: runProjectQA(body.project, routing) }), true;
      }

      return false;
    }
  };
}
