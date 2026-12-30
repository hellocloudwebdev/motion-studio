// Modular runtime routes for ephemeral media cookie auth and Range-capable
// contained media streaming (extracted from server.mjs in Phase 3 Task 3.4).

import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export function parseSingleRange(header, total) {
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

export function createMediaRoutes({
  resolveProjectRoot,
  mediaAuthorized,
  mediaAllowedExt,
  mimeByExt,
  mediaCookieName,
  mediaCookieSecret,
  send
}) {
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
    if (!mediaAllowedExt.has(ext)) return send(res, 403, { error: 'Unsupported media file type.' });

    const info = await stat(abs);
    if (!info.isFile()) return send(res, 404, { error: 'Not a file.' });
    const contentType = mimeByExt[ext] || 'application/octet-stream';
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

  return {
    async handlePublic(req, res, pathname) {
      const mediaMatch = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/media\/(.+)$/.exec(pathname);
      if (req.method === 'GET' && mediaMatch) {
        if (!mediaAuthorized(req)) return send(res, 401, { error: 'Unauthorized' }), true;
        try { await streamContainedMedia(req, res, mediaMatch[1], mediaMatch[2]); }
        catch (err) { send(res, 400, { error: err.message }); }
        return true;
      }
      return false;
    },
    async handleAuth(req, res, pathname) {
      if (req.method === 'POST' && pathname === '/api/auth/media-cookie') {
        send(res, 200, { ok: true }, {
          'set-cookie': `${mediaCookieName}=${mediaCookieSecret}; HttpOnly; SameSite=Strict; Path=/api/`
        });
        return true;
      }
      return false;
    }
  };
}
