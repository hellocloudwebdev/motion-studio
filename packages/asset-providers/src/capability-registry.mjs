// Phase 5: Unified capability-based media provider adapter registry.
// Wraps existing local/external adapters behind one contract:
//   getCapabilities(), healthCheck(), validateRequest(input),
//   submit(input, idempotencyKey), getJob(jobId), cancel(jobId),
//   getResult(jobId), estimateCost(input), normalizeError(error)
// Tracks configured/healthy/verified honestly and refuses to route
// unsupported modalities to text-only models.

import { randomBytes } from 'node:crypto';
import { generateSfx } from './generate-sfx.mjs';
import { generateMusicBed } from './generate-music-bed.mjs';
import { generateGradientImage } from './generate-gradient-image.mjs';
import { generateVideoClip } from './generate-video-clip.mjs';
import { generateOpenRouterImage } from './openrouter-image.mjs';
import { downloadStockVideo, searchStockVideos } from './stock-provider.mjs';
import { generateCustomImage, generateCustomVideo, searchCustomWeb, searchStockImages } from './custom-providers.mjs';

export const MEDIA_CAPABILITY_KEYS = Object.freeze([
  'chat',
  'vision',
  'embeddings',
  'image.generate',
  'image.edit',
  'stock.image',
  'video.generate',
  'video.edit',
  'stock.video',
  'audio.tts',
  'audio.transcribe',
  'audio.convert',
  'audio.music',
  'audio.sfx',
  'web.search'
]);

const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export function normalizeMediaError(error, provider = 'unknown') {
  const raw = String(error?.message || error || 'Unknown provider error');
  const status = Number(error?.status ?? error?.statusCode ?? /\bHTTP\s+(\d{3})\b/i.exec(raw)?.[1] ?? /\breturned\s+(\d{3})\b/i.exec(raw)?.[1] ?? 0);
  const redacted = raw.replace(/(?:Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:api[_-]?key|token|secret)\s*[:=]\s*['"]?)[^\s'",}]+/gi, '$1[REDACTED]');
  let code = 'unknown';
  let retryable = false;
  if (error?.name === 'AbortError' || /aborted/i.test(raw)) {
    code = 'cancelled';
    retryable = false;
  } else if (status === 429 || /rate.?limit|quota/i.test(raw)) {
    code = 'rate_limit';
    retryable = true;
  } else if (status === 401 || status === 403 || /unauthorized|forbidden|API_KEY is required/i.test(raw)) {
    code = 'auth';
    retryable = false;
  } else if (status === 402 || /insufficient|payment|credit/i.test(raw)) {
    code = 'billing';
    retryable = false;
  } else if (status === 408 || status === 504 || /timeout|timed out/i.test(raw)) {
    code = 'timeout';
    retryable = true;
  } else if (status >= 500 || /ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed/i.test(raw)) {
    code = 'unavailable';
    retryable = true;
  } else if (status >= 400 && status < 500 || /invalid|required|must be|unsupported|disabled by default/i.test(raw)) {
    code = 'invalid_input';
    retryable = false;
  }
  return {
    provider,
    code,
    status: status || null,
    retryable,
    message: redacted.slice(0, 600)
  };
}

export function createMediaProviderAdapter(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('Adapter spec object is required.');
  const {
    id,
    displayName = id,
    capabilities = [],
    status = 'configured-only',
    sync = true,
    paid = false,
    supportsCancellation = false,
    rightsStatus = 'unknown',
    envVars = [],
    notes = '',
    healthCheckImpl = null,
    validateRequestImpl = null,
    executeImpl = null,
    estimateCostImpl = null
  } = spec;

  if (typeof id !== 'string' || !id.trim()) throw new Error('Adapter id is required.');
  if (!Array.isArray(capabilities) || capabilities.length === 0) throw new Error(`Adapter ${id} must declare at least one capability.`);
  const jobs = new Map();
  const idempotencyIndex = new Map();
  const controllers = new Map();

  const pruneExpired = () => {
    const cutoff = Date.now() - DEFAULT_IDEMPOTENCY_TTL_MS;
    for (const [key, jobId] of idempotencyIndex.entries()) {
      const rec = jobs.get(jobId);
      if (!rec || Date.parse(rec.createdAt) < cutoff) idempotencyIndex.delete(key);
    }
  };

  return {
    id,
    getCapabilities() {
      return {
        id,
        displayName,
        capabilities: [...capabilities],
        status,
        sync: Boolean(sync),
        paid: Boolean(paid),
        requiresApproval: Boolean(paid),
        supportsCancellation: Boolean(supportsCancellation),
        rightsStatus,
        envVars: [...envVars],
        notes
      };
    },

    async healthCheck(ctx = {}) {
      if (typeof healthCheckImpl === 'function') {
        try {
          const out = await healthCheckImpl(ctx);
          return { provider: id, status: out?.ok ? 'healthy' : 'unavailable', detail: out?.detail || null, checkedAt: new Date().toISOString() };
        } catch (error) {
          return { provider: id, status: 'unavailable', error: normalizeMediaError(error, id), checkedAt: new Date().toISOString() };
        }
      }
      if (!executeImpl) {
        return { provider: id, status: 'unavailable', detail: notes || 'No executable adapter wired.', checkedAt: new Date().toISOString() };
      }
      const env = ctx.env || process.env;
      const missingEnv = envVars.filter(name => !String(env[name] || '').trim());
      return {
        provider: id,
        status: missingEnv.length === 0 ? (status === 'implemented-verified' ? 'healthy' : 'configured') : 'unconfigured',
        missingEnv,
        checkedAt: new Date().toISOString()
      };
    },

    validateRequest(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { valid: false, errors: ['Request input must be a plain object.'] };
      }
      if (input.capability && !capabilities.includes(input.capability)) {
        return { valid: false, errors: [`Adapter "${id}" does not support capability "${input.capability}".`] };
      }
      if (typeof validateRequestImpl === 'function') {
        return validateRequestImpl(input);
      }
      return { valid: true, errors: [] };
    },

    estimateCost(input = {}) {
      if (typeof estimateCostImpl === 'function') return estimateCostImpl(input);
      return {
        provider: id,
        currency: 'USD',
        estimatedUsd: paid ? null : 0,
        isEstimate: paid,
        paid: Boolean(paid),
        requiresApproval: Boolean(paid)
      };
    },

    normalizeError(error) {
      return normalizeMediaError(error, id);
    },

    async submit(input, idempotencyKey = null, options = {}) {
      pruneExpired();
      const validation = this.validateRequest(input);
      if (!validation.valid) {
        const err = new Error(validation.errors.join(' '));
        err.status = 400;
        throw err;
      }
      if (!executeImpl) {
        const err = new Error(`Adapter "${id}" is unavailable for execution (${status}).`);
        err.status = 501;
        throw err;
      }
      const key = typeof idempotencyKey === 'string' && idempotencyKey.trim() ? idempotencyKey.trim() : null;
      if (key && idempotencyIndex.has(key)) {
        const existing = jobs.get(idempotencyIndex.get(key));
        if (existing) return { job: structuredClone(existing), deduplicated: true };
      }
      if (paid && options.approved !== true) {
        const err = new Error(`Paid media provider "${id}" requires explicit digest-bound approval before submit.`);
        err.status = 403;
        err.code = 'APPROVAL_REQUIRED';
        throw err;
      }

      const jobId = `mjob-${id}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
      const controller = new AbortController();
      controllers.set(jobId, controller);
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
      const now = new Date().toISOString();
      const record = {
        jobId,
        provider: id,
        capability: input.capability || capabilities[0],
        idempotencyKey: key,
        status: 'running',
        sync: Boolean(sync),
        paid: Boolean(paid),
        rightsStatus,
        createdAt: now,
        updatedAt: now,
        result: null,
        error: null
      };
      jobs.set(jobId, record);
      if (key) idempotencyIndex.set(key, jobId);

      try {
        const result = await executeImpl(input, { ...options, signal, jobId });
        record.status = 'completed';
        record.result = result;
        record.updatedAt = new Date().toISOString();
        return { job: structuredClone(record), deduplicated: false };
      } catch (error) {
        const norm = normalizeMediaError(error, id);
        record.status = norm.code === 'cancelled' ? 'cancelled' : 'failed';
        record.error = norm;
        record.updatedAt = new Date().toISOString();
        // Do not trap failed/cancelled keys in idempotency cache so callers can retry intentionally
        if (key && norm.code !== 'billing') idempotencyIndex.delete(key);
        throw Object.assign(new Error(norm.message), { normalized: norm, jobId });
      } finally {
        controllers.delete(jobId);
      }
    },

    getJob(jobId) {
      const rec = jobs.get(jobId);
      return rec ? structuredClone(rec) : null;
    },

    cancel(jobId) {
      const rec = jobs.get(jobId);
      if (!rec) return { cancelled: false, reason: 'job-not-found' };
      if (rec.status !== 'running') return { cancelled: false, status: rec.status };
      const ctrl = controllers.get(jobId);
      if (ctrl && supportsCancellation) {
        ctrl.abort(new Error(`Media job ${jobId} cancelled.`));
        rec.status = 'cancelled';
        rec.updatedAt = new Date().toISOString();
        return { cancelled: true, status: 'cancelled' };
      }
      return { cancelled: false, reason: supportsCancellation ? 'already-settled' : 'cancellation-unsupported', status: rec.status };
    },

    getResult(jobId) {
      const rec = jobs.get(jobId);
      if (!rec) return null;
      return { jobId: rec.jobId, status: rec.status, result: rec.result ? structuredClone(rec.result) : null, error: rec.error ? structuredClone(rec.error) : null };
    }
  };
}

export const MEDIA_PROVIDER_MATRIX = Object.freeze([
  Object.freeze({ provider: 'ffmpeg-lavfi', capabilities: Object.freeze(['audio.sfx', 'audio.music', 'image.generate', 'video.generate']), status: 'implemented-verified', paid: false, envVars: Object.freeze([]), notes: 'Local deterministic synthesis (SFX, music bed, gradient image/video). Zero cost, rightsStatus: generated.' }),
  Object.freeze({ provider: 'openrouter-image', capabilities: Object.freeze(['image.generate']), status: 'implemented-unverified', paid: true, envVars: Object.freeze(['OPENROUTER_API_KEY']), notes: 'OpenRouter chat/completions image modality (google/gemini-2.5-flash-image). Unknown rights until approved.' }),
  Object.freeze({ provider: 'pexels-stock', capabilities: Object.freeze(['stock.image', 'stock.video']), status: 'implemented-unverified', paid: false, envVars: Object.freeze(['MOTION_STUDIO_ENABLE_STOCK_SEARCH', 'PEXELS_API_KEY']), notes: 'Opt-in stock search and HTTPS download. Unknown rights until approved.' }),
  Object.freeze({ provider: 'custom-http-media', capabilities: Object.freeze(['image.generate', 'video.generate', 'stock.image', 'web.search']), status: 'implemented-unverified', paid: true, envVars: Object.freeze([]), notes: 'SSRF-guarded custom HTTPS/loopback endpoints configured per slot in Settings.' }),
  Object.freeze({ provider: 'fish-audio-tts', capabilities: Object.freeze(['audio.tts']), status: 'partial', paid: true, envVars: Object.freeze(['FISH_AUDIO_API_KEY']), notes: 'Managed via @motion-studio/speech-adapter & voice routes (MCP default https://api.fish.audio/mcp or OpenAPI /v1/tts).' }),
  Object.freeze({ provider: 'kokoro-82m-local', capabilities: Object.freeze(['audio.tts']), status: 'partial', paid: false, envVars: Object.freeze([]), notes: 'Opt-in HuggingFace bundle download in Settings; local worker expects ONNX runtime files.' }),
  Object.freeze({ provider: 'unavailable-modalities', capabilities: Object.freeze(['image.edit', 'video.edit', 'audio.transcribe', 'audio.convert', 'embeddings']), status: 'missing', paid: false, envVars: Object.freeze([]), notes: 'Not implemented in this repo; must never be silently routed to a text-only LLM.' })
]);

export function createBuiltinMediaRegistry() {
  const adapters = [
    createMediaProviderAdapter({
      id: 'ffmpeg-lavfi',
      displayName: 'FFmpeg Local Synthesis',
      capabilities: ['audio.sfx', 'audio.music', 'image.generate', 'video.generate'],
      status: 'implemented-verified',
      sync: true,
      paid: false,
      supportsCancellation: true,
      rightsStatus: 'generated',
      validateRequestImpl: input => {
        if (!input.outputPath || !input.projectRoot) return { valid: false, errors: ['outputPath and projectRoot are required.'] };
        return { valid: true, errors: [] };
      },
      executeImpl: (input, { signal }) => {
        const cap = input.capability;
        if (cap === 'audio.sfx') return generateSfx(input.kind || 'pop', { ...input, signal });
        if (cap === 'audio.music') return generateMusicBed(input.mood || 'ambient', { ...input, signal });
        if (cap === 'image.generate') return generateGradientImage({ ...input, signal });
        if (cap === 'video.generate') return generateVideoClip({ ...input, signal });
        throw new Error(`Unsupported ffmpeg-lavfi capability: ${cap}`);
      }
    }),
    createMediaProviderAdapter({
      id: 'openrouter-image',
      displayName: 'OpenRouter Image Generation',
      capabilities: ['image.generate'],
      status: 'implemented-unverified',
      sync: true,
      paid: true,
      supportsCancellation: true,
      rightsStatus: 'unknown',
      envVars: ['OPENROUTER_API_KEY'],
      validateRequestImpl: input => (!input.prompt || !input.outputPath || !input.projectRoot)
        ? { valid: false, errors: ['prompt, outputPath, and projectRoot are required.'] }
        : { valid: true, errors: [] },
      executeImpl: (input, { signal }) => generateOpenRouterImage(input.prompt, { ...input, signal })
    }),
    createMediaProviderAdapter({
      id: 'pexels-stock',
      displayName: 'Pexels Stock Search & Download',
      capabilities: ['stock.image', 'stock.video'],
      status: 'implemented-unverified',
      sync: true,
      paid: false,
      supportsCancellation: true,
      rightsStatus: 'unknown',
      envVars: ['MOTION_STUDIO_ENABLE_STOCK_SEARCH', 'PEXELS_API_KEY'],
      validateRequestImpl: input => (input.action === 'download' ? Boolean(input.item?.downloadUrl) : Boolean(input.query))
        ? { valid: true, errors: [] }
        : { valid: false, errors: [input.action === 'download' ? 'item.downloadUrl is required.' : 'query is required.'] },
      executeImpl: (input, { signal }) => {
        if (input.capability === 'stock.image') return searchStockImages(input.query, { ...input, signal });
        if (input.action === 'download') return downloadStockVideo(input.item, { ...input, signal });
        return searchStockVideos(input.query, { ...input, signal });
      }
    }),
    createMediaProviderAdapter({
      id: 'custom-http-media',
      displayName: 'Custom HTTP Media Provider',
      capabilities: ['image.generate', 'video.generate', 'stock.image', 'web.search'],
      status: 'implemented-unverified',
      sync: true,
      paid: true,
      supportsCancellation: true,
      rightsStatus: 'unknown',
      validateRequestImpl: input => input.baseUrl ? { valid: true, errors: [] } : { valid: false, errors: ['baseUrl is required for custom HTTP media adapters.'] },
      executeImpl: (input, { signal }) => {
        if (input.capability === 'image.generate') return generateCustomImage(input.prompt, { ...input, signal });
        if (input.capability === 'video.generate') return generateCustomVideo(input.prompt, { ...input, signal });
        if (input.capability === 'stock.image') return searchStockImages(input.query, { ...input, provider: 'custom', signal });
        if (input.capability === 'web.search') return searchCustomWeb(input.query, { ...input, signal });
        throw new Error(`Unsupported custom-http-media capability: ${input.capability}`);
      }
    })
  ];

  const byId = new Map(adapters.map(a => [a.id, a]));
  return {
    listAdapters: () => adapters.map(a => a.getCapabilities()),
    getAdapter: id => byId.get(id) || null,
    getMatrix: () => MEDIA_PROVIDER_MATRIX.map(row => ({ ...row, capabilities: [...row.capabilities], envVars: [...row.envVars] })),
    findForCapability(capability, { preferredProvider = null, allowPaid = false } = {}) {
      if (preferredProvider) {
        const picked = byId.get(preferredProvider);
        if (picked && picked.getCapabilities().capabilities.includes(capability)) return picked;
        return null;
      }
      return adapters.find(a => {
        const caps = a.getCapabilities();
        return caps.capabilities.includes(capability) && (allowPaid || !caps.paid);
      }) || null;
    }
  };
}

export function resolveAdapterForCapability(registry, capability, options = {}) {
  const adapter = registry.findForCapability(capability, options);
  if (!adapter) {
    throw new Error(`No available media adapter supports capability "${capability}" (allowPaid=${Boolean(options.allowPaid)}). Text-only models cannot substitute for media generation.`);
  }
  return adapter;
}
