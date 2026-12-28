import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSecretStore } from './secret-store.mjs';

// Unified provider configuration store for Motion Studio.
// Non-secret settings (provider choice, baseUrl, MCP URL/tool, model, voiceId,
// authMode, opt-in enabled flags) live in providers.json inside configDir
// (default ~/.motion-studio-secrets, mode 0600). API keys and bearer tokens live
// EXCLUSIVELY in createSecretStore() and are never written to providers.json
// or echoed back in summaries.

const DEFAULT_CONFIG_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const AUTH_MODES = new Set(['auto', 'api-key', 'bearer', 'none']);
const TRANSPORTS = new Set(['api', 'mcp']);
const MCP_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_.:-]{1,100}$/;

export const PROVIDER_SLOTS = [
  {
    id: 'llm',
    group: 'ai',
    label: 'AI Planning, Chat & Agent Harness',
    description: 'Powers the built-in Motion Studio chat harness, brief/direction/script stages, and optional critique.',
    providers: ['openrouter', 'anthropic', 'openai-compatible', 'ollama', 'lm-studio', 'custom'],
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
    description: 'Defaults to Fish Audio direct API; supports custom base URL, MCP transport, or local offline TTS.',
    providers: ['fish-audio', 'local', 'custom'],
    defaultProvider: 'fish-audio',
    defaultBaseUrl: 'https://api.fish.audio',
    defaultModel: 's2.1-pro-free',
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

export function normalizeSlotPatch(slotId, patch = {}) {
  const slot = getProviderSlot(slotId);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Settings for slot "' + slotId + '" must be an object.');
  }
  const out = {};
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
      const candidateUrl = out.baseUrl !== undefined ? out.baseUrl : slot.defaultBaseUrl;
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
  return out;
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

export async function getProviderSummary({ configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null } = {}) {
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const config = await loadProviderConfig({ configDir });
  const slots = [];
  for (const meta of PROVIDER_SLOTS) {
    const saved = config.slots[meta.id] || {};
    const activeProvider = saved.provider || meta.defaultProvider;
    const keyMeta = secretNamesForSlot(meta, activeProvider);
    // Prefer keys explicitly saved in the local secret store over inherited env,
    // and never fall back to env.OPENROUTER_API_KEY for non-OpenRouter LLM providers.
    const apiKeyVault = await resolveSecretPresence(keyMeta.vaultApiKeyFallback, { env: {}, secretStore: store, vaultFirst: true });
    const apiKeyStatus = apiKeyVault.configured ? apiKeyVault : await resolveSecretPresence(keyMeta.envApiKeyFallback, { env, secretStore: null, vaultFirst: false });
    const tokenStatus = await resolveSecretPresence([meta.authTokenSecret], { env, secretStore: store, vaultFirst: true });
    slots.push({
      id: meta.id,
      group: meta.group,
      label: meta.label,
      description: meta.description,
      providers: meta.providers,
      supportsTransport: meta.supportsTransport,
      supportsVoice: meta.supportsVoice,
      supportsOptIn: meta.supportsOptIn,
      provider: activeProvider,
      defaultBaseUrl: meta.defaultBaseUrl,
      defaultModel: meta.defaultModel,
      baseUrl: saved.baseUrl !== undefined ? saved.baseUrl : (env[meta.envBaseUrl] || meta.defaultBaseUrl),
      model: saved.model !== undefined ? saved.model : (env[meta.envModel] || meta.defaultModel),
      authMode: saved.authMode || (meta.id === 'audio' ? (env.FISH_AUDIO_AUTH_MODE || 'auto') : 'auto'),
      enabled: saved.enabled !== undefined ? saved.enabled : !meta.supportsOptIn || (meta.id === 'video-search' && env.MOTION_STUDIO_ENABLE_STOCK_SEARCH === 'true') || (meta.id === 'web-search' && env.MOTION_STUDIO_ENABLE_WEB_SEARCH === 'true'),
      ...(meta.supportsTransport ? {
        transport: saved.transport || env.FISH_AUDIO_TRANSPORT || 'api',
        mcpUrl: saved.mcpUrl !== undefined ? saved.mcpUrl : (env.FISH_AUDIO_MCP_URL || ''),
        mcpTool: saved.mcpTool !== undefined ? saved.mcpTool : (env.FISH_AUDIO_MCP_TOOL || 'text_to_speech')
      } : {}),
      ...(meta.supportsVoice ? { voiceId: saved.voiceId !== undefined ? saved.voiceId : (env.FISH_AUDIO_VOICE_ID || '') } : {}),
      apiKeySecretName: keyMeta.apiKeySecret,
      authTokenSecretName: meta.authTokenSecret,
      hasApiKey: apiKeyStatus.configured,
      apiKeySource: apiKeyStatus.source,
      hasAuthToken: tokenStatus.configured,
      authTokenSource: tokenStatus.source,
      secretBackend: store.backend
    });
  }
  return { schemaVersion: '1.0', secretBackend: store.backend, slots };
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
    const cleaned = normalizeSlotPatch(slotId, rawPatch);
    nextSlots[slotId] = { ...(nextSlots[slotId] || {}), ...cleaned };
    if (typeof rawPatch.apiKey === 'string' && rawPatch.apiKey.trim()) {
      const keyMeta = secretNamesForSlot(meta, nextSlots[slotId].provider || meta.defaultProvider);
      await store.setSecret(keyMeta.apiKeySecret, rawPatch.apiKey.trim());
    }
    if (typeof rawPatch.authToken === 'string' && rawPatch.authToken.trim()) {
      await store.setSecret(meta.authTokenSecret, rawPatch.authToken.trim());
    }
  }

  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const target = providersFilePath(configDir);
  const tmp = target + '.tmp-' + process.pid + '-' + Date.now();
  await writeFile(tmp, JSON.stringify({ schemaVersion: '1.0', updatedAt: new Date().toISOString(), slots: nextSlots }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, target);
  await chmod(target, 0o600).catch(() => {});
  return getProviderSummary({ configDir, env, secretStore: store });
}

export async function deleteProviderSecret(slotId, kind = 'apiKey', { configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null } = {}) {
  const meta = getProviderSlot(slotId);
  if (kind !== 'apiKey' && kind !== 'authToken' && kind !== 'all') {
    throw new Error('Secret kind must be "apiKey", "authToken", or "all".');
  }
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  if (kind === 'apiKey' || kind === 'all') {
    const current = await loadProviderConfig({ configDir });
    const activeProvider = current.slots[slotId]?.provider || meta.defaultProvider;
    const keyMeta = secretNamesForSlot(meta, activeProvider);
    await store.deleteSecret(keyMeta.apiKeySecret);
    if (keyMeta.apiKeySecret !== meta.apiKeySecret) await store.deleteSecret(meta.apiKeySecret);
  }
  if (kind === 'authToken' || kind === 'all') await store.deleteSecret(meta.authTokenSecret);
  return getProviderSummary({ configDir, env, secretStore: store });
}

export async function resolveProviderSlotRuntime(slotId, { configDir = DEFAULT_CONFIG_DIR(), env = process.env, secretStore = null } = {}) {
  const meta = getProviderSlot(slotId);
  const store = secretStore || createSecretStore({ vaultDir: configDir, env });
  const config = await loadProviderConfig({ configDir });
  const saved = config.slots[slotId] || {};
  const activeProvider = saved.provider || meta.defaultProvider;
  const keyMeta = secretNamesForSlot(meta, activeProvider);
  const apiKeyVault = await resolveSecretPresence(keyMeta.vaultApiKeyFallback, { env: {}, secretStore: store, vaultFirst: true });
  const apiKeyStatus = apiKeyVault.configured ? apiKeyVault : await resolveSecretPresence(keyMeta.envApiKeyFallback, { env, secretStore: null, vaultFirst: false });
  const tokenStatus = await resolveSecretPresence([meta.authTokenSecret], { env, secretStore: store, vaultFirst: true });
  const apiKey = apiKeyStatus.configured
    ? (apiKeyStatus.source === 'env' ? env[apiKeyStatus.secretName] : await store.getSecret(apiKeyStatus.secretName))
    : undefined;
  const authToken = tokenStatus.configured
    ? (tokenStatus.source === 'env' ? env[tokenStatus.secretName] : await store.getSecret(tokenStatus.secretName))
    : undefined;
  return {
    id: meta.id,
    provider: saved.provider || meta.defaultProvider,
    baseUrl: saved.baseUrl !== undefined ? saved.baseUrl : (env[meta.envBaseUrl] || meta.defaultBaseUrl),
    model: saved.model !== undefined ? saved.model : (env[meta.envModel] || meta.defaultModel),
    authMode: saved.authMode || 'auto',
    enabled: saved.enabled !== undefined ? saved.enabled : !meta.supportsOptIn,
    ...(meta.supportsTransport ? {
      transport: saved.transport || env.FISH_AUDIO_TRANSPORT || 'api',
      mcpUrl: saved.mcpUrl !== undefined ? saved.mcpUrl : (env.FISH_AUDIO_MCP_URL || ''),
      mcpTool: saved.mcpTool !== undefined ? saved.mcpTool : (env.FISH_AUDIO_MCP_TOOL || 'text_to_speech')
    } : {}),
    ...(meta.supportsVoice ? { voiceId: saved.voiceId !== undefined ? saved.voiceId : (env.FISH_AUDIO_VOICE_ID || '') } : {}),
    apiKey: apiKey || undefined,
    authToken: authToken || undefined
  };
}
