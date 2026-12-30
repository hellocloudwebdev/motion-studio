// HTTP forwarder used by stdio MCP mode to talk to the single RenderJobQueue
// owner (`apps/local-runtime`). Never instantiates a second queue locally.

export function createRuntimeQueueClient({
  runtimeUrl = process.env.MOTION_STUDIO_RUNTIME_URL || null,
  token = process.env.MOTION_STUDIO_MCP_TOKEN || process.env.MOTION_STUDIO_TOKEN || null,
  fetchImpl = globalThis.fetch
} = {}) {
  const normalizedUrl = typeof runtimeUrl === 'string' && runtimeUrl.trim()
    ? runtimeUrl.trim().replace(/\/+$/, '')
    : null;

  function runtimeRequiredError(message) {
    const err = new Error(message);
    err.code = 'RUNTIME_REQUIRED';
    err.runtimeUrl = normalizedUrl;
    return err;
  }

  function validateOrigin(raw) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw runtimeRequiredError(`Invalid MOTION_STUDIO_RUNTIME_URL: "${raw}". Start apps/local-runtime and set a valid loopback or HTTPS URL.`);
    }
    const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
      throw runtimeRequiredError(`MOTION_STUDIO_RUNTIME_URL must be HTTPS or loopback HTTP (got "${parsed.protocol}//${parsed.hostname}").`);
    }
    return parsed.origin;
  }

  async function request(method, routePath, body = null, { signal } = {}) {
    if (!normalizedUrl) {
      throw runtimeRequiredError('Async render.* tools require the running Motion Studio local runtime (single queue owner). Set MOTION_STUDIO_RUNTIME_URL or call HTTP /mcp directly.');
    }
    const origin = validateOrigin(normalizedUrl);
    const headers = { accept: 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== null) headers['content-type'] = 'application/json';

    let res;
    try {
      res = await fetchImpl(`${origin}${routePath}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined,
        signal
      });
    } catch (cause) {
      if (cause?.name === 'AbortError') throw cause;
      throw runtimeRequiredError(`Motion Studio local runtime is unreachable at ${origin}: ${cause?.message || String(cause)}`);
    }

    const text = await res.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = { raw: text }; }
    if (!res.ok) {
      const err = new Error(payload?.error || `Runtime request ${method} ${routePath} failed with HTTP ${res.status}.`);
      err.code = payload?.code || (res.status === 404 ? 'JOB_NOT_FOUND' : `RUNTIME_HTTP_${res.status}`);
      err.status = res.status;
      err.details = payload;
      throw err;
    }
    return payload;
  }

  return {
    configured: Boolean(normalizedUrl),
    runtimeUrl: normalizedUrl,
    createJob: (input, opts) => request('POST', '/api/render-jobs', { ...input, autoStart: input?.autoStart === true }, opts),
    startJob: (jobId, opts) => request('POST', `/api/render-jobs/${encodeURIComponent(jobId)}/start`, {}, opts),
    getJob: async (jobId, opts) => {
      const data = await request('GET', `/api/render-jobs/${encodeURIComponent(jobId)}`, null, opts);
      return data?.job ?? null;
    },
    cancelJob: async (jobId, reason, opts) => {
      const data = await request('POST', `/api/render-jobs/${encodeURIComponent(jobId)}/cancel`, { reason }, opts);
      return data?.job ?? null;
    },
    getStats: opts => request('GET', '/api/render-jobs', null, opts)
  };
}
