// Unified, searchable provider-independent Voice Library / Registry.
import { assertSpeechProviderAdapter } from './provider-contract.mjs';
import { isVoiceCompatibleWithLanguage } from './multilingual.mjs';

export function createVoiceRegistry(initialProviders = []) {
  const providers = new Map();
  for (const p of initialProviders) {
    assertSpeechProviderAdapter(p);
    providers.set(p.id, p);
  }

  return {
    register(adapter) {
      assertSpeechProviderAdapter(adapter);
      providers.set(adapter.id, adapter);
      return adapter;
    },
    get(providerId) {
      return providers.get(providerId) || null;
    },
    listProviders() {
      return [...providers.values()].map(p => ({
        id: p.id,
        kind: p.kind,
        capabilities: p.capabilities()
      }));
    },
    async search({ query = '', language = '', gender = '', style = '', providerId = '', onlyOffline = false, self = false, pageSize = 20, ctx = {} } = {}) {
      const targetProviders = providerId
        ? [providers.get(providerId)].filter(Boolean)
        : [...providers.values()].filter(p => !onlyOffline || p.kind === 'local');

      const voices = [];
      const errors = [];
      for (const p of targetProviders) {
        const health = await p.checkHealth(ctx).catch(err => ({ available: false, reason: err?.message }));
        if (!health?.available) {
          errors.push({ providerId: p.id, reason: health?.reason || 'unavailable' });
          continue;
        }
        try {
          const res = await p.listVoices({ query, language, self, pageSize }, ctx);
          for (const v of res?.voices || []) {
            if (language && !isVoiceCompatibleWithLanguage(v, language)) continue;
            if (gender && v.gender && v.gender !== String(gender).toLowerCase()) continue;
            if (style && !v.styles.concat(v.tags).some(s => s.toLowerCase().includes(String(style).toLowerCase()))) continue;
            voices.push(v);
          }
        } catch (err) {
          errors.push({ providerId: p.id, reason: err?.message || 'listVoices failed' });
        }
      }
      const q = String(query || '').trim().toLowerCase();
      const filtered = q
        ? voices.filter(v => `${v.title} ${v.tags.join(' ')} ${v.providerId} ${v.voiceId}`.toLowerCase().includes(q))
        : voices;
      return {
        total: filtered.length,
        voices: filtered.slice(0, Math.max(1, Math.min(100, Number(pageSize) || 20))),
        providerErrors: errors
      };
    }
  };
}
