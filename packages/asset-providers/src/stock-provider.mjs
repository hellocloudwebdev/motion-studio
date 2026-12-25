import { rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { prepareWorkspaceOutput, run, sha256File } from './runtime.mjs';

// Provider-neutral stock-media adapter contract (P3.1). External calls stay
// strictly opt-in behind MOTION_STUDIO_ENABLE_STOCK_SEARCH=true and an API key.
// Downloaded stock media always arrives with rightsStatus: 'unknown' until
// a producer records license/usage approval.

const PEXELS_VIDEO_SEARCH_URL = 'https://api.pexels.com/videos/search';
export const STOCK_TERMS_NOTE = 'Stock media requires producer verification of provider license terms before production acceptance.';

export function assertValidStockQuery(query) {
  if (typeof query !== 'string' || !query.trim() || query.trim().length > 200) {
    throw new Error('Stock search query must be a non-empty string of at most 200 characters.');
  }
  return query.trim();
}

export async function searchStockVideos(query, {
  provider = 'pexels',
  perPage = 5,
  orientation = 'landscape',
  env = process.env,
  apiKey,
  fetchImpl = fetch,
  signal
} = {}) {
  const cleanQuery = assertValidStockQuery(query);
  if (provider !== 'pexels') throw new Error('Unsupported stock provider: ' + provider + '. Supported: pexels.');
  if (env.MOTION_STUDIO_ENABLE_STOCK_SEARCH !== 'true') {
    throw new Error('Stock search is disabled by default (set MOTION_STUDIO_ENABLE_STOCK_SEARCH=true to opt in).');
  }
  const key = (apiKey || env.PEXELS_API_KEY || '').trim();
  if (!key) throw new Error('PEXELS_API_KEY is required for Pexels stock video search.');
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > 20) throw new Error('perPage must be an integer between 1 and 20.');
  if (!['landscape', 'portrait', 'square'].includes(orientation)) throw new Error('orientation must be landscape, portrait, or square.');

  const url = PEXELS_VIDEO_SEARCH_URL + '?' + new URLSearchParams({ query: cleanQuery, per_page: String(perPage), orientation }).toString();
  const response = await fetchImpl(url, { method: 'GET', headers: { Authorization: key }, signal });
  if (!response.ok) throw new Error('Stock search API returned HTTP ' + response.status + '.');
  const data = await response.json();
  const items = Array.isArray(data?.videos) ? data.videos : [];
  return {
    provider,
    query: cleanQuery,
    results: items.map(video => {
      const files = Array.isArray(video.video_files) ? video.video_files.filter(f => f.file_type === 'video/mp4' && typeof f.link === 'string' && f.link.startsWith('https://')) : [];
      const best = files.sort((a, b) => (b.width || 0) - (a.width || 0))[0] || null;
      return {
        id: String(video.id ?? ''),
        durationSeconds: Number(video.duration) || 0,
        width: Number(best?.width || video.width) || 0,
        height: Number(best?.height || video.height) || 0,
        downloadUrl: best?.link || null,
        sourceUrl: typeof video.url === 'string' ? video.url : null,
        author: typeof video.user?.name === 'string' ? video.user.name : null,
        rightsStatus: 'unknown',
        terms: STOCK_TERMS_NOTE
      };
    }).filter(item => item.downloadUrl)
  };
}

export async function downloadStockVideo(item, { outputPath, projectRoot, env = process.env, fetchImpl = fetch, signal, timeoutMs = 120_000 } = {}) {
  if (env.MOTION_STUDIO_ENABLE_STOCK_SEARCH !== 'true') {
    throw new Error('Stock download is disabled by default (set MOTION_STUDIO_ENABLE_STOCK_SEARCH=true to opt in).');
  }
  if (!item || typeof item.downloadUrl !== 'string' || !/^https:\/\//i.test(item.downloadUrl)) {
    throw new Error('Stock video download requires an https:// downloadUrl.');
  }
  const { root, output, realDirectory } = await prepareWorkspaceOutput({ projectRoot, outputPath, label: 'Stock video output' });
  const temp = path.join(realDirectory, '.asset-stock-' + process.pid + '-' + Date.now() + '.mp4');
  try {
    const response = await fetchImpl(item.downloadUrl, { method: 'GET', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error('Stock video download returned HTTP ' + response.status + '.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) throw new Error('Downloaded stock video is empty.');
    await writeFile(temp, bytes, { flag: 'wx' });
    const probe = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', temp], { cwd: realDirectory, signal, timeoutMs });
    const parsed = JSON.parse(probe.stdout);
    const video = (parsed.streams || []).find(s => s.codec_type === 'video');
    if (!video || !(video.width > 0 && video.height > 0)) throw new Error('Downloaded stock file contains no valid video stream.');
    await rename(temp, output);
    const info = await stat(output);
    return {
      provider: item.provider || 'stock',
      kind: 'video',
      variant: 'stock',
      projectRoot: root,
      output,
      byteSize: info.size,
      sha256: await sha256File(output),
      sourceUrl: item.sourceUrl || null,
      author: item.author || null,
      media: {
        width: video.width,
        height: video.height,
        videoCodec: video.codec_name,
        frameRate: video.avg_frame_rate || video.r_frame_rate,
        durationSeconds: Number(parsed.format?.duration || video.duration || 0),
        hasAudio: (parsed.streams || []).some(s => s.codec_type === 'audio')
      },
      rightsStatus: 'unknown',
      terms: STOCK_TERMS_NOTE,
      verified: true
    };
  } finally {
    await rm(temp, { force: true });
  }
}
