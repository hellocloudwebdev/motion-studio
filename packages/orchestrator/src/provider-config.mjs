import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSecretStore } from './secret-store.mjs';

// Unified provider configuration store for Motion Studio.
// Supports multiple named provider profiles per slot (LLM, image gen/search,
// video gen/search, audio, web search) while mirroring the active profile onto
// the top-level slot object for backward compatibility.
// Non-secret settings live in providers.json inside configDir (mode 0600).
// API keys and bearer tokens live EXCLUSIVELY in createSecretStore() and are
// never written to providers.json or echoed back in summaries.

const DEFAULT_CONFIG_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const AUTH_MODES = new Set(['auto', 'api-key', 'bearer', 'none']);
const TRANSPORTS = new Set(['api', 'mcp']);
const MCP_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_.:-]{1,100}$/;
const ENTRY_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const HEADER_NAME_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const FORBIDDEN_CUSTOM_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'keep-alive', 'te', 'trailer', 'proxy-authorization']);
const SECRET_HEADER_HINT = /(auth|key|token|secret|cookie|signature|password)/i;

export const PROVIDER_SLOTS = [
  {
    id: 'llm',
    group: 'ai',
    label: 'AI Planning, Chat & Agent Harness',
    description: 'Powers the built-in Motion Studio chat harness, brief/direction/script stages, and optional critique.',
    providers: ['openrouter', 'anthropic', 'gemini', 'openai-compatible', 'ollama', 'lm-studio', 'custom'],
    defaultProvider: 'openrouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/free',
    supportsTransport: false,
    supportsVoice: false,
    supportsOptIn: false,
    envBaseUrl: 'MOTION_STUDIO_LLM_BASE_URL',
    envModel: 'MOTION_STUDIO_MODEL',
    apiKeySecret: 'OPENROUTER_API_KEY',
    authTokenSecret: 'LLM_AUTH_TOKEN',
    envApiKeyFallback: ['OPENROUTER_API_KEY', 'LLM_API_KEY']
  },
  {
    id: 'image-gen',
    group: 'images',
    label: 'Image Generation',
    description: 'Generates visual assets via OpenRouter or a custom HTTP image-generation endpoint.',
    providers: ['openrouter', 'custom', 'local-gradient'],
    defaultProvider: 'openrouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash-image',
    supportsTransport: false,
    supportsVoice: false,
    supportsOptIn: true,
    envBaseUrl: 'IMAGE_GEN_BASE_URL',
    envModel: 'OPENROUTER_IMAGE_MODEL',
    apiKeySecret: 'OPENROUTER_API_KEY',
    authTokenSecret: 'IMAGE_GEN_AUTH_TOKEN',
    envApiKeyFallback: ['IMAGE_GEN_API_KEY', 'OPENROUTER_API_KEY']
  },
  {
    id: 'image-search',
    group: 'images',
    label: 'Image Finding / Stock',
    description: 'Searches stock or custom image libraries (opt-in; downloaded assets stay rights-unknown).',
    providers: ['pexels', 'unsplash', 'custom'],
    defaultProvider: 'pexels',
    defaultBaseUrl: 'https://api.pexels.com/v1/search',
    defaultModel: '',
    supportsTransport: false,
    supportsVoice: false,
    supportsOptIn: true,
    envBaseUrl: 'IMAGE_SEARCH_BASE_URL',
    envModel: 'IMAGE_SEARCH_MODEL',
    apiKeySecret: 'IMAGE_SEARCH_API_KEY',
    authTokenSecret: 'IMAGE_SEARCH_AUTH_TOKEN',
    envApiKeyFallback: ['IMAGE_SEARCH_API_KEY', 'PEXELS_API_KEY']
  },
  {
    id: 'video-gen',
    group: 'video',
    label: 'Video Generation',
    description: 'Generates local motion-gradient clips by default or calls a custom video-generation API.',
    providers: ['local-gradient', 'custom'],
    defaultProvider: 'local-gradient',
    defaultBaseUrl: '',
    defaultModel: '',
    supportsTransport: false,
    supportsVoice: false,
    supportsOptIn: true,
    envBaseUrl: 'VIDEO_GEN_BASE_URL',
    envModel: 'VIDEO_GEN_MODEL',
    apiKeySecret: 'VIDEO_GEN_API_KEY',
    authTokenSecret: 'VIDEO_GEN_AUTH_TOKEN',
    envApiKeyFallback: ['VIDEO_GEN_API_KEY']
  },
  {
    id: 'video-search',
    group: 'video',
    label: 'Video Finding / Stock',
    description: 'Searches Pexels or a custom stock-video endpoint (opt-in; requires license verification).',
    providers: ['pexels', 'custom'],
    defaultProvider: 'pexels',
    defaultBaseUrl: 'https://api.pexels.com/videos/search',
    defaultModel: '',
    supportsTransport: false,
    supportsVoice: false,
    supportsOptIn: true,
    envBaseUrl: 'VIDEO_SEARCH_BASE_URL',
    envModel: 'VIDEO_SEARCH_MODEL',
    apiKeySecret: 'PEXELS_API_KEY',
    authTokenSecret: 'VIDEO_SEARCH_AUTH_TOKEN',
    envApiKeyFallback: ['VIDEO_SEARCH_API_KEY', 'PEXELS_API_KEY']
  },
  {
    id: 'audio',
    group: 'audio',
    label: 'Audio & Narration (TTS)',
    description: 'Defaults to Fish Audio MCP (https://api.fish.audio/mcp). Switch between MCP and API for Fish Audio or custom providers, or use local offline TTS.',
    providers: ['fish-audio', 'local', 'custom'],
    defaultProvider: 'fish-audio',
    defaultBaseUrl: 'https://api.fish.audio',
    defaultModel: 's3-pro-free',
    defaultTransport: 'mcp',
    defaultMcpUrl: 'https://api.fish.audio/mcp',
    defaultMcpTool: 'text_to_speech',
    supportsTransport: true,
    supportsVoice: true,
    supportsOptIn: false,
    envBaseUrl: 'FISH_AUDIO_BASE_URL',
    envModel: 'FISH_AUDIO_MODEL',
    apiKeySecret: 'FISH_AUDIO_API_KEY',
    authTokenSecret: 'FISH_AUDIO_AUTH_TOKEN',
    envApiKeyFallback: ['FISH_AUDIO_API_KEY', 'FISH_API_KEY']
  },
  {
    id: 'web-search',
    group: 'ai',
    label: 'Web Search & Research',
    description: 'Opt-in web search for factual research stages via OpenRouter or a custom search endpoint.',
    providers: ['openrouter', 'custom'],
    defaultProvider: 'openrouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1/responses',
    defaultModel: 'openrouter/free',
    supportsTransport: false,
    supportsVoice: false,
    supportsOptIn: true,
    envBaseUrl: 'WEB_SEARCH_BASE_URL',
    envModel: 'WEB_SEARCH_MODEL',
    apiKeySecret: 'WEB_SEARCH_API_KEY',
    authTokenSecret: 'WEB_SEARCH_AUTH_TOKEN',
    envApiKeyFallback: ['WEB_SEARCH_API_KEY', 'OPENROUTER_API_KEY']
  }
];

const SLOT_MAP = new Map(PROVIDER_SLOTS.map(slot => [slot.id, slot]));
const DEFAULT_PUBLIC_HOSTS = new Set(['api.fish.audio', 'openrouter.ai', 'api.pexels.com', 'api.unsplash.com']);

export function getProviderSlot(slotId) {
  const slot = SLOT_MAP.get(slotId);
  if (!slot) throw new Error('Unknown provider slot: ' + String(slotId) + '. Expected one of: ' + [...SLOT_MAP.keys()].join(', '));
  return slot;
}

export function validateProviderUrl(rawUrl, { label = 'Provider URL', allowEmpty = false } = {}) {
  if (rawUrl === undefined || rawUrl === null || String(rawUrl).trim() === '') {
    if (allowEmpty) return '';
    throw new Error(label + ' must be a non-empty URL string.');
  }
  let parsed;
  try { parsed = new URL(String(rawUrl).trim()); }
  catch { throw new Error(label + ' must be a valid HTTP(S) URL.'); }
  if (parsed.username || parsed.password) throw new Error(label + ' must not contain embedded credentials.');
  if (parsed.search || parsed.hash) throw new Error(label + ' must not contain query strings or fragments.');
  const host = parsed.hostname.toLowerCase();
  if (host.startsWith('169.254.') || host === 'metadata.google.internal') {
    throw new Error(label + ' cannot target link-local metadata endpoints.');
  }
  const isLoopback = LOOPBACK_HOSTS.has(host);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error(label + ' must use https:// (http:// is allowed only for localhost/127.0.0.1/[::1]).');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function providersFilePath(configDir = DEFAULT_CONFIG_DIR()) {
  return path.join(configDir, 'providers.json');
}

export async function loadProviderConfig({ configDir = DEFAULT_CONFIG_DIR() } = {}) {
  try {
    const raw = await readFile(providersFilePath(configDir), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && parsed.slots && typeof parsed.slots === 'object'
      ? { schemaVersion: '1.0', slots: parsed.slots }
      : { schemaVersion: '1.0', slots: {} };
  } catch (error) {
    if (error.code === 'ENOENT') return { schemaVersion: '1.0', slots: {} };
    throw error;
  }
}

function assertValidEntryId(id) {
  const clean = String(id || '').trim().toLowerCase();
  if (!ENTRY_ID_PATTERN.test(clean)) {
    throw new Error('Provider profile ID must be 1-40 lowercase letters, digits, underscores, or hyphens.');
  }
  return clean;
}

function slugifyEntryId(label, provider, existingIds) {
  const base = String(label || provider || 'provider').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'provider';
  if (!existingIds.has(base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base.slice(0, 36)}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `${base.slice(0, 30)}-${randomBytes(3).toString('hex')}`;
}

function pickFlatFields(meta, obj = {}) {
  const out = {};
  if (obj.provider !== undefined) out.provider = obj.provider;
  if (obj.baseUrl !== undefined) out.baseUrl = obj.baseUrl;
  if (obj.model !== undefined) out.model = obj.model;
  if (obj.authMode !== undefined) out.authMode = obj.authMode;
  if (obj.enabled !== undefined) out.enabled = obj.enabled;
  if (meta.id === 'llm') {
    if (obj.customHeaders !== undefined) out.customHeaders = obj.customHeaders;
    if (obj.temperature !== undefined) out.temperature = obj.temperature;
    if (obj.maxTokens !== undefined) out.maxTokens = obj.maxTokens;
  }
  if (meta.supportsTransport) {
    if (obj.transport !== undefined) out.transport = obj.transport;
    if (obj.mcpUrl !== undefined) out.mcpUrl = obj.mcpUrl;
    if (obj.mcpTool !== undefined) out.mcpTool = obj.mcpTool;
  }
  if (meta.supportsVoice && obj.voiceId !== undefined) out.voiceId = obj.voiceId;
  return out;
}

function normalizeSlotState(meta, rawSlot) {
  if (!rawSlot || typeof rawSlot !== 'object') {
    return { activeEntryId: 'default', entries: [] };
  }
  if (Array.isArray(rawSlot.entries) && rawSlot.entries.length > 0) {
    const entries = rawSlot.entries
      .filter(e => e && typeof e === 'object' && ENTRY_ID_PATTERN.test(String(e.id || '')))
      .map(e => ({
        id: String(e.id),
        label: String(e.label || e.provider || e.id).trim().slice(0, 80) || String(e.id),
        ...pickFlatFields(meta, e)
      }));
    if (entries.length > 0) {
      const activeId = entries.some(e => e.id === rawSlot.activeEntryId) ? rawSlot.activeEntryId : entries[0].id;
      return { activeEntryId: activeId, entries };
    }
  }
  const flat = pickFlatFields(meta, rawSlot);
  if (Object.keys(flat).length === 0) return { activeEntryId: 'default', entries: [] };
  return {
    activeEntryId: 'default',
    entries: [{
      id: 'default',
      label: String(rawSlot.label || 'Default').trim().slice(0, 80) || 'Default',
      ...flat
    }]
  };
}

function serializeSlotState(meta, state) {
  if (!state.entries.length) return undefined;
  const active = state.entries.find(e => e.id === state.activeEntryId) || state.entries[0];
  return {
    ...pickFlatFields(meta, active),
    activeEntryId: active.id,
    entries: state.entries.map(e => ({
      id: e.id,
      label: e.label || e.provider || e.id,
      ...pickFlatFields(meta, e)
    }))
  };
}

async function writeProvidersFile(nextSlots, configDir = DEFAULT_CONFIG_DIR()) {
  const cleaned = {};
  for (const [k, v] of Object.entries(nextSlots)) {
    if (v !== undefined) cleaned[k] = v;
  }
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const target = providersFilePath(configDir);
  const tmp = target + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(tmp, JSON.stringify({ schemaVersion: '1.1', updatedAt: new Date().toISOString(), slots: cleaned }, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, target);
    await chmod(target, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function normalizeSlotPatch(slotId, patch = {}, { existingBaseUrl } = {}) {
  const slot = getProviderSlot(slotId);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Settings for slot "' + slotId + '" must be an object.');
  }
  const out = {};
  if (patch.label !== undefined) {
    const label = String(patch.label).trim();
    if (label.length > 80) throw new Error(slot.label + ' profile label must be at most 80 characters.');
    if (label) out.label = label;
  }
  if (patch.provider !== undefined) {
    const provider = String(patch.provider).trim();
    if (!slot.providers.includes(provider)) {
      throw new Error('Invalid provider "' + provider + '" for slot "' + slotId + '". Allowed: ' + slot.providers.join(', '));
    }
    out.provider = provider;
  }
  if (patch.baseUrl !== undefined) {
    out.baseUrl = validateProviderUrl(patch.baseUrl, { label: slot.label + ' baseUrl', allowEmpty: true });
  }
  if (patch.model !== undefined) {
    const model = String(patch.model).trim();
    if (model.length > 200) throw new Error(slot.label + ' model must be at most 200 characters.');
    out.model = model;
  }
  if (patch.authMode !== undefined) {
    const mode = String(patch.authMode).trim().toLowerCase();
    if (!AUTH_MODES.has(mode)) throw new Error('authMode must be auto, api-key, bearer, or none.');
    if (mode === 'none') {
      const candidateUrl = out.baseUrl !== undefined ? out.baseUrl : (existingBaseUrl !== undefined ? existingBaseUrl : slot.defaultBaseUrl);
      if (candidateUrl) {
        const host = new URL(candidateUrl).hostname.toLowerCase();
        if (DEFAULT_PUBLIC_HOSTS.has(host)) {
          throw new Error('authMode "none" is not allowed against default public host ' + host + '.');
        }
      }
    }
    out.authMode = mode;
  }
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') throw new Error(slot.label + ' enabled must be a boolean.');
    out.enabled = patch.enabled;
  }
  if (slot.supportsTransport) {
    if (patch.transport !== undefined) {
      const t = String(patch.transport).trim().toLowerCase();
      if (!TRANSPORTS.has(t)) throw new Error('transport must be "api" or "mcp".');
      out.transport = t;
    }
    if (patch.mcpUrl !== undefined) {
      out.mcpUrl = validateProviderUrl(patch.mcpUrl, { label: slot.label + ' mcpUrl', allowEmpty: true });
    }
    if (patch.mcpTool !== undefined) {
      const tool = String(patch.mcpTool).trim();
      if (tool && !MCP_TOOL_NAME_PATTERN.test(tool)) throw new Error('mcpTool name is invalid.');
      out.mcpTool = tool;
    }
  }
  if (slot.supportsVoice && patch.voiceId !== undefined) {
    const voiceId = String(patch.voiceId).trim();
    if (voiceId.length > 160) throw new Error('voiceId must be at most 160 characters.');
    out.voiceId = voiceId;
  }
  if (slot.id === 'llm') {
    if (patch.customHeaders !== undefined) {
      if (patch.customHeaders === null || patch.customHeaders === '') {
        out.customHeaders = {};
      } else if (typeof patch.customHeaders === 'object' && !Array.isArray(patch.customHeaders)) {
        const entries = Object.entries(patch.customHeaders);
        if (entries.length > 12) throw new Error('customHeaders supports at most 12 headers.');
        const cleanHeaders = {};
        for (const [rawName, rawVal] of entries) {
          const name = String(rawName || '').trim();
          const val = String(rawVal ?? '').trim();
          if (!HEADER_NAME_PATTERN.test(name)) throw new Error(`Invalid custom header name: "${name}".`);
          if (FORBIDDEN_CUSTOM_HEADERS.has(name.toLowerCase())) throw new Error(`Header "${name}" cannot be overridden.`);
          if (/[\0\r\n]/.test(val) || val.length > 512) throw new Error(`Invalid value for custom header "${name}".`);
          if (val) cleanHeaders[name] = val;
        }
        out.customHeaders = cleanHeaders;
      } else {
        throw new Error('customHeaders must be a JSON object of header names to values.');
      }
    }
    if (patch.temperature !== undefined && patch.temperature !== '' && patch.temperature !== null) {
      const temp = Number(patch.temperature);
      if (!Number.isFinite(temp) || temp < 0 || temp > 2) throw new Error('temperature must be between 0 and 2.');
      out.temperature = Number(temp.toFixed(2));
    }
    if (patch.maxTokens !== undefined && patch.maxTokens !== '' && patch.maxTokens !== null) {
      const mt = Number(patch.maxTokens);
      if (!Number.isInteger(mt) || mt < 64 || mt > 65536) throw new Error('maxTokens must be an integer between 64 and 65536.');
      out.maxTokens = mt;
    }
  }
  return out;
}

function maskCustomHeaders(headers) {
  if (!headers || typeof headers !== 'object') return {};
  const masked = {};
  for (const [k, v] of Object.entries(headers)) {
    masked[k] = SECRET_HEADER_HINT.test(k) ? '••••••••' : String(v);
  }
  return masked;
}

async function resolveSecretPresence(secretNames, { env, secretStore, vaultFirst = true }) {
  if (vaultFirst && typeof secretStore?.getSecret === 'function') {
    for (const secretName of secretNames) {
      const val = await secretStore.getSecret(secretName);
      if (typeof val === 'string' && val.trim().length > 0) {
        return { configured: true, source: secretStore.backend || 'secret-store', secretName };
      }
    }
  }
  for (const envName of secretNames) {
    if (typeof env?.[envName] === 'string' && env[envName].trim().length > 0) {
      return { configured: true, source: 'env', secretName: envName };
    }
  }
  if (!vaultFirst && typeof secretStore?.getSecret === 'function') {
    for (const secretName of secretNames) {
      const val = await secretStore.getSecret(secretName);
      if (typeof val === 'string' && val.trim().length > 0) {
        return { configured: true, source: secretStore.backend || 'secret-store', secretName };
      }
    }
  }
  return { configured: false, source: null, secretName: secretNames[0] || null };
}

function secretNamesForSlot(meta, provider) {
  if (meta.id === 'llm' && provider && provider !== 'openrouter') {
    const provKey = 'LLM_' + String(provider).toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_API_KEY';
    return {
      apiKeySecret: provKey,
      envApiKeyFallback: [provKey, 'LLM_API_KEY'],
      vaultApiKeyFallback: [provKey, 'LLM_API_KEY', meta.apiKeySecret]
    };
  }
  return {
    apiKeySecret: meta.apiKeySecret,
    envApiKeyFallback: meta.envApiKeyFallback,
    vaultApiKeyFallback: meta.envApiKeyFallback
  };
}

function secretNamesForEntry(meta, entryId, provider) {
  const legacy = secretNamesForSlot(meta, provider);
  if (!entryId || entryId === 'default') {
    return {
      apiKeySecret: legacy.apiKeySecret,
      authTokenSecret: meta.authTokenSecret,
      envApiKeyFallback: legacy.envApiKeyFallback,
      vaultApiKeyFallback: legacy.vaultApiKeyFallback,
      vaultAuthTokenFallback: [meta.authTokenSecret],
      envAuthTokenFallback: [meta.authTokenSecret]
    };
  }
  const slotTag = meta.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  const entryTag = String(entryId).toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  const apiKeySecret = `SLOT_${slotTag}_${entryTag}_API_KEY`;
  const authTokenSecret = `SLOT_${slotTag}_${entryTag}_AUTH_TOKEN`;
  return {
    apiKeySecret,
    authTokenSecret,
    envApiKeyFallback: [],
    vaultApiKeyFallback: [apiKeySecret],
    vaultAuthTokenFallback: [authTokenSecret],
    envAuthTokenFallback: []
  };
}

function defaultEnabledForSlot(meta, env) {
  return !meta.supportsOptIn
    || (meta.id === 'video-search' && env.MOTION_STUDIO_ENABLE_STOCK_SEARCH === 'true')
    || (meta.id === 'web-search' && env.MOTION_STUDIO_ENABLE_WEB_SEARCH === 'true');
}

async function resolveEntrySummary(meta, entry, { activeEntryId, isSynthetic, env, store }) {
  const provider = entry.provider || meta.defaultProvider;
  const keyMeta = secretNamesForEntry(meta, entry.id, provider);
  const apiKeyVault = await resolveSecretPresence(keyMeta.vaultApiKeyFallback, { env: {}, secretStore: store, vaultFirst: true });
  const apiKeyStatus = apiKeyVault.configured
    ? apiKeyVault
    : await resolveSecretPresence(keyMeta.envApiKeyFallback, { env, secretStore: null, vaultFirst: false });
  const tokenVault = await resolveSecretPresence(keyMeta.vaultAuthTokenFallback, { env: {}, secretStore: store, vaultFirst: true });
  const tokenStatus = tokenVault.configured
    ? tokenVault
    : await resolveSecretPresence(keyMeta.envAuthTokenFallback, { env, secretStore: null, vaultFirst: false });
  const isDefault = entry.id === 'default';
  return {
    id: entry.id,
    label: entry.label || (isDefault ? 'Default' : provider),
    provider,
    baseUrl: entry.baseUrl !== undefined ? entry.baseUrl : (isDefault ? (env[meta.envBaseUrl] || meta.defaultBaseUrl) : ''),
    model: entry.model !== undefined ? entry.model : (isDefault ? (env[meta.envModel] || meta.defaultModel) : ''),
    authMode: entry.authMode || (isDefault && meta.id === 'audio' ? (env.FISH_AUDIO_AUTH_MODE || 'auto') : 'auto'),
    enabled: entry.enabled !== undefined ? entry.enabled : (isDefault ? defaultEnabledForSlot(meta, env) : !meta.supportsOptIn),
    ...(meta.supportsTransport ? {
      transport: entry.transport || (isDefault ? (env.FISH_AUDIO_TRANSPORT || meta.defaultTransport || 'api') : (provider === 'fish-audio' ? (meta.defaultTransport || 'api') : 'api')),
      mcpUrl: entry.mcpUrl !== undefined
        ? entry.mcpUrl
        : (isDefault ? (env.FISH_AUDIO_MCP_URL || (provider === 'fish-audio' ? (meta.defaultMcpUrl || '') : '')) : (provider === 'fish-audio' ? (meta.defaultMcpUrl || '') : '')),
      mcpTool: entry.mcpTool !== undefined ? entry.mcpTool : (isDefault ? (env.FISH_AUDIO_MCP_TOOL || meta.defaultMcpTool || 'text_to_speech') : (meta.defaultMcpTool || 'text_to_speech'))
    } : {}),
    ...(meta.supportsVoice ? { voiceId: entry.voiceId !== undefined ? entry.voiceId : (isDefault ? (env.FISH_AUDIO_VOICE_ID || '') : '') } : {}),
    ...(meta.id === 'llm' ? {
      customHeaders: maskCustomHeaders(entry.customHeaders),
      customHeaderNames: entry.customHeaders && typeof entry.customHeaders === 'object' ? Object.keys(entry.customHeaders) : [],
      temperature: entry.temperature ?? 0.2,
      maxTokens: entry.maxTokens ?? 4096
    } : {}),
    apiKeySecretName: keyMeta.apiKeySecret,
    authTokenSecretName: keyMeta.authTokenSecret,
    hasApiKey: apiKeyStatus.configured,
    apiKeySource: apiKeyStatus.source,
    hasAuthToken: tokenStatus.configured,
    authTokenSource: tokenStatus.source,
    isActive: entry.id === activeEntryId,
    persisted: !isSynthetic
  };
}

export async function getProviderSummary({ configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null } = {}) {
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const config = await loadProviderConfig({ configDir });
  const slots = [];
  for (const meta of PROVIDER_SLOTS) {
    const state = normalizeSlotState(meta, config.slots[meta.id]);
    const hasPersisted = state.entries.length > 0;
    const rawEntries = hasPersisted ? state.entries : [{ id: 'default', label: 'Default' }];
    const activeEntryId = hasPersisted ? state.activeEntryId : 'default';
    const entries = [];
    for (const entry of rawEntries) {
      entries.push(await resolveEntrySummary(meta, entry, { activeEntryId, isSynthetic: !hasPersisted, env, store }));
    }
    const active = entries.find(e => e.isActive) || entries[0];
    slots.push({
      id: meta.id,
      group: meta.group,
      label: meta.label,
      description: meta.description,
      providers: meta.providers,
      supportsTransport: meta.supportsTransport,
      supportsVoice: meta.supportsVoice,
      supportsOptIn: meta.supportsOptIn,
      defaultBaseUrl: meta.defaultBaseUrl,
      defaultModel: meta.defaultModel,
      ...(meta.supportsTransport ? {
        defaultTransport: meta.defaultTransport || 'api',
        defaultMcpUrl: meta.defaultMcpUrl || '',
        defaultMcpTool: meta.defaultMcpTool || 'text_to_speech'
      } : {}),
      provider: active.provider,
      baseUrl: active.baseUrl,
      model: active.model,
      authMode: active.authMode,
      enabled: active.enabled,
      ...(meta.supportsTransport ? {
        transport: active.transport,
        mcpUrl: active.mcpUrl,
        mcpTool: active.mcpTool
      } : {}),
      ...(meta.supportsVoice ? { voiceId: active.voiceId } : {}),
      ...(meta.id === 'llm' ? {
        customHeaders: active.customHeaders || {},
        customHeaderNames: active.customHeaderNames || [],
        temperature: active.temperature ?? 0.2,
        maxTokens: active.maxTokens ?? 4096
      } : {}),
      apiKeySecretName: active.apiKeySecretName,
      authTokenSecretName: active.authTokenSecretName,
      hasApiKey: active.hasApiKey,
      apiKeySource: active.apiKeySource,
      hasAuthToken: active.hasAuthToken,
      authTokenSource: active.authTokenSource,
      activeEntryId: active.id,
      activeLabel: active.label,
      entries,
      secretBackend: store.backend
    });
  }
  return { schemaVersion: '1.1', secretBackend: store.backend, slots };
}

export async function saveProviderSettings(updates, { configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null } = {}) {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    throw new Error('Provider settings update must be an object keyed by slot id (or { slots: { ... } }).');
  }
  const incoming = updates.slots && typeof updates.slots === 'object' ? updates.slots : updates;
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const current = await loadProviderConfig({ configDir });
  const nextSlots = { ...current.slots };

  for (const [slotId, rawPatch] of Object.entries(incoming)) {
    const meta = getProviderSlot(slotId);
    const state = normalizeSlotState(meta, nextSlots[slotId]);
    const targetId = state.entries.length ? state.activeEntryId : 'default';
    const existingIdx = state.entries.findIndex(e => e.id === targetId);
    const existing = existingIdx >= 0 ? state.entries[existingIdx] : { id: targetId, label: 'Default' };
    const cleaned = normalizeSlotPatch(slotId, rawPatch, { existingBaseUrl: existing.baseUrl });
    if (meta.id === 'llm' && cleaned.customHeaders && existing.customHeaders) {
      for (const [hk, hv] of Object.entries(cleaned.customHeaders)) {
        if (hv === '••••••••' && existing.customHeaders[hk]) cleaned.customHeaders[hk] = existing.customHeaders[hk];
      }
    }
    const nextEntry = { ...existing, ...cleaned, id: targetId, label: cleaned.label || existing.label || 'Default' };
    if (existingIdx >= 0) state.entries[existingIdx] = nextEntry;
    else state.entries.push(nextEntry);
    state.activeEntryId = targetId;
    nextSlots[slotId] = serializeSlotState(meta, state);
    const keyMeta = secretNamesForEntry(meta, targetId, nextEntry.provider || meta.defaultProvider);
    if (typeof rawPatch.apiKey === 'string' && rawPatch.apiKey.trim()) {
      await store.setSecret(keyMeta.apiKeySecret, rawPatch.apiKey.trim());
    }
    if (typeof rawPatch.authToken === 'string' && rawPatch.authToken.trim()) {
      await store.setSecret(keyMeta.authTokenSecret, rawPatch.authToken.trim());
    }
  }

  await writeProvidersFile(nextSlots, configDir);
  return getProviderSummary({ configDir, env, secretStore: store });
}

export async function saveProviderEntry(slotId, entryInput = {}, { configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null } = {}) {
  const meta = getProviderSlot(slotId);
  if (!entryInput || typeof entryInput !== 'object' || Array.isArray(entryInput)) {
    throw new Error('Provider profile payload must be an object.');
  }
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const current = await loadProviderConfig({ configDir });
  const nextSlots = { ...current.slots };
  const state = normalizeSlotState(meta, nextSlots[slotId]);
  const existingIds = new Set(state.entries.map(e => e.id));
  const entryId = entryInput.id !== undefined && String(entryInput.id).trim() !== ''
    ? assertValidEntryId(entryInput.id)
    : slugifyEntryId(entryInput.label, entryInput.provider || meta.defaultProvider, existingIds);

  const existingIdx = state.entries.findIndex(e => e.id === entryId);
  const existing = existingIdx >= 0 ? state.entries[existingIdx] : { id: entryId };
  const cleaned = normalizeSlotPatch(slotId, entryInput, { existingBaseUrl: existing.baseUrl });
  if (meta.id === 'llm' && cleaned.customHeaders && existing.customHeaders) {
    for (const [hk, hv] of Object.entries(cleaned.customHeaders)) {
      if (hv === '••••••••' && existing.customHeaders[hk]) cleaned.customHeaders[hk] = existing.customHeaders[hk];
    }
  }
  const nextProvider = cleaned.provider || existing.provider || meta.defaultProvider;
  const nextEntry = {
    ...existing,
    ...cleaned,
    id: entryId,
    provider: nextProvider,
    label: cleaned.label || existing.label || (entryId === 'default' ? 'Default' : nextProvider)
  };
  if (existingIdx >= 0) state.entries[existingIdx] = nextEntry;
  else state.entries.push(nextEntry);

  if (entryInput.activate === true || state.entries.length === 1) {
    state.activeEntryId = entryId;
  }
  nextSlots[slotId] = serializeSlotState(meta, state);

  const keyMeta = secretNamesForEntry(meta, entryId, nextProvider);
  if (typeof entryInput.apiKey === 'string' && entryInput.apiKey.trim()) {
    await store.setSecret(keyMeta.apiKeySecret, entryInput.apiKey.trim());
  }
  if (typeof entryInput.authToken === 'string' && entryInput.authToken.trim()) {
    await store.setSecret(keyMeta.authTokenSecret, entryInput.authToken.trim());
  }

  await writeProvidersFile(nextSlots, configDir);
  return getProviderSummary({ configDir, env, secretStore: store });
}

export async function activateProviderEntry(slotId, entryId, { configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null } = {}) {
  const meta = getProviderSlot(slotId);
  const safeId = assertValidEntryId(entryId);
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const current = await loadProviderConfig({ configDir });
  const nextSlots = { ...current.slots };
  const state = normalizeSlotState(meta, nextSlots[slotId]);
  if (!state.entries.some(e => e.id === safeId)) {
    throw new Error('Unknown provider profile "' + safeId + '" in slot "' + slotId + '".');
  }
  state.activeEntryId = safeId;
  nextSlots[slotId] = serializeSlotState(meta, state);
  await writeProvidersFile(nextSlots, configDir);
  return getProviderSummary({ configDir, env, secretStore: store });
}

export async function deleteProviderEntry(slotId, entryId, { configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null } = {}) {
  const meta = getProviderSlot(slotId);
  const safeId = assertValidEntryId(entryId);
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const current = await loadProviderConfig({ configDir });
  const nextSlots = { ...current.slots };
  const state = normalizeSlotState(meta, nextSlots[slotId]);
  const target = state.entries.find(e => e.id === safeId);
  if (!target) {
    throw new Error('Unknown provider profile "' + safeId + '" in slot "' + slotId + '".');
  }
  const keyMeta = secretNamesForEntry(meta, safeId, target.provider || meta.defaultProvider);
  await store.deleteSecret(keyMeta.apiKeySecret).catch(() => {});
  if (safeId === 'default' && keyMeta.apiKeySecret !== meta.apiKeySecret) {
    await store.deleteSecret(meta.apiKeySecret).catch(() => {});
  }
  await store.deleteSecret(keyMeta.authTokenSecret).catch(() => {});

  state.entries = state.entries.filter(e => e.id !== safeId);
  if (state.entries.length === 0) {
    delete nextSlots[slotId];
  } else {
    if (state.activeEntryId === safeId) state.activeEntryId = state.entries[0].id;
    nextSlots[slotId] = serializeSlotState(meta, state);
  }
  await writeProvidersFile(nextSlots, configDir);
  return getProviderSummary({ configDir, env, secretStore: store });
}

export async function deleteProviderSecret(slotId, kind = 'apiKey', { configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null, entryId = null } = {}) {
  const meta = getProviderSlot(slotId);
  if (kind !== 'apiKey' && kind !== 'authToken' && kind !== 'all') {
    throw new Error('Secret kind must be "apiKey", "authToken", or "all".');
  }
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const current = await loadProviderConfig({ configDir });
  const state = normalizeSlotState(meta, current.slots[slotId]);
  const targetId = entryId ? assertValidEntryId(entryId) : (state.entries.length ? state.activeEntryId : 'default');
  const target = state.entries.find(e => e.id === targetId);
  const keyMeta = secretNamesForEntry(meta, targetId, target?.provider || meta.defaultProvider);
  if (kind === 'apiKey' || kind === 'all') {
    await store.deleteSecret(keyMeta.apiKeySecret);
    if (targetId === 'default' && keyMeta.apiKeySecret !== meta.apiKeySecret) await store.deleteSecret(meta.apiKeySecret);
  }
  if (kind === 'authToken' || kind === 'all') await store.deleteSecret(keyMeta.authTokenSecret);
  return getProviderSummary({ configDir, env, secretStore: store });
}

export async function resolveProviderSlotRuntime(slotId, { configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null, entryId = null } = {}) {
  const meta = getProviderSlot(slotId);
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const config = await loadProviderConfig({ configDir });
  const state = normalizeSlotState(meta, config.slots[slotId]);
  let saved = {};
  let resolvedEntryId = 'default';
  if (entryId) {
    const safeId = assertValidEntryId(entryId);
    const found = state.entries.find(e => e.id === safeId);
    if (!found) throw new Error('Unknown provider profile "' + safeId + '" in slot "' + slotId + '".');
    saved = found;
    resolvedEntryId = found.id;
  } else if (state.entries.length) {
    const active = state.entries.find(e => e.id === state.activeEntryId) || state.entries[0];
    saved = active;
    resolvedEntryId = active.id;
  }
  const isDefault = resolvedEntryId === 'default';
  const activeProvider = saved.provider || meta.defaultProvider;
  const keyMeta = secretNamesForEntry(meta, resolvedEntryId, activeProvider);
  const apiKeyVault = await resolveSecretPresence(keyMeta.vaultApiKeyFallback, { env: {}, secretStore: store, vaultFirst: true });
  const apiKeyStatus = apiKeyVault.configured
    ? apiKeyVault
    : await resolveSecretPresence(keyMeta.envApiKeyFallback, { env, secretStore: null, vaultFirst: false });
  const tokenVault = await resolveSecretPresence(keyMeta.vaultAuthTokenFallback, { env: {}, secretStore: store, vaultFirst: true });
  const tokenStatus = tokenVault.configured
    ? tokenVault
    : await resolveSecretPresence(keyMeta.envAuthTokenFallback, { env, secretStore: null, vaultFirst: false });
  const apiKey = apiKeyStatus.configured
    ? (apiKeyStatus.source === 'env' ? env[apiKeyStatus.secretName] : await store.getSecret(apiKeyStatus.secretName))
    : undefined;
  const authToken = tokenStatus.configured
    ? (tokenStatus.source === 'env' ? env[tokenStatus.secretName] : await store.getSecret(tokenStatus.secretName))
    : undefined;
  return {
    id: meta.id,
    entryId: resolvedEntryId,
    label: saved.label || (isDefault ? 'Default' : activeProvider),
    provider: activeProvider,
    baseUrl: saved.baseUrl !== undefined ? saved.baseUrl : (isDefault ? (env[meta.envBaseUrl] || meta.defaultBaseUrl) : ''),
    model: saved.model !== undefined ? saved.model : (isDefault ? (env[meta.envModel] || meta.defaultModel) : ''),
    authMode: saved.authMode || 'auto',
    enabled: saved.enabled !== undefined ? saved.enabled : !meta.supportsOptIn,
    ...(meta.supportsTransport ? {
      transport: saved.transport || (isDefault ? (env.FISH_AUDIO_TRANSPORT || meta.defaultTransport || 'api') : (activeProvider === 'fish-audio' ? (meta.defaultTransport || 'api') : 'api')),
      mcpUrl: saved.mcpUrl !== undefined
        ? saved.mcpUrl
        : (isDefault ? (env.FISH_AUDIO_MCP_URL || (activeProvider === 'fish-audio' ? (meta.defaultMcpUrl || '') : '')) : (activeProvider === 'fish-audio' ? (meta.defaultMcpUrl || '') : '')),
      mcpTool: saved.mcpTool !== undefined ? saved.mcpTool : (isDefault ? (env.FISH_AUDIO_MCP_TOOL || meta.defaultMcpTool || 'text_to_speech') : (meta.defaultMcpTool || 'text_to_speech'))
    } : {}),
    ...(meta.supportsVoice ? { voiceId: saved.voiceId !== undefined ? saved.voiceId : (isDefault ? (env.FISH_AUDIO_VOICE_ID || '') : '') } : {}),
    ...(meta.id === 'llm' ? {
      customHeaders: saved.customHeaders && typeof saved.customHeaders === 'object' ? { ...saved.customHeaders } : {},
      temperature: saved.temperature ?? 0.2,
      maxTokens: saved.maxTokens ?? 4096
    } : {}),
    apiKey: apiKey || undefined,
    authToken: authToken || undefined
  };
}
