import { rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { prepareWorkspaceOutput, probeImage, run, sha256File } from './runtime.mjs';

// Provider-neutral custom HTTP endpoints for image finding, image generation,
// video generation, and web search. External calls require HTTPS (or loopback
// HTTP for local proxies/self-hosted models), keep secrets strictly in
// headers (never query strings or logs), and mark external assets
// rightsStatus: 'unknown' pending producer approval.

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const CUSTOM_TERMS_NOTE = 'Custom provider output/result: verify license, provenance, and usage terms before production acceptance.';

function validateCustomEndpoint(rawUrl, label = 'Custom provider URL') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) throw new Error(label + ' is required.');
  let parsed;
  try { parsed = new URL(rawUrl.trim()); }
  catch { throw new Error(label + ' must be a valid HTTP(S) URL.'); }
  if (parsed.username || parsed.password) throw new Error(label + ' must not contain embedded credentials.');
  if (parsed.search || parsed.hash) throw new Error(label + ' must not contain query strings or fragments.');
  const host = parsed.hostname.toLowerCase();
  if (host.startsWith('169.254.') || host === 'metadata.google.internal') {
    throw new Error(label + ' cannot target link-local metadata endpoints.');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(host))) {
    throw new Error(label + ' must use https:// (http:// is allowed only for localhost/127.0.0.1/[::1]).');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function buildAuthHeaders({ authMode = 'auto', apiKey, authToken, baseHeader = {} } = {}) {
  const headers = { ...baseHeader };
  const mode = String(authMode || 'auto').toLowerCase();
  if (mode === 'none') return headers;
  const key = (apiKey || '').trim();
  const tok = (authToken || '').trim();
  if (mode === 'bearer') {
    if (!tok) throw new Error('authToken is required when authMode is "bearer".');
    headers.Authorization = 'Bearer ' + tok;
    return headers;
  }
  if (mode === 'api-key') {
    if (!key) throw new Error('apiKey is required when authMode is "api-key".');
    headers.Authorization = 'Bearer ' + key;
    return headers;
  }
  if (tok) headers.Authorization = 'Bearer ' + tok;
  else if (key) headers.Authorization = 'Bearer ' + key;
  return headers;
}

export async function searchStockImages(query, {
  provider = 'pexels',
  baseUrl,
  perPage = 5,
  orientation = 'landscape',
  authMode = 'auto',
  apiKey,
  authToken,
  env = process.env,
  fetchImpl = fetch,
  signal
} = {}) {
  if (typeof query !== 'string' || !query.trim() || query.trim().length > 200) {
    throw new Error('Image search query must contain 1-200 characters.');
  }
  if (env.MOTION_STUDIO_ENABLE_STOCK_SEARCH !== 'true' && provider !== 'custom') {
    throw new Error('Stock image search is disabled by default (set MOTION_STUDIO_ENABLE_STOCK_SEARCH=true to opt in).');
  }
  const defaultUrl = provider === 'unsplash' ? 'https://api.unsplash.com/search/photos' : 'https://api.pexels.com/v1/search';
  const endpoint = validateCustomEndpoint(baseUrl || defaultUrl, 'Image search baseUrl');
  const resolvedKey = (apiKey || env.IMAGE_SEARCH_API_KEY || env.PEXELS_API_KEY || '').trim();
  const resolvedToken = (authToken || env.IMAGE_SEARCH_AUTH_TOKEN || '').trim();
  const headers = buildAuthHeaders({ authMode, apiKey: resolvedKey, authToken: resolvedToken });
  if (provider === 'pexels' && headers.Authorization?.startsWith('Bearer ') && !resolvedToken) {
    headers.Authorization = resolvedKey;
  }
  const url = endpoint + '?' + new URLSearchParams({ query: query.trim(), per_page: String(perPage), orientation }).toString();
  const response = await fetchImpl(url, { method: 'GET', headers, signal });
  if (!response.ok) throw new Error('Image search API returned HTTP ' + response.status + '.');
  const data = await response.json();
  const rawList = Array.isArray(data?.photos) ? data.photos : (Array.isArray(data?.results) ? data.results : []);
  return {
    provider,
    endpoint,
    query: query.trim(),
    results: rawList.map(item => ({
      id: String(item.id ?? ''),
      width: Number(item.width) || 0,
      height: Number(item.height) || 0,
      downloadUrl: item.src?.large2x || item.src?.original || item.urls?.regular || item.downloadUrl || null,
      sourceUrl: item.url || item.links?.html || item.sourceUrl || null,
      author: item.photographer || item.user?.name || item.author || null,
      rightsStatus: 'unknown',
      terms: CUSTOM_TERMS_NOTE
    })).filter(entry => typeof entry.downloadUrl === 'string' && /^https?:\/\//i.test(entry.downloadUrl))
  };
}

export async function generateCustomImage(prompt, {
  baseUrl,
  model = '',
  authMode = 'auto',
  apiKey,
  authToken,
  projectRoot,
  outputPath,
  env = process.env,
  fetchImpl = fetch,
  signal,
  timeoutMs = 120_000
} = {}) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) {
    throw new Error('Image prompt must contain 1-4000 characters.');
  }
  const endpoint = validateCustomEndpoint(baseUrl, 'Custom image generation baseUrl');
  const { root, output, realDirectory } = await prepareWorkspaceOutput({ projectRoot, outputPath, label: 'Custom generated image output' });
  const headers = buildAuthHeaders({
    authMode,
    apiKey: apiKey || env.IMAGE_GEN_API_KEY || env.OPENROUTER_API_KEY,
    authToken: authToken || env.IMAGE_GEN_AUTH_TOKEN,
    baseHeader: { 'Content-Type': 'application/json' }
  });
  const temp = path.join(realDirectory, '.asset-custom-image-' + process.pid + '-' + Date.now() + '.img');
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: prompt.trim(), ...(model ? { model } : {}) }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('Custom image generation API returned HTTP ' + response.status + '.');
    const contentType = response.headers.get('content-type') || '';
    let bytes;
    if (contentType.startsWith('image/')) {
      bytes = Buffer.from(await response.arrayBuffer());
    } else {
      const data = await response.json();
      const b64 = data?.imageBase64 || data?.b64_json || data?.data?.[0]?.b64_json;
      if (typeof b64 !== 'string' || !b64.trim()) throw new Error('Custom image generation response contained no image bytes or base64 field.');
      bytes = Buffer.from(b64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, ''), 'base64');
    }
    if (!bytes.length) throw new Error('Custom image generation returned empty bytes.');
    await writeFile(temp, bytes, { flag: 'wx' });
    const image = await probeImage(temp, { signal, label: 'Custom generated image' });
    await rename(temp, output);
    const info = await stat(output);
    return {
      provider: 'custom',
      endpoint,
      model: model || null,
      kind: 'image',
      projectRoot: root,
      output,
      byteSize: info.size,
      sha256: await sha256File(output),
      image,
      rightsStatus: 'unknown',
      terms: CUSTOM_TERMS_NOTE,
      verified: true
    };
  } finally {
    await rm(temp, { force: true });
  }
}

export async function generateCustomVideo(prompt, {
  baseUrl,
  model = '',
  durationSeconds = 4,
  authMode = 'auto',
  apiKey,
  authToken,
  projectRoot,
  outputPath,
  env = process.env,
  fetchImpl = fetch,
  signal,
  timeoutMs = 180_000
} = {}) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) {
    throw new Error('Video prompt must contain 1-4000 characters.');
  }
  const endpoint = validateCustomEndpoint(baseUrl, 'Custom video generation baseUrl');
  const { root, output, realDirectory } = await prepareWorkspaceOutput({ projectRoot, outputPath, label: 'Custom generated video output' });
  const headers = buildAuthHeaders({
    authMode,
    apiKey: apiKey || env.VIDEO_GEN_API_KEY,
    authToken: authToken || env.VIDEO_GEN_AUTH_TOKEN,
    baseHeader: { 'Content-Type': 'application/json' }
  });
  const temp = path.join(realDirectory, '.asset-custom-video-' + process.pid + '-' + Date.now() + '.mp4');
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt: prompt.trim(), durationSeconds, ...(model ? { model } : {}) }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('Custom video generation API returned HTTP ' + response.status + '.');
    const contentType = response.headers.get('content-type') || '';
    let bytes;
    if (contentType.startsWith('video/')) {
      bytes = Buffer.from(await response.arrayBuffer());
    } else {
      const data = await response.json();
      const b64 = data?.videoBase64 || data?.data?.[0]?.b64_json;
      if (typeof b64 !== 'string' || !b64.trim()) throw new Error('Custom video generation response contained no video bytes or base64 field.');
      bytes = Buffer.from(b64.replace(/^data:video\/[a-z0-9.+-]+;base64,/i, ''), 'base64');
    }
    if (!bytes.length) throw new Error('Custom video generation returned empty bytes.');
    await writeFile(temp, bytes, { flag: 'wx' });
    const probe = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', temp], { cwd: realDirectory, signal, timeoutMs });
    const parsed = JSON.parse(probe.stdout);
    const video = (parsed.streams || []).find(s => s.codec_type === 'video');
    if (!video || !(video.width > 0 && video.height > 0)) throw new Error('Custom generated video contains no valid video stream.');
    await rename(temp, output);
    const info = await stat(output);
    return {
      provider: 'custom',
      endpoint,
      model: model || null,
      kind: 'video',
      projectRoot: root,
      output,
      byteSize: info.size,
      sha256: await sha256File(output),
      media: { width: video.width, height: video.height, videoCodec: video.codec_name, durationSeconds: Number(parsed.format?.duration || video.duration || 0) },
      rightsStatus: 'unknown',
      terms: CUSTOM_TERMS_NOTE,
      verified: true
    };
  } finally {
    await rm(temp, { force: true });
  }
}

export async function searchCustomWeb(query, {
  baseUrl,
  maxResults = 5,
  authMode = 'auto',
  apiKey,
  authToken,
  env = process.env,
  fetchImpl = fetch,
  signal,
  timeoutMs = 30_000
} = {}) {
  if (typeof query !== 'string' || !query.trim() || query.trim().length > 400) {
    throw new Error('Web search query must contain 1-400 characters.');
  }
  const endpoint = validateCustomEndpoint(baseUrl, 'Custom web search baseUrl');
  const headers = buildAuthHeaders({
    authMode,
    apiKey: apiKey || env.WEB_SEARCH_API_KEY || env.OPENROUTER_API_KEY,
    authToken: authToken || env.WEB_SEARCH_AUTH_TOKEN,
    baseHeader: { 'Content-Type': 'application/json' }
  });
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query: query.trim(), maxResults }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error('Custom web search API returned HTTP ' + response.status + '.');
  const data = await response.json();
  const items = Array.isArray(data?.results) ? data.results : [];
  return {
    provider: 'custom',
    endpoint,
    query: query.trim(),
    results: items.slice(0, maxResults).map(item => ({
      title: String(item.title || '').slice(0, 240),
      url: typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url : null,
      snippet: String(item.snippet || item.description || '').slice(0, 1000)
    })).filter(entry => entry.url)
  };
}
