// Layered pronunciation dictionary manager (project + character overrides, IPA metadata).
// Preserves verbatim original script; rewritten directedText is derived per synthesis call.

import { applyPronunciationToText, parsePronunciationSpecs } from './direction.mjs';

export function normalizePronunciationEntry(raw, defaultScope = 'project') {
  if (typeof raw === 'string') {
    const [spec] = parsePronunciationSpecs([raw]);
    return { term: spec.term, phonetic: spec.phonetic, ipa: null, scope: defaultScope, characterId: null };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Pronunciation entry must be an object or "Term=Phonetic" string.');
  }
  const term = String(raw.term || '').trim();
  const phonetic = raw.phonetic !== undefined && raw.phonetic !== null ? String(raw.phonetic).trim() : '';
  const ipa = typeof raw.ipa === 'string' && raw.ipa.trim() ? raw.ipa.trim() : null;
  if (!term) throw new Error('Pronunciation entry requires a non-empty term.');
  if (!phonetic && !ipa) throw new Error(`Pronunciation entry "${term}" requires phonetic text or IPA.`);
  return {
    term,
    phonetic: phonetic || ipa,
    ipa,
    scope: raw.scope === 'character' ? 'character' : defaultScope,
    characterId: typeof raw.characterId === 'string' && raw.characterId.trim() ? raw.characterId.trim() : null
  };
}

export function mergePronunciationDictionaries({ projectEntries = [], characterEntries = [], adHoc = [] } = {}) {
  const byTerm = new Map();
  const conflicts = [];
  const ingest = (entries, scope) => {
    for (const raw of Array.isArray(entries) ? entries : []) {
      const entry = normalizePronunciationEntry(raw, scope);
      const key = entry.term.toLowerCase();
      if (byTerm.has(key) && byTerm.get(key).phonetic !== entry.phonetic) {
        conflicts.push({
          term: entry.term,
          overriddenScope: byTerm.get(key).scope,
          previous: byTerm.get(key).phonetic,
          appliedScope: scope,
          applied: entry.phonetic
        });
      }
      byTerm.set(key, entry);
    }
  };
  ingest(projectEntries, 'project');
  ingest(characterEntries, 'character');
  ingest(adHoc, 'segment');
  return { entries: [...byTerm.values()], conflicts };
}

export function applyLayeredPronunciation(originalText, { projectEntries = [], characterEntries = [], adHoc = [], supportsIpa = false } = {}) {
  const merged = mergePronunciationDictionaries({ projectEntries, characterEntries, adHoc });
  const specs = merged.entries.map(e => ({ term: e.term, phonetic: supportsIpa && e.ipa ? e.ipa : e.phonetic }));
  const result = applyPronunciationToText(originalText, specs);
  return {
    originalText: String(originalText),
    directedText: result.text,
    applied: result.applied,
    conflicts: merged.conflicts,
    phonemesUsed: supportsIpa ? merged.entries.filter(e => e.ipa).map(e => ({ term: e.term, ipa: e.ipa })) : []
  };
}
