import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { assertValidSpeechText, inside, probeAudio, run } from './index.mjs';
import { applyPronunciationToText, parsePronunciationSpecs, validateLocaleTag } from './direction.mjs';

export const FISH_AUDIO_DEFAULT_BASE_URL = 'https://api.fish.audio';
export const FISH_AUDIO_DEFAULT_MCP_URL = 'https://api.fish.audio/mcp';
export const FISH_AUDIO_DEFAULT_MODEL = 's3-pro-free';
export const FISH_AUDIO_MODELS = Object.freeze(['s3-pro-free', 's3-pro', 'drama-3', 's2.1-pro', 's2.1-pro-free', 's2-pro', 's1']);
export const FISH_AUDIO_DEFAULT_MCP_TOOL = 'text_to_speech';
export const FISH_AUDIO_FORMATS = new Set(['wav', 'mp3', 'pcm', 'opus']);
export const FISH_AUDIO_MP3_BITRATES = new Set([64, 128, 192]);
export const FISH_AUDIO_OPUS_BITRATES = new Set([-1000, 24000, 32000, 48000, 64000]);
export const FISH_AUDIO_LATENCIES = new Set(['normal', 'balanced', 'low']);
export const FISH_AUDIO_TERMS_NOTE = 'Fish Audio free tier: no TTFA/DPA guarantees; provider may use requests to improve models.';
const FISH_AUDIO_SORT_MODES = new Set(['score', 'task_count', 'created_at']);
const EMOTION_TAG_PATTERN = /^[a-zA-Z0-9 ,._'-]{1,48}$/;
const FISH_AUDIO_TRANSPORTS = new Set(['api', 'mcp']);
const FISH_AUDIO_AUTH_MODES = new Set(['auto', 'api-key', 'bearer', 'none']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const MCP_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_.:-]{1,100}$/;
const FISH_AUDIO_KEY_ERROR = 'FISH_AUDIO_API_KEY (or FISH_API_KEY) is required for Fish Audio speech generation. Set FISH_AUDIO_API_KEY or FISH_AUDIO_AUTH_TOKEN in a protected local environment (or secretStore), or pass --speech-auth-mode none for a custom local endpoint; never pass secrets as CLI arguments.';
const FISH_AUDIO_TOKEN_ERROR = 'FISH_AUDIO_AUTH_TOKEN is required when authMode is "bearer". Set it in a protected local environment (or secretStore); never pass it as a CLI argument.';

export function normalizeFishAudioEndpointUrl(rawUrl, { label = 'Fish Audio URL', stripTtsSuffix = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) throw new Error(label + ' must be a non-empty URL string.');
  let parsed;
  try { parsed = new URL(rawUrl.trim()); }
  catch { throw new Error(label + ' must be a valid HTTP(S) URL.'); }
  if (parsed.username || parsed.password) throw new Error(label + ' must not contain embedded credentials.');
  if (parsed.search || parsed.hash) throw new Error(label + ' must not contain query strings or fragments.');
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error(label + ' must use https:// (http:// is allowed only for localhost/127.0.0.1/[::1]).');
  }
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (stripTtsSuffix && pathname.endsWith('/v1/tts')) pathname = pathname.slice(0, -'/v1/tts'.length);
  return parsed.origin + pathname;
}

export function resolveFishAudioOptions(env = process.env, { apiKey, model, voiceId } = {}) {
  const resolvedKey = (apiKey || env.FISH_AUDIO_API_KEY || env.FISH_API_KEY || '').trim();
  if (!resolvedKey) throw new Error(FISH_AUDIO_KEY_ERROR);
  const resolvedModel = model || env.FISH_AUDIO_MODEL || FISH_AUDIO_DEFAULT_MODEL;
  const resolvedVoiceId = (voiceId || env.FISH_AUDIO_VOICE_ID || '').trim();
  return { apiKey: resolvedKey, model: resolvedModel, voiceId: resolvedVoiceId || undefined };
}

export function resolveFishAudioConfig(env = process.env, { apiKey, authToken, authMode, transport, baseUrl, mcpUrl, mcpTool, model, voiceId } = {}) {
  const resolvedTransport = String(transport ?? env.FISH_AUDIO_TRANSPORT ?? 'api').trim().toLowerCase();
  if (!FISH_AUDIO_TRANSPORTS.has(resolvedTransport)) throw new Error('Fish Audio transport must be "api" or "mcp".');
  const requestedAuthMode = String(authMode ?? env.FISH_AUDIO_AUTH_MODE ?? 'auto').trim().toLowerCase();
  if (!FISH_AUDIO_AUTH_MODES.has(requestedAuthMode)) throw new Error('Fish Audio authMode must be "auto", "api-key", "bearer", or "none".');
  const resolvedBaseUrl = normalizeFishAudioEndpointUrl(baseUrl || env.FISH_AUDIO_BASE_URL || FISH_AUDIO_DEFAULT_BASE_URL, { label: 'Fish Audio baseUrl', stripTtsSuffix: true });
  const rawMcpUrl = (mcpUrl || env.FISH_AUDIO_MCP_URL || '').trim();
  let resolvedMcpUrl = null;
  if (resolvedTransport === 'mcp') {
    if (!rawMcpUrl) throw new Error('FISH_AUDIO_MCP_URL (or --speech-mcp-url / mcpUrl) is required when transport is "mcp".');
    resolvedMcpUrl = normalizeFishAudioEndpointUrl(rawMcpUrl, { label: 'Fish Audio mcpUrl' });
  } else if (rawMcpUrl) {
    resolvedMcpUrl = normalizeFishAudioEndpointUrl(rawMcpUrl, { label: 'Fish Audio mcpUrl' });
  }
  const resolvedMcpTool = String(mcpTool ?? env.FISH_AUDIO_MCP_TOOL ?? FISH_AUDIO_DEFAULT_MCP_TOOL).trim();
  if (!MCP_TOOL_NAME_PATTERN.test(resolvedMcpTool)) throw new Error('Fish Audio mcpTool name is invalid.');
  const resolvedApiKey = (apiKey || env.FISH_AUDIO_API_KEY || env.FISH_API_KEY || '').trim();
  const resolvedAuthToken = (authToken || env.FISH_AUDIO_AUTH_TOKEN || '').trim();
  const isDefaultDirectEndpoint = resolvedTransport === 'api' && resolvedBaseUrl === FISH_AUDIO_DEFAULT_BASE_URL;
  let effectiveAuthMode = requestedAuthMode;
  if (effectiveAuthMode === 'none') {
    if (isDefaultDirectEndpoint) throw new Error('authMode "none" is not allowed against the default Fish Audio endpoint (' + FISH_AUDIO_DEFAULT_BASE_URL + '). Use a custom local/proxy baseUrl or configure credentials.');
  } else if (effectiveAuthMode === 'api-key') {
    if (!resolvedApiKey) throw new Error(FISH_AUDIO_KEY_ERROR);
  } else if (effectiveAuthMode === 'bearer') {
    if (!resolvedAuthToken) throw new Error(FISH_AUDIO_TOKEN_ERROR);
  } else {
    if (resolvedAuthToken) effectiveAuthMode = 'bearer';
    else if (resolvedApiKey) effectiveAuthMode = 'api-key';
    else throw new Error(FISH_AUDIO_KEY_ERROR);
  }
  const authorizationHeader = effectiveAuthMode === 'bearer'
    ? 'Bearer ' + resolvedAuthToken
    : effectiveAuthMode === 'api-key'
      ? 'Bearer ' + resolvedApiKey
      : undefined;
  const resolvedModel = model || env.FISH_AUDIO_MODEL || FISH_AUDIO_DEFAULT_MODEL;
  const resolvedVoiceId = (voiceId || env.FISH_AUDIO_VOICE_ID || '').trim();
  return {
    transport: resolvedTransport,
    baseUrl: resolvedBaseUrl,
    ttsUrl: resolvedBaseUrl + '/v1/tts',
    mcpUrl: resolvedMcpUrl,
    mcpTool: resolvedMcpTool,
    authMode: effectiveAuthMode,
    requestedAuthMode,
    authorizationHeader,
    model: resolvedModel,
    voiceId: resolvedVoiceId || undefined
  };
}

function decodeBase64Audio(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const stripped = value.trim().replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, '');
  const bytes = Buffer.from(stripped, 'base64');
  return bytes.length > 0 ? bytes : null;
}

export function extractMcpAudioBytes(result) {
  if (result?.isError) {
    const errText = (result.content || []).find(item => item?.type === 'text' && typeof item.text === 'string')?.text || 'MCP tool returned an error.';
    throw new Error('Fish Audio MCP tool error: ' + errText.slice(0, 500));
  }
  const structured = result?.structuredContent;
  for (const field of ['audioBase64', 'audio_base64', 'audio']) {
    if (typeof structured?.[field] === 'string') {
      const decoded = decodeBase64Audio(structured[field]);
      if (decoded) return decoded;
    }
  }
  for (const item of Array.isArray(result?.content) ? result.content : []) {
    if (item?.type === 'audio' && typeof item.data === 'string') {
      const decoded = decodeBase64Audio(item.data);
      if (decoded) return decoded;
    }
    if (item?.type === 'resource' && typeof item.resource?.blob === 'string') {
      const decoded = decodeBase64Audio(item.resource.blob);
      if (decoded) return decoded;
    }
    if (item?.type === 'text' && typeof item.text === 'string') {
      const trimmed = item.text.trim();
      if (/^data:audio\/[a-z0-9.+-]+;base64,/i.test(trimmed)) {
        const decoded = decodeBase64Audio(trimmed);
        if (decoded) return decoded;
      }
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          for (const field of ['audioBase64', 'audio_base64', 'audio']) {
            if (typeof parsed?.[field] === 'string') {
              const decoded = decodeBase64Audio(parsed[field]);
              if (decoded) return decoded;
            }
          }
        } catch {}
      }
    }
  }
  throw new Error('Fish Audio MCP tool returned no inline audio bytes.');
}

async function defaultMcpClientFactory({ mcpUrl, authorizationHeader, model, signal }) {
  const headers = { model };
  if (authorizationHeader) headers.Authorization = authorizationHeader;
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers, signal } });
  const client = new Client({ name: 'motion-studio-speech', version: '1.0.0-alpha.1' });
  await client.connect(transport);
  return {
    listTools: () => client.listTools(),
    callTool: ({ name, arguments: toolArgs }) => client.callTool({ name, arguments: toolArgs }),
    close: async () => { await client.close(); }
  };
}

export async function listFishAudioMcpTools({
  mcpUrl,
  baseUrl,
  apiKey,
  authToken,
  authMode,
  model,
  timeoutMs = 15_000,
  env = process.env,
  secretStore = null,
  mcpClientFactory = defaultMcpClientFactory,
  signal
} = {}) {
  const requestedAuth = String(authMode ?? env.FISH_AUDIO_AUTH_MODE ?? 'auto').trim().toLowerCase();
  const canReadSecrets = requestedAuth !== 'none' && typeof secretStore?.getSecret === 'function';
  const fallbackKey = canReadSecrets && requestedAuth !== 'bearer' && !apiKey && !env.FISH_AUDIO_API_KEY && !env.FISH_API_KEY
    ? await secretStore.getSecret('FISH_AUDIO_API_KEY')
    : undefined;
  const fallbackToken = canReadSecrets && requestedAuth !== 'api-key' && !authToken && !env.FISH_AUDIO_AUTH_TOKEN
    ? await secretStore.getSecret('FISH_AUDIO_AUTH_TOKEN')
    : undefined;
  const resolvedBase = baseUrl || env.FISH_AUDIO_BASE_URL || FISH_AUDIO_DEFAULT_BASE_URL;
  const isDefaultFishBase = normalizeFishAudioEndpointUrl(resolvedBase, { stripTtsSuffix: true }) === FISH_AUDIO_DEFAULT_BASE_URL;
  const effectiveMcpUrl = mcpUrl || env.FISH_AUDIO_MCP_URL || (isDefaultFishBase ? FISH_AUDIO_DEFAULT_MCP_URL : '');
  if (!effectiveMcpUrl) {
    throw new Error('mcpUrl is required when listing MCP tools for a custom audio provider.');
  }
  const config = resolveFishAudioConfig(env, {
    apiKey: apiKey || fallbackKey || undefined,
    authToken: authToken || fallbackToken || undefined,
    authMode,
    transport: 'mcp',
    baseUrl,
    mcpUrl: effectiveMcpUrl,
    model
  });
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const activeSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const mcpClient = await mcpClientFactory({
    mcpUrl: config.mcpUrl,
    authorizationHeader: config.authorizationHeader,
    model: config.model,
    signal: activeSignal
  });
  try {
    const listed = await mcpClient.listTools();
    const tools = Array.isArray(listed?.tools) ? listed.tools : [];
    return {
      ok: true,
      mcpUrl: config.mcpUrl,
      model: config.model,
      tools: tools.map(t => ({
        name: String(t?.name || ''),
        description: String(t?.description || '').slice(0, 240)
      })).filter(t => t.name)
    };
  } finally {
    await mcpClient?.close?.();
  }
}

async function extractFishAudioErrorMessage(response, secretCandidates = []) {
  let message = 'request failed';
  try {
    const raw = await response.text();
    if (raw.trim()) {
      let data = null;
      try { data = JSON.parse(raw); } catch {}
      if (data && typeof data === 'object') {
        if (typeof data.message === 'string' && data.message.trim()) message = data.message.trim();
        else if (typeof data.detail === 'string' && data.detail.trim()) message = data.detail.trim();
        else if (Array.isArray(data.detail) && data.detail.length) {
          message = data.detail
            .slice(0, 4)
            .map(item => {
              const loc = Array.isArray(item?.loc) ? item.loc.join('.') : '';
              const msg = typeof item?.msg === 'string' ? item.msg : JSON.stringify(item);
              return loc ? `${loc}: ${msg}` : msg;
            })
            .join('; ');
        } else if (typeof data.error === 'string' && data.error.trim()) message = data.error.trim();
        else if (typeof data.error?.message === 'string' && data.error.message.trim()) message = data.error.message.trim();
      } else {
        message = raw.trim().slice(0, 240);
      }
    }
  } catch {}
  const errorCode = String(response.headers?.get?.('x-fish-error-code') || '').trim();
  if (errorCode && !message.includes(errorCode)) message = `${message} (${errorCode})`;
  if (response.status === 402 && !/s3-pro-free/i.test(message)) {
    message += ' — switch model to "s3-pro-free" or add Fish Audio API credit';
  }
  for (const secret of secretCandidates) {
    if (typeof secret === 'string' && secret.trim().length >= 6) {
      message = message.split(secret.trim()).join('[redacted]');
    }
  }
  return message.slice(0, 500);
}

export async function listFishAudioVoices({
  query,
  language,
  self = false,
  sortBy = 'score',
  pageSize = 15,
  pageNumber = 1,
  timeoutMs = 30_000,
  apiKey,
  authToken,
  authMode,
  baseUrl,
  fetchImpl = fetch,
  env = process.env,
  secretStore = null,
  signal
} = {}) {
  const safeSort = String(sortBy || 'score').trim().toLowerCase();
  if (!FISH_AUDIO_SORT_MODES.has(safeSort)) throw new Error('sortBy must be "score", "task_count", or "created_at".');
  const safePageSize = Math.max(1, Math.min(50, Math.round(Number(pageSize) || 15)));
  const safePageNumber = Math.max(1, Math.round(Number(pageNumber) || 1));
  const requestedAuth = String(authMode ?? env.FISH_AUDIO_AUTH_MODE ?? 'auto').trim().toLowerCase();
  const canReadSecrets = requestedAuth !== 'none' && typeof secretStore?.getSecret === 'function';
  const fallbackKey = canReadSecrets && requestedAuth !== 'bearer' && !apiKey && !env.FISH_AUDIO_API_KEY && !env.FISH_API_KEY
    ? await secretStore.getSecret('FISH_AUDIO_API_KEY')
    : undefined;
  const fallbackToken = canReadSecrets && requestedAuth !== 'api-key' && !authToken && !env.FISH_AUDIO_AUTH_TOKEN
    ? await secretStore.getSecret('FISH_AUDIO_AUTH_TOKEN')
    : undefined;
  const config = resolveFishAudioConfig(env, {
    apiKey: apiKey || fallbackKey || undefined,
    authToken: authToken || fallbackToken || undefined,
    authMode, transport: 'api', baseUrl
  });
  const url = new URL(config.baseUrl + '/model');
  url.searchParams.set('page_size', String(safePageSize));
  url.searchParams.set('page_number', String(safePageNumber));
  url.searchParams.set('sort_by', safeSort);
  if (typeof query === 'string' && query.trim()) url.searchParams.set('title', query.trim().slice(0, 120));
  if (typeof language === 'string' && language.trim()) url.searchParams.set('language', validateLocaleTag(language.trim()));
  if (self === true) url.searchParams.set('self', 'true');
  const headers = {};
  if (config.authorizationHeader) headers.Authorization = config.authorizationHeader;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const activeSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const response = await fetchImpl(url.toString(), { method: 'GET', headers, signal: activeSignal });
  if (!response.ok) {
    const message = await extractFishAudioErrorMessage(response, [apiKey, authToken, fallbackKey, fallbackToken]);
    throw new Error('Fish Audio model list API returned ' + response.status + ': ' + message);
  }
  const payload = await response.json();
  const items = Array.isArray(payload?.items) ? payload.items : [];
  return {
    provider: 'fish-audio',
    endpoint: config.baseUrl + '/model',
    total: Number.isFinite(payload?.total) ? payload.total : items.length,
    pageNumber: safePageNumber,
    pageSize: safePageSize,
    recommendedModels: [...FISH_AUDIO_MODELS],
    voices: items.map(v => ({
      id: typeof v?._id === 'string' ? v._id : (typeof v?.id === 'string' ? v.id : ''),
      title: typeof v?.title === 'string' ? v.title : '',
      languages: Array.isArray(v?.languages) ? v.languages.filter(x => typeof x === 'string') : [],
      tags: Array.isArray(v?.tags) ? v.tags.filter(x => typeof x === 'string').slice(0, 12) : [],
      author: typeof v?.author?.nickname === 'string' ? v.author.nickname : '',
      likeCount: Number.isFinite(v?.like_count) ? v.like_count : 0,
      taskCount: Number.isFinite(v?.task_count) ? v.task_count : 0,
      isPrivate: v?.visibility === 'private'
    })).filter(v => v.id)
  };
}

// The narration pipeline expects probeable PCM wav, and the shared silence trim
// re-encodes to pcm_s16le, so request wav from the provider rather than mp3/opus.
export async function generateFishAudioSpeech(text, { outputPath, projectRoot, signal, timeoutMs = 120_000, apiKey, authToken, authMode, transport, baseUrl, mcpUrl, mcpTool, model, voiceId, format = 'wav', sampleRate, mp3Bitrate, opusBitrate, chunkLength, latency, normalize, repetitionPenalty, normalizeLoudness, speed, volume, emotion, temperature, topP, locale, pronunciation, fetchImpl = fetch, mcpClientFactory = defaultMcpClientFactory, env = process.env, secretStore = null } = {}) {
  assertValidSpeechText(text);
  if (typeof projectRoot !== 'string' || !projectRoot.trim() || typeof outputPath !== 'string' || !outputPath.trim()) throw new Error('A projectRoot and outputPath are required for isolated speech generation.');
  const root = path.resolve(projectRoot), output = path.resolve(outputPath);
  if (!inside(root, output)) throw new Error('Speech output must remain inside the project workspace.');
  await mkdir(path.dirname(output), { recursive: true });
  const realRoot = await realpath(root), realDirectory = await realpath(path.dirname(output));
  if (!inside(realRoot, realDirectory) && realRoot !== realDirectory) throw new Error('Speech output directory escapes the project workspace.');
  const requestedAuth = String(authMode ?? env.FISH_AUDIO_AUTH_MODE ?? 'auto').trim().toLowerCase();
  const canReadSecrets = requestedAuth !== 'none' && typeof secretStore?.getSecret === 'function';
  const fallbackKey = canReadSecrets && requestedAuth !== 'bearer' && !apiKey && !env.FISH_AUDIO_API_KEY && !env.FISH_API_KEY
    ? await secretStore.getSecret('FISH_AUDIO_API_KEY')
    : undefined;
  const fallbackToken = canReadSecrets && requestedAuth !== 'api-key' && !authToken && !env.FISH_AUDIO_AUTH_TOKEN
    ? await secretStore.getSecret('FISH_AUDIO_AUTH_TOKEN')
    : undefined;
  const config = resolveFishAudioConfig(env, {
    apiKey: apiKey || fallbackKey || undefined,
    authToken: authToken || fallbackToken || undefined,
    authMode, transport, baseUrl, mcpUrl, mcpTool, model, voiceId: Array.isArray(voiceId) ? undefined : voiceId
  });
  const safeFormat = String(format || 'wav').trim().toLowerCase();
  if (!FISH_AUDIO_FORMATS.has(safeFormat)) throw new Error('format must be "wav", "mp3", "pcm", or "opus".');
  const resolvedSampleRate = sampleRate !== undefined && sampleRate !== null
    ? Number(sampleRate)
    : (safeFormat === 'opus' ? 48000 : 44100);
  if (!Number.isInteger(resolvedSampleRate) || resolvedSampleRate < 8000 || resolvedSampleRate > 48000) {
    throw new Error('sampleRate must be an integer between 8000 and 48000.');
  }
  if (mp3Bitrate !== undefined && !FISH_AUDIO_MP3_BITRATES.has(Number(mp3Bitrate))) {
    throw new Error('mp3Bitrate must be 64, 128, or 192.');
  }
  if (opusBitrate !== undefined && !FISH_AUDIO_OPUS_BITRATES.has(Number(opusBitrate))) {
    throw new Error('opusBitrate must be -1000, 24000, 32000, 48000, or 64000.');
  }
  if (chunkLength !== undefined && (!Number.isInteger(chunkLength) || chunkLength < 100 || chunkLength > 300)) {
    throw new Error('chunkLength must be an integer between 100 and 300.');
  }
  if (latency !== undefined && !FISH_AUDIO_LATENCIES.has(String(latency).trim().toLowerCase())) {
    throw new Error('latency must be "normal", "balanced", or "low".');
  }
  if (normalize !== undefined && typeof normalize !== 'boolean') {
    throw new Error('normalize must be a boolean.');
  }
  if (repetitionPenalty !== undefined && (!Number.isFinite(repetitionPenalty) || repetitionPenalty < 0.5 || repetitionPenalty > 2)) {
    throw new Error('repetitionPenalty must be a number between 0.5 and 2.');
  }
  if (normalizeLoudness !== undefined && typeof normalizeLoudness !== 'boolean') {
    throw new Error('normalizeLoudness must be a boolean.');
  }
  let referenceId = null;
  if (Array.isArray(voiceId)) {
    const cleaned = voiceId.map(v => String(v || '').trim()).filter(Boolean);
    if (!cleaned.length) throw new Error('voiceId array must contain at least one non-empty ID.');
    referenceId = cleaned;
  } else if (config.voiceId) {
    referenceId = config.voiceId;
  }
  if (speed !== undefined && (!Number.isFinite(speed) || speed < 0.5 || speed > 2)) throw new Error('prosody speed must be a number between 0.5 and 2.');
  if (volume !== undefined && (!Number.isFinite(volume) || volume < -20 || volume > 20)) throw new Error('prosody volume must be a number between -20 and 20 (dB).');
  if (temperature !== undefined && (!Number.isFinite(temperature) || temperature < 0 || temperature > 1)) throw new Error('temperature must be a number between 0 and 1.');
  if (topP !== undefined && (!Number.isFinite(topP) || topP < 0 || topP > 1)) throw new Error('topP must be a number between 0 and 1.');
  let normalizedEmotion = null;
  if (emotion !== undefined && emotion !== null && String(emotion).trim() !== '') {
    const clean = String(emotion).trim().replace(/^\[+|\]+$/g, '').trim();
    if (!EMOTION_TAG_PATTERN.test(clean)) throw new Error('emotion tag must be 1-48 simple letters, numbers, spaces, or hyphens.');
    normalizedEmotion = clean;
  }
  if (locale !== undefined) validateLocaleTag(locale);
  const pronunciationSpecs = parsePronunciationSpecs(pronunciation);
  // Provider-independent direction: pronunciation travels as rewritten text
  // (word-boundary, longest-first), locale as recorded metadata — the voice
  // reference itself carries the spoken language for Fish Audio.
  // Modern Fish Audio models (s3-pro, drama-3, s2-pro) honor inline [tag] cues.
  const rewritten = applyPronunciationToText(text, pronunciationSpecs);
  const trimmedText = rewritten.text.trim();
  const directedText = normalizedEmotion && !trimmedText.startsWith('[')
    ? `[${normalizedEmotion}] ${trimmedText}`
    : trimmedText;
  const requestBody = { text: directedText, format: safeFormat, sample_rate: resolvedSampleRate };
  if (referenceId) requestBody.reference_id = referenceId;
  if (safeFormat === 'mp3' && mp3Bitrate !== undefined) requestBody.mp3_bitrate = Number(mp3Bitrate);
  if (safeFormat === 'opus' && opusBitrate !== undefined) requestBody.opus_bitrate = Number(opusBitrate);
  if (chunkLength !== undefined) requestBody.chunk_length = chunkLength;
  if (latency !== undefined) requestBody.latency = String(latency).trim().toLowerCase();
  if (normalize !== undefined) requestBody.normalize = normalize;
  if (repetitionPenalty !== undefined) requestBody.repetition_penalty = repetitionPenalty;
  if (speed !== undefined || volume !== undefined || normalizeLoudness !== undefined) {
    requestBody.prosody = {};
    if (speed !== undefined) requestBody.prosody.speed = speed;
    if (volume !== undefined) requestBody.prosody.volume = volume;
    if (normalizeLoudness !== undefined) requestBody.prosody.normalize_loudness = normalizeLoudness;
  }
  if (temperature !== undefined) requestBody.temperature = temperature;
  if (topP !== undefined) requestBody.top_p = topP;
  const runId = process.pid + '-' + Date.now();
  const rawOutput = path.join(realDirectory, '.speech-fish-source-' + runId + '.' + safeFormat);
  const trimmedOutput = path.join(realDirectory, '.speech-fish-trimmed-' + runId + '.wav');
  try {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const activeSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    let audioBytes;
    if (config.transport === 'mcp') {
      const mcpClient = await mcpClientFactory({ mcpUrl: config.mcpUrl, authorizationHeader: config.authorizationHeader, model: config.model, signal: activeSignal });
      try {
        const result = await mcpClient.callTool({ name: config.mcpTool, arguments: { ...requestBody, model: config.model } });
        audioBytes = extractMcpAudioBytes(result);
      } finally {
        await mcpClient?.close?.();
      }
    } else {
      // The model id travels in a request header, not the JSON body (Fish Audio contract).
      const acceptByFormat = { wav: 'audio/wav', mp3: 'audio/mpeg', pcm: 'audio/L16, audio/pcm', opus: 'audio/opus, audio/ogg' };
      const headers = {
        'Content-Type': 'application/json',
        Accept: `${acceptByFormat[safeFormat] || 'audio/*'}, application/octet-stream, */*`,
        model: config.model
      };
      if (config.authorizationHeader) headers.Authorization = config.authorizationHeader;
      const response = await fetchImpl(config.ttsUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
        signal: activeSignal
      });
      if (!response.ok) {
        const message = await extractFishAudioErrorMessage(response, [apiKey, authToken, fallbackKey, fallbackToken]);
        throw new Error('Fish Audio TTS API returned ' + response.status + ': ' + message);
      }
      const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
      if (contentType.includes('application/json') || contentType.includes('text/html')) {
        const bodyPreview = (await response.text().catch(() => '')).trim().slice(0, 200);
        throw new Error(`Fish Audio TTS API returned unexpected content-type "${contentType}" instead of audio bytes: ${bodyPreview}`);
      }
      audioBytes = Buffer.from(await response.arrayBuffer());
      if (audioBytes.length === 0) throw new Error('Fish Audio returned no audio data.');
    }
    await writeFile(rawOutput, audioBytes, { flag: 'wx' });
    const sourceAudio = await probeAudio(rawOutput, { signal, label: 'Fish Audio speech' });
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', rawOutput, '-af', 'areverse,silenceremove=start_periods=1:start_duration=0.35:start_threshold=-60dB:start_silence=0.15,areverse', '-c:a', 'pcm_s16le', trimmedOutput], { cwd: realDirectory, signal, timeoutMs });
    const audio = await probeAudio(trimmedOutput, { signal, label: 'Fish Audio speech' });
    const outputStat = await stat(trimmedOutput);
    if (!outputStat.isFile() || outputStat.size === 0) throw new Error('Silence-trimmed Fish Audio output is empty.');
    await rename(trimmedOutput, output);
    const digest = createHash('sha256').update(await readFile(output)).digest('hex');
    return {
      provider: 'fish-audio',
      transport: config.transport,
      endpoint: config.transport === 'mcp' ? config.mcpUrl : config.ttsUrl,
      baseUrl: config.transport === 'api' ? config.baseUrl : null,
      mcpTool: config.transport === 'mcp' ? config.mcpTool : null,
      authMode: config.authMode,
      model: config.model,
      voiceId: Array.isArray(referenceId) ? referenceId : (referenceId ?? null),
      format: safeFormat,
      sampleRate: resolvedSampleRate,
      chunkLength: chunkLength ?? null,
      latency: latency !== undefined ? String(latency).trim().toLowerCase() : null,
      normalize: normalize ?? null,
      repetitionPenalty: repetitionPenalty ?? null,
      speed: speed ?? null,
      volume: volume ?? null,
      normalizeLoudness: normalizeLoudness ?? null,
      emotion: normalizedEmotion,
      temperature: temperature ?? null,
      topP: topP ?? null,
      locale: locale ?? null,
      pronunciationApplied: rewritten.applied,
      output,
      sha256: digest,
      byteSize: outputStat.size,
      audio,
      sourceAudioDurationSeconds: sourceAudio.durationSeconds,
      trailingSilenceTrimmed: Math.max(0, sourceAudio.durationSeconds - audio.durationSeconds),
      verified: true,
      providerTerms: { free: true, noTTFA_or_DPA: true, note: FISH_AUDIO_TERMS_NOTE }
    };
  } finally {
    await Promise.all([rm(rawOutput, { force: true }), rm(trimmedOutput, { force: true })]);
  }
}
