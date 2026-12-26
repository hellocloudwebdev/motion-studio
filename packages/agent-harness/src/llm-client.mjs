import { validateProviderUrl } from '../../orchestrator/src/provider-config.mjs';

// Model-agnostic LLM client for Motion Studio's built-in agent harness.
// Supports:
//   - openrouter        -> https://openrouter.ai/api/v1/chat/completions
//   - openai-compatible -> <baseUrl>/chat/completions (Groq, Together, DeepSeek, Gemini OpenAI-compat, vLLM, etc.)
//   - ollama            -> default http://127.0.0.1:11434/v1/chat/completions (authMode 'none' allowed)
//   - lm-studio         -> default http://127.0.0.1:1234/v1/chat/completions (authMode 'none' allowed)
//   - custom            -> <baseUrl>/chat/completions
//   - anthropic         -> https://api.anthropic.com/v1/messages (native tool_use/tool_result)

const PROVIDER_DEFAULTS = {
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free', wire: 'openai' },
  'openai-compatible': { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', wire: 'openai' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', wire: 'openai', allowNoAuth: true },
  'lm-studio': { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model', wire: 'openai', allowNoAuth: true },
  custom: { baseUrl: '', model: '', wire: 'openai' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514', wire: 'anthropic' }
};

function normalizeChatEndpoint(baseUrl, wire) {
  const clean = validateProviderUrl(baseUrl, { label: 'LLM baseUrl' });
  if (wire === 'anthropic') {
    return clean.endsWith('/messages') ? clean : clean + '/messages';
  }
  return clean.endsWith('/chat/completions') ? clean : clean + '/chat/completions';
}

function buildHeaders({ provider, wire, authMode = 'auto', apiKey, authToken, allowNoAuth = false }) {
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
    return headers;
  }
  if (mode === 'bearer') {
    if (!tok) throw new Error('Bearer auth token is required when authMode is "bearer".');
    headers.Authorization = 'Bearer ' + tok;
    return headers;
  }
  if (mode === 'api-key') {
    if (!key) throw new Error('API key is required for LLM provider "' + provider + '". Configure it in Settings -> Providers & Keys or set the env var.');
    if (wire === 'anthropic') headers['x-api-key'] = key;
    else headers.Authorization = 'Bearer ' + key;
    return headers;
  }
  // auto
  if (tok) headers.Authorization = 'Bearer ' + tok;
  else if (key) {
    if (wire === 'anthropic') headers['x-api-key'] = key;
    else headers.Authorization = 'Bearer ' + key;
  } else if (!allowNoAuth) {
    throw new Error('Credentials are required for LLM provider "' + provider + '". Configure an API key/token in Settings -> Providers & Keys, or switch to Ollama / LM Studio / a local custom endpoint.');
  }
  return headers;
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
      if (out.length && out[out.length - 1].role === 'user' && Array.isArray(out[out.length - 1].content)) {
        out[out.length - 1].content.push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
    }
  }
  return out;
}

function safeParseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return { _raw: raw }; }
}

async function parseOpenAiSse(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  const callAccum = new Map();
  let stopReason = 'stop';
  let usage = { inputTokens: 0, outputTokens: 0 };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let chunk;
      try { chunk = JSON.parse(payload); } catch { continue; }
      const choice = chunk?.choices?.[0];
      const delta = choice?.delta;
      if (typeof delta?.content === 'string' && delta.content) {
        text += delta.content;
        onEvent?.({ type: 'assistant_delta', delta: delta.content });
      }
      if (Array.isArray(delta?.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          const prev = callAccum.get(idx) || { id: tc.id || 'call-' + idx, name: '', argsRaw: '' };
          if (tc.id) prev.id = tc.id;
          if (tc.function?.name) prev.name += tc.function.name;
          if (tc.function?.arguments) prev.argsRaw += tc.function.arguments;
          callAccum.set(idx, prev);
        }
      }
      if (choice?.finish_reason) stopReason = choice.finish_reason;
      if (chunk?.usage) {
        usage = {
          inputTokens: Number(chunk.usage.prompt_tokens) || usage.inputTokens,
          outputTokens: Number(chunk.usage.completion_tokens) || usage.outputTokens
        };
      }
    }
  }
  const toolCalls = [...callAccum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => ({ id: tc.id, name: tc.name, args: safeParseArgs(tc.argsRaw) }))
    .filter(tc => tc.name);
  return { text, toolCalls, stopReason, usage };
}

export async function chatTurn({
  provider = 'openrouter',
  baseUrl,
  model,
  authMode = 'auto',
  apiKey,
  authToken,
  system = '',
  messages = [],
  tools = [],
  temperature = 0.2,
  maxTokens = 2048,
  stream = false,
  signal,
  timeoutMs = 120_000,
  fetchImpl = fetch,
  onEvent
} = {}) {
  const meta = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.custom;
  const resolvedBaseUrl = baseUrl || meta.baseUrl;
  const resolvedModel = model || meta.model;
  if (!resolvedBaseUrl) throw new Error('LLM baseUrl is required for provider "' + provider + '".');
  if (!resolvedModel) throw new Error('LLM model is required for provider "' + provider + '".');
  const wire = meta.wire || 'openai';
  const endpoint = normalizeChatEndpoint(resolvedBaseUrl, wire);
  const parsedHost = new URL(endpoint).hostname.toLowerCase();
  const isLoopback = parsedHost === 'localhost' || parsedHost === '127.0.0.1' || parsedHost === '[::1]' || parsedHost === '::1';
  const headers = buildHeaders({ provider, wire, authMode, apiKey, authToken, allowNoAuth: Boolean(meta.allowNoAuth || isLoopback) });

  const body = wire === 'anthropic'
    ? {
        model: resolvedModel,
        max_tokens: maxTokens,
        temperature,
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

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const activeSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const response = await fetchImpl(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: activeSignal });
  if (!response.ok) {
    let detail = 'HTTP ' + response.status;
    try {
      const errData = await response.json();
      const msg = errData?.error?.message || errData?.message;
      if (typeof msg === 'string' && msg.trim()) detail += ': ' + msg.slice(0, 300);
    } catch {}
    throw new Error('LLM provider "' + provider + '" failed (' + detail + ').');
  }

  const contentType = response.headers.get('content-type') || '';
  if (wire === 'openai' && contentType.includes('text/event-stream') && response.body) {
    const streamed = await parseOpenAiSse(response, onEvent);
    return { ...streamed, provider, model: resolvedModel, endpoint };
  }

  const data = await response.json();
  if (wire === 'anthropic') {
    const blocks = Array.isArray(data?.content) ? data.content : [];
    const text = blocks.filter(b => b?.type === 'text').map(b => b.text || '').join('');
    if (text) onEvent?.({ type: 'assistant_delta', delta: text });
    const toolCalls = blocks
      .filter(b => b?.type === 'tool_use' && typeof b.name === 'string')
      .map(b => ({ id: b.id || 'call-' + b.name, name: b.name, args: b.input || {} }));
    return {
      text,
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
  const text = typeof msg.content === 'string' ? msg.content : '';
  if (text) onEvent?.({ type: 'assistant_delta', delta: text });
  const toolCalls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : [])
    .filter(tc => typeof tc?.function?.name === 'string')
    .map((tc, i) => ({ id: tc.id || 'call-' + i, name: tc.function.name, args: safeParseArgs(tc.function.arguments) }));
  return {
    text,
    toolCalls,
    stopReason: choice?.finish_reason || 'stop',
    usage: { inputTokens: Number(data?.usage?.prompt_tokens) || 0, outputTokens: Number(data?.usage?.completion_tokens) || 0 },
    provider,
    model: resolvedModel,
    endpoint
  };
}
