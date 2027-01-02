import { validateProviderUrl } from '../../orchestrator/src/provider-config.mjs';

// Model-agnostic LLM client for Motion Studio's built-in agent harness.
// Supports:
//   - openrouter        -> https://openrouter.ai/api/v1/chat/completions
//   - openai-compatible -> <baseUrl>/chat/completions (Groq, Together, DeepSeek, Gemini OpenAI-compat, vLLM, etc.)
//   - ollama            -> default http://127.0.0.1:11434/v1/chat/completions (authMode 'none' allowed)
//   - lm-studio         -> default http://127.0.0.1:1234/v1/chat/completions (authMode 'none' allowed)
//   - custom            -> <baseUrl>/chat/completions
//   - anthropic         -> https://api.anthropic.com/v1/messages (native tool_use/tool_result + SSE)
//
// Upgraded from OpenCode v2.6.7 analysis:
//   - OpenAI + Anthropic SSE streaming with reasoning/thinking deltas
//   - Typed retry budgets (429/5xx honoring retry-after capped at 60s, DNS/net,
//     timeout cap; zero retry after outputStarted or TLS errors)
//   - Dynamic live model discovery (Ollama /api/tags, LM Studio /v1/models,
//     OpenRouter /v1/models, OpenAI-compatible /models)

export const PROVIDER_DEFAULTS = {
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free', wire: 'openai' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', wire: 'openai' },
  'openai-compatible': { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', wire: 'openai' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', wire: 'openai', allowNoAuth: true },
  'lm-studio': { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model', wire: 'openai', allowNoAuth: true },
  custom: { baseUrl: '', model: '', wire: 'openai' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514', wire: 'anthropic' }
};

const BLOCKED_CUSTOM_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'keep-alive', 'te', 'trailer']);

function applyCustomHeaders(target, customHeaders) {
  if (!customHeaders || typeof customHeaders !== 'object') return target;
  for (const [k, v] of Object.entries(customHeaders)) {
    const name = String(k || '').trim();
    const val = String(v ?? '').trim();
    if (!name || !val || /[\0\r\n]/.test(name + val) || BLOCKED_CUSTOM_HEADERS.has(name.toLowerCase())) continue;
    target[name] = val;
  }
  return target;
}

const RETRYABLE_HTTP = new Set([429, 500, 502, 503, 504]);
const RETRYABLE_NET_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH']);

export function isContextOverflowError(error) {
  if (!error) return false;
  if (error.httpStatus === 413 || error.status === 413) return true;
  const msg = String(error.message || error);
  return /context[_ ]length[_ ]exceeded|maximum context length|prompt is too long|input is too long|exceeds the context window|too many tokens/i.test(msg);
}

function normalizeChatEndpoint(baseUrl, wire) {
  const clean = validateProviderUrl(baseUrl, { label: 'LLM baseUrl' });
  if (wire === 'anthropic') {
    return clean.endsWith('/messages') ? clean : clean + '/messages';
  }
  return clean.endsWith('/chat/completions') ? clean : clean + '/chat/completions';
}

function buildHeaders({ provider, wire, authMode = 'auto', apiKey, authToken, allowNoAuth = false, customHeaders = null }) {
  const headers = { 'Content-Type': 'application/json' };
  if (provider === 'openrouter') headers['X-OpenRouter-Title'] = 'Motion Studio';
  if (wire === 'anthropic') headers['anthropic-version'] = '2023-06-01';

  const mode = String(authMode || 'auto').toLowerCase();
  const key = (apiKey || '').trim();
  const tok = (authToken || '').trim();

  if (mode === 'none') {
    if (!allowNoAuth && (provider === 'openrouter' || provider === 'anthropic')) {
      throw new Error('authMode "none" is not allowed for ' + provider + '.');
    }
    return applyCustomHeaders(headers, customHeaders);
  }
  if (mode === 'bearer') {
    if (!tok) throw new Error('Bearer auth token is required when authMode is "bearer".');
    headers.Authorization = 'Bearer ' + tok;
    return applyCustomHeaders(headers, customHeaders);
  }
  if (mode === 'api-key') {
    if (!key) throw new Error('API key is required for LLM provider "' + provider + '". Configure it in Providers & Keys or set the env var.');
    if (wire === 'anthropic') headers['x-api-key'] = key;
    else headers.Authorization = 'Bearer ' + key;
    return applyCustomHeaders(headers, customHeaders);
  }
  if (tok) headers.Authorization = 'Bearer ' + tok;
  else if (key) {
    if (wire === 'anthropic') headers['x-api-key'] = key;
    else headers.Authorization = 'Bearer ' + key;
  } else if (!allowNoAuth) {
    throw new Error('Credentials are required for LLM provider "' + provider + '". Configure an API key/token in Providers & Keys, or switch to Ollama / LM Studio / a local custom endpoint.');
  }
  return applyCustomHeaders(headers, customHeaders);
}

function toOpenAiMessages(system, messages) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  for (const msg of messages || []) {
    if (msg.role === 'user') {
      out.push({ role: 'user', content: String(msg.content ?? '') });
    } else if (msg.role === 'assistant') {
      const entry = { role: 'assistant', content: msg.content ?? (msg.toolCalls?.length ? null : '') };
      if (Array.isArray(msg.toolCalls) && msg.toolCalls.length) {
        entry.tool_calls = msg.toolCalls.map(tc => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) }
        }));
      }
      out.push(entry);
    } else if (msg.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: msg.toolCallId, content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? null) });
    }
  }
  return out;
}

function toAnthropicMessages(messages) {
  const out = [];
  for (const msg of messages || []) {
    if (msg.role === 'user') {
      out.push({ role: 'user', content: String(msg.content ?? '') });
    } else if (msg.role === 'assistant') {
      const blocks = [];
      if (msg.content) blocks.push({ type: 'text', text: String(msg.content) });
      for (const tc of msg.toolCalls || []) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args ?? {} });
      }
      if (blocks.length) out.push({ role: 'assistant', content: blocks });
    } else if (msg.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: msg.toolCallId, content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? null) };
      const prev = out.at(-1);
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) prev.content.push(block);
      else out.push({ role: 'user', content: [block] });
    }
  }
  return out;
}

function safeParseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return { _raw: raw }; }
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(60_000, Math.round(secs * 1000));
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) return Math.min(60_000, Math.max(0, dateMs - Date.now()));
  return null;
}

async function sleep(ms, signal) {
  if (ms <= 0) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    const onAbort = () => { cleanup(); reject(signal?.reason || new Error('Cancelled')); };
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener?.('abort', onAbort); };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

async function parseOpenAiSse(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let reasoning = '';
  let stopReason = 'stop';
  let outputStarted = false;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const toolAcc = new Map();

  const processFrame = frame => {
    for (const line of frame.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let json;
      try { json = JSON.parse(payload); } catch { continue; }
      if (json.usage) {
        usage.inputTokens = Number(json.usage.prompt_tokens) || usage.inputTokens;
        usage.outputTokens = Number(json.usage.completion_tokens) || usage.outputTokens;
      }
      const choice = json.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) stopReason = choice.finish_reason;
      const delta = choice.delta || {};
      const thinkDelta = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : (typeof delta.reasoning === 'string' ? delta.reasoning : '');
      if (thinkDelta) {
        outputStarted = true;
        reasoning += thinkDelta;
        onEvent?.({ type: 'reasoning_delta', delta: thinkDelta });
      }
      if (typeof delta.content === 'string' && delta.content) {
        outputStarted = true;
        text += delta.content;
        onEvent?.({ type: 'assistant_delta', delta: delta.content });
      }
      if (Array.isArray(delta.tool_calls)) {
        outputStarted = true;
        for (const tc of delta.tool_calls) {
          const slot = toolAcc.get(tc.index ?? 0) || { id: tc.id || 'call-' + (tc.index ?? 0), name: '', arguments: '' };
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) slot.name += tc.function.name;
          if (tc.function?.arguments) slot.arguments += tc.function.arguments;
          toolAcc.set(tc.index ?? 0, slot);
        }
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      processFrame(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 2);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) processFrame(buffer);

  const toolCalls = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, s]) => s.name)
    .map(([, s]) => ({ id: s.id, name: s.name, args: safeParseArgs(s.arguments) }));
  return { text, reasoning, toolCalls, stopReason, usage, outputStarted };
}

async function parseAnthropicSse(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let reasoning = '';
  let stopReason = 'end_turn';
  let outputStarted = false;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const blocks = new Map();

  const processFrame = frame => {
    for (const line of frame.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let evt;
      try { evt = JSON.parse(payload); } catch { continue; }
      if (evt.type === 'message_start' && evt.message?.usage) {
        usage.inputTokens = Number(evt.message.usage.input_tokens) || usage.inputTokens;
      } else if (evt.type === 'message_delta') {
        if (evt.delta?.stop_reason) stopReason = evt.delta.stop_reason;
        if (evt.usage) usage.outputTokens = Number(evt.usage.output_tokens) || usage.outputTokens;
      } else if (evt.type === 'content_block_start' && evt.content_block) {
        const cb = evt.content_block;
        if (cb.type === 'tool_use') {
          outputStarted = true;
          blocks.set(evt.index ?? blocks.size, { id: cb.id || 'call-' + blocks.size, name: cb.name || '', json: '' });
        }
      } else if (evt.type === 'content_block_delta' && evt.delta) {
        if (evt.delta.type === 'text_delta' && evt.delta.text) {
          outputStarted = true;
          text += evt.delta.text;
          onEvent?.({ type: 'assistant_delta', delta: evt.delta.text });
        } else if (evt.delta.type === 'thinking_delta' && evt.delta.thinking) {
          outputStarted = true;
          reasoning += evt.delta.thinking;
          onEvent?.({ type: 'reasoning_delta', delta: evt.delta.thinking });
        } else if (evt.delta.type === 'input_json_delta' && evt.delta.partial_json) {
          const slot = blocks.get(evt.index ?? 0);
          if (slot) slot.json += evt.delta.partial_json;
        }
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      processFrame(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 2);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) processFrame(buffer);

  const toolCalls = [...blocks.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, b]) => b.name)
    .map(([, b]) => ({ id: b.id, name: b.name, args: safeParseArgs(b.json) }));
  return { text, reasoning, toolCalls, stopReason, usage, outputStarted };
}

function toTokenCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 256 && n <= 100_000_000 ? Math.floor(n) : null;
}

export function extractModelTokenLimits(modelObj) {
  if (!modelObj || typeof modelObj !== 'object') return { contextWindow: null, maxOutputTokens: null };
  const contextWindow = toTokenCount(
    modelObj.loaded_context_length
    ?? modelObj.context_length
    ?? modelObj.top_provider?.context_length
    ?? modelObj.context_window
    ?? modelObj.max_context_length
    ?? modelObj.max_input_tokens
    ?? modelObj.input_token_limit
    ?? modelObj.inputTokenLimit
    ?? modelObj.limits?.context_window
    ?? modelObj.limits?.max_context_tokens
    ?? modelObj.details?.context_length
  );
  const maxOutputTokens = toTokenCount(
    modelObj.top_provider?.max_completion_tokens
    ?? modelObj.max_completion_tokens
    ?? modelObj.max_output_tokens
    ?? modelObj.output_token_limit
    ?? modelObj.outputTokenLimit
    ?? modelObj.limits?.max_output_tokens
    ?? modelObj.max_tokens
  );
  return { contextWindow, maxOutputTokens };
}

function attachLimits(base, modelObj) {
  const { contextWindow, maxOutputTokens } = extractModelTokenLimits(modelObj);
  if (contextWindow !== null) base.contextWindow = contextWindow;
  if (maxOutputTokens !== null) base.maxOutputTokens = maxOutputTokens;
  return base;
}

function parseOllamaShowLimits(data) {
  let contextWindow = toTokenCount(data?.details?.context_length ?? data?.context_length);
  if (contextWindow === null && data?.model_info && typeof data.model_info === 'object') {
    for (const [k, v] of Object.entries(data.model_info)) {
      if (/context_length$/i.test(k)) {
        const parsed = toTokenCount(v);
        if (parsed !== null) { contextWindow = parsed; break; }
      }
    }
  }
  const paramsText = String(data?.parameters || '') + '\n' + String(data?.modelfile || '');
  if (contextWindow === null) {
    const m = /\bnum_ctx\s+(\d{3,8})\b/i.exec(paramsText);
    if (m) contextWindow = toTokenCount(m[1]);
  }
  return { contextWindow, maxOutputTokens: null };
}

export async function listProviderModels({
  provider = 'openrouter',
  baseUrl,
  authMode = 'auto',
  apiKey,
  authToken,
  customHeaders = null,
  modality = null,
  timeoutMs = 8_000,
  fetchImpl = fetch
} = {}) {
  const defaults = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.custom;
  const resolvedBase = (baseUrl || defaults.baseUrl || '').trim();
  if (!resolvedBase) return { provider, models: [], note: 'No baseUrl configured.' };
  const clean = validateProviderUrl(resolvedBase, { label: 'Provider baseUrl' });
  const headers = { Accept: 'application/json' };
  const key = (apiKey || '').trim();
  const tok = (authToken || '').trim();
  if (authMode === 'bearer') {
    if (tok) headers.Authorization = 'Bearer ' + tok;
    else if (key) headers.Authorization = 'Bearer ' + key;
  } else if (authMode !== 'none') {
    if (defaults.wire === 'anthropic' && key) {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else if (tok) headers.Authorization = 'Bearer ' + tok;
    else if (key) headers.Authorization = 'Bearer ' + key;
  }
  applyCustomHeaders(headers, customHeaders);
  const sentAuth = Boolean(headers.Authorization || headers['x-api-key'] || headers['X-API-Key'] || headers['xi-api-key']);

  const baseNoEndpoint = clean.replace(/\/(chat\/completions|responses|messages|images\/generations|videos\/generations|tts|audio\/speech|mcp)$/, '');
  const candidateUrl = provider === 'ollama'
    ? baseNoEndpoint.replace(/\/v1$/, '') + '/api/tags'
    : (baseNoEndpoint.endsWith('/models') ? baseNoEndpoint : baseNoEndpoint + '/models');

  const response = await fetchImpl(candidateUrl, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    let detail = '';
    try {
      const rawText = await response.text();
      if (rawText) {
        let parsed = null;
        try { parsed = JSON.parse(rawText); } catch {}
        detail = String(parsed?.error?.message || parsed?.message || parsed?.detail || rawText).trim();
        detail = detail.replace(/(?:Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]').slice(0, 180);
        if (key && key.length >= 6) detail = detail.replaceAll(key, '[REDACTED]');
        if (tok && tok.length >= 6) detail = detail.replaceAll(tok, '[REDACTED]');
      }
    } catch {}
    let suffix = '';
    if (response.status === 401 || response.status === 403) {
      suffix = !sentAuth
        ? ': no credentials were sent (save your API key/token for this Base URL or enter it before clicking Fetch models).'
        : `: ${detail || 'credentials were rejected — verify your API key/token and auth mode.'}`;
    } else if (detail) {
      suffix = `: ${detail}`;
    }
    const err = new Error(`Model discovery failed for ${provider} (HTTP ${response.status})${suffix}`);
    err.httpStatus = response.status;
    err.endpoint = candidateUrl;
    err.sentAuth = sentAuth;
    throw err;
  }
  const data = await response.json();
  let rawModels = [];
  if (provider === 'ollama' && Array.isArray(data?.models)) {
    rawModels = data.models.map(m => attachLimits({ id: String(m.name || m.model || ''), label: String(m.name || m.model || ''), modalities: [] }, m)).filter(m => m.id);
  } else if (Array.isArray(data?.data)) {
    rawModels = data.data.map(m => attachLimits({
      id: String(m.id || ''),
      label: String(m.name || m.id || ''),
      modalities: Array.isArray(m?.architecture?.output_modalities) ? m.architecture.output_modalities : []
    }, m)).filter(m => m.id);
  } else if (Array.isArray(data?.models)) {
    rawModels = data.models.map(m => attachLimits({
      id: String(m.id || m.name || ''),
      label: String(m.display_name || m.name || m.id || ''),
      modalities: Array.isArray(m?.architecture?.output_modalities) ? m.architecture.output_modalities : []
    }, m)).filter(m => m.id);
  }
  let filtered = rawModels;
  if (modality && rawModels.some(m => m.modalities.includes(modality))) {
    filtered = rawModels.filter(m => m.modalities.includes(modality));
  }
  const models = filtered.slice(0, 300).map(({ id, label, contextWindow, maxOutputTokens }) => ({
    id,
    label,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {})
  }));
  return { provider, endpoint: candidateUrl, models, totalAvailable: rawModels.length };
}

export async function fetchModelContextWindow({
  provider = 'openrouter',
  baseUrl,
  model,
  authMode = 'auto',
  apiKey,
  authToken,
  customHeaders = null,
  timeoutMs = 6_000,
  fetchImpl = fetch
} = {}) {
  const targetModel = String(model || '').trim();
  const defaults = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.custom;
  const resolvedBase = (baseUrl || defaults.baseUrl || '').trim();
  if (!targetModel || !resolvedBase) {
    return { provider, model: targetModel || null, contextWindow: null, maxOutputTokens: null, source: null };
  }
  const clean = validateProviderUrl(resolvedBase, { label: 'Provider baseUrl' });
  const headers = { Accept: 'application/json' };
  const key = (apiKey || '').trim();
  const tok = (authToken || '').trim();
  if (authMode === 'bearer' && tok) headers.Authorization = 'Bearer ' + tok;
  else if (authMode !== 'none') {
    if (defaults.wire === 'anthropic' && key) {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else if (tok) headers.Authorization = 'Bearer ' + tok;
    else if (key) headers.Authorization = 'Bearer ' + key;
  }
  applyCustomHeaders(headers, customHeaders);
  const baseNoEndpoint = clean.replace(/\/(chat\/completions|responses|messages|images\/generations|videos\/generations|tts|audio\/speech|mcp)$/, '');

  if (provider === 'ollama') {
    try {
      const showUrl = baseNoEndpoint.replace(/\/v1$/, '') + '/api/show';
      const resp = await fetchImpl(showUrl, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: targetModel }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (resp.ok) {
        const parsed = parseOllamaShowLimits(await resp.json());
        if (parsed.contextWindow !== null) {
          return { provider, model: targetModel, ...parsed, source: 'ollama:/api/show' };
        }
      }
    } catch {}
    return { provider, model: targetModel, contextWindow: null, maxOutputTokens: null, source: null };
  }

  if (provider === 'lm-studio') {
    try {
      const v0Url = baseNoEndpoint.replace(/\/v1$/, '') + '/api/v0/models';
      const resp = await fetchImpl(v0Url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
      if (resp.ok) {
        const data = await resp.json();
        const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []);
        const hit = list.find(m => m && (m.id === targetModel || m.name === targetModel));
        if (hit) {
          const limits = extractModelTokenLimits(hit);
          if (limits.contextWindow !== null) {
            return { provider, model: targetModel, ...limits, source: 'lm-studio:/api/v0/models' };
          }
        }
      }
    } catch {}
  }

  if (!targetModel.includes('/')) {
    try {
      const modelsBase = baseNoEndpoint.endsWith('/models') ? baseNoEndpoint : baseNoEndpoint + '/models';
      const resp = await fetchImpl(`${modelsBase}/${encodeURIComponent(targetModel)}`, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
      if (resp.ok) {
        const limits = extractModelTokenLimits(await resp.json());
        if (limits.contextWindow !== null) {
          return { provider, model: targetModel, ...limits, source: 'models/:id' };
        }
      }
    } catch {}
  }

  try {
    const listed = await listProviderModels({ provider, baseUrl: resolvedBase, authMode, apiKey, authToken, customHeaders, timeoutMs, fetchImpl });
    const hit = listed.models.find(m => m.id === targetModel);
    if (hit?.contextWindow) {
      return {
        provider,
        model: targetModel,
        contextWindow: hit.contextWindow,
        maxOutputTokens: hit.maxOutputTokens ?? null,
        source: listed.endpoint || 'models'
      };
    }
  } catch {}
  return { provider, model: targetModel, contextWindow: null, maxOutputTokens: null, source: null };
}

export async function chatTurn({
  provider = 'openrouter',
  baseUrl,
  model,
  authMode = 'auto',
  apiKey,
  authToken,
  customHeaders = null,
  system = '',
  messages = [],
  tools = [],
  stream = false,
  temperature = 0.2,
  maxTokens = 2048,
  timeoutMs = 120_000,
  maxRetries = 2,
  signal,
  fetchImpl = fetch,
  onEvent
} = {}) {
  const defaults = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.custom;
  const wire = defaults.wire;
  const resolvedBase = (baseUrl || defaults.baseUrl || '').trim();
  const resolvedModel = (model || defaults.model || '').trim();
  if (!resolvedBase) throw new Error('LLM provider "' + provider + '" requires a baseUrl.');
  if (!resolvedModel) throw new Error('LLM provider "' + provider + '" requires a model name.');

  const endpoint = normalizeChatEndpoint(resolvedBase, wire);
  const headers = buildHeaders({ provider, wire, authMode, apiKey, authToken, allowNoAuth: Boolean(defaults.allowNoAuth), customHeaders });

  const body = wire === 'anthropic'
    ? {
        model: resolvedModel,
        max_tokens: maxTokens,
        temperature,
        stream: Boolean(stream),
        ...(system ? { system } : {}),
        messages: toAnthropicMessages(messages),
        ...(tools.length ? {
          tools: tools.map(t => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters || { type: 'object', properties: {} }
          }))
        } : {})
      }
    : {
        model: resolvedModel,
        temperature,
        max_tokens: maxTokens,
        stream: Boolean(stream),
        ...(stream ? { stream_options: { include_usage: true } } : {}),
        messages: toOpenAiMessages(system, messages),
        ...(tools.length ? {
          tools: tools.map(t => ({
            type: 'function',
            function: {
              name: t.name,
              description: t.description,
              parameters: t.parameters || { type: 'object', properties: {} }
            }
          }))
        } : {})
      };

  let attempt = 0;
  let lastError = null;
  while (attempt <= maxRetries) {
    attempt += 1;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const activeSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    let response;
    try {
      response = await fetchImpl(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: activeSignal });
    } catch (error) {
      if (signal?.aborted) throw error;
      const code = error?.cause?.code || error?.code || '';
      const isTls = /CERT_|TLS|SSL/i.test(String(code) + ' ' + String(error?.message || ''));
      if (!isTls && attempt <= maxRetries && (RETRYABLE_NET_CODES.has(code) || error?.name === 'TimeoutError')) {
        const delayMs = Math.min(8000, 750 * attempt);
        onEvent?.({ type: 'retry_scheduled', attempt, maxRetries, delayMs, reason: code || error?.name || 'network' });
        await sleep(delayMs, signal);
        lastError = error;
        continue;
      }
      throw error;
    }

    if (!response.ok) {
      let detail = 'HTTP ' + response.status;
      try {
        const errData = await response.json();
        const msg = errData?.error?.message || errData?.message;
        if (typeof msg === 'string' && msg.trim()) detail += ': ' + msg.slice(0, 300);
      } catch {}
      if (RETRYABLE_HTTP.has(response.status) && attempt <= maxRetries) {
        const retryAfter = parseRetryAfterMs(response.headers.get('retry-after'));
        const delayMs = retryAfter ?? Math.min(10_000, 1000 * (2 ** (attempt - 1)));
        onEvent?.({ type: 'retry_scheduled', attempt, maxRetries, delayMs, reason: detail });
        await sleep(delayMs, signal);
        const retryErr = new Error('LLM provider "' + provider + '" failed (' + detail + ').');
        retryErr.httpStatus = response.status;
        lastError = retryErr;
        continue;
      }
      const httpErr = new Error('LLM provider "' + provider + '" failed (' + detail + ').');
      httpErr.httpStatus = response.status;
      throw httpErr;
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream') && response.body) {
      const streamed = wire === 'anthropic'
        ? await parseAnthropicSse(response, onEvent)
        : await parseOpenAiSse(response, onEvent);
      return { ...streamed, provider, model: resolvedModel, endpoint };
    }

    const data = await response.json();
    if (wire === 'anthropic') {
      const blocks = Array.isArray(data?.content) ? data.content : [];
      const reasoning = blocks.filter(b => b?.type === 'thinking').map(b => b.thinking || '').join('');
      const text = blocks.filter(b => b?.type === 'text').map(b => b.text || '').join('');
      if (reasoning) onEvent?.({ type: 'reasoning_delta', delta: reasoning });
      if (text) onEvent?.({ type: 'assistant_delta', delta: text });
      const toolCalls = blocks
        .filter(b => b?.type === 'tool_use' && typeof b.name === 'string')
        .map(b => ({ id: b.id || 'call-' + b.name, name: b.name, args: b.input || {} }));
      return {
        text,
        reasoning,
        toolCalls,
        stopReason: data?.stop_reason || 'end_turn',
        usage: { inputTokens: Number(data?.usage?.input_tokens) || 0, outputTokens: Number(data?.usage?.output_tokens) || 0 },
        provider,
        model: resolvedModel,
        endpoint
      };
    }

    const choice = data?.choices?.[0];
    const msg = choice?.message || {};
    const reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : (typeof msg.reasoning === 'string' ? msg.reasoning : '');
    const text = typeof msg.content === 'string' ? msg.content : '';
    if (reasoning) onEvent?.({ type: 'reasoning_delta', delta: reasoning });
    if (text) onEvent?.({ type: 'assistant_delta', delta: text });
    const toolCalls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : [])
      .filter(tc => typeof tc?.function?.name === 'string')
      .map((tc, i) => ({ id: tc.id || 'call-' + i, name: tc.function.name, args: safeParseArgs(tc.function.arguments) }));
    return {
      text,
      reasoning,
      toolCalls,
      stopReason: choice?.finish_reason || 'stop',
      usage: { inputTokens: Number(data?.usage?.prompt_tokens) || 0, outputTokens: Number(data?.usage?.completion_tokens) || 0 },
      provider,
      model: resolvedModel,
      endpoint
    };
  }
  throw lastError || new Error('LLM request failed after retries.');
}
