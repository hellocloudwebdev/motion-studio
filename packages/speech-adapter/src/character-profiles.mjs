// Persistent character voice profiles, cross-scene continuity checks,
// and digest-bound approval gate before replacing locked voice identities.

import { createHash } from 'node:crypto';
import { normalizePronunciationEntry } from './pronunciation.mjs';

function stableHash(obj) {
  const keys = Object.keys(obj || {}).sort();
  const norm = {};
  for (const k of keys) norm[k] = obj[k];
  return createHash('sha256').update(JSON.stringify(norm)).digest('hex');
}

export function normalizeVoiceProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Voice profile must be an object.');
  }
  const characterId = String(raw.characterId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(characterId)) {
    throw new Error('characterId must match /^[a-zA-Z0-9_-]{1,64}$/.');
  }
  const providerId = String(raw.providerId || '').trim();
  const voiceId = String(raw.voiceId || '').trim();
  if (!providerId || !voiceId) throw new Error(`Voice profile "${characterId}" requires providerId and voiceId.`);
  const overrides = Array.isArray(raw.pronunciationOverrides)
    ? raw.pronunciationOverrides.map(e => normalizePronunciationEntry({ ...(typeof e === 'string' ? { term: e.split('=')[0], phonetic: e.split('=').slice(1).join('=') } : e), scope: 'character', characterId }, 'character'))
    : [];
  return {
    characterId,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : characterId,
    providerId,
    model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : null,
    voiceId,
    locked: raw.locked !== false,
    defaultEmotion: typeof raw.defaultEmotion === 'string' && raw.defaultEmotion.trim() ? raw.defaultEmotion.trim() : null,
    defaultSpeed: Number.isFinite(raw.defaultSpeed) ? raw.defaultSpeed : null,
    languages: Array.isArray(raw.languages) ? raw.languages.filter(x => typeof x === 'string' && x.trim()) : [],
    pronunciationOverrides: overrides,
    approvedBy: typeof raw.approvedBy === 'string' && raw.approvedBy.trim() ? raw.approvedBy.trim() : null,
    approvedAt: typeof raw.approvedAt === 'string' && raw.approvedAt.trim() ? raw.approvedAt.trim() : null
  };
}

export function voiceIdentityDigest(profile) {
  return stableHash({
    characterId: profile.characterId,
    providerId: profile.providerId,
    model: profile.model || '',
    voiceId: profile.voiceId
  });
}

export function upsertCharacterVoiceProfile(project, nextRaw, { approval = null } = {}) {
  const next = structuredClone(project);
  const profile = normalizeVoiceProfile(nextRaw);
  const existingList = Array.isArray(next.audio?.voiceProfiles) ? [...next.audio.voiceProfiles] : [];
  const idx = existingList.findIndex(p => p?.characterId === profile.characterId);
  if (idx >= 0) {
    const prev = normalizeVoiceProfile(existingList[idx]);
    const identityChanged = prev.providerId !== profile.providerId || prev.voiceId !== profile.voiceId || (prev.model || null) !== (profile.model || null);
    if (prev.locked && identityChanged) {
      const expectedDigest = stableHash({
        characterId: profile.characterId,
        from: voiceIdentityDigest(prev),
        to: voiceIdentityDigest(profile)
      });
      if (!approval || approval.approved !== true || approval.changeDigest !== expectedDigest || !String(approval.actor || '').trim()) {
        const err = new Error(`Character "${profile.characterId}" voice identity is locked. Provide producer approval matching changeDigest ${expectedDigest}.`);
        err.code = 'VOICE_IDENTITY_LOCKED';
        err.requiredChangeDigest = expectedDigest;
        err.previous = { providerId: prev.providerId, model: prev.model, voiceId: prev.voiceId };
        err.requested = { providerId: profile.providerId, model: profile.model, voiceId: profile.voiceId };
        throw err;
      }
      profile.approvedBy = String(approval.actor).trim();
      profile.approvedAt = typeof approval.approvedAt === 'string' ? approval.approvedAt : new Date().toISOString();
    }
    existingList[idx] = profile;
  } else {
    existingList.push(profile);
  }
  next.audio = { ...(next.audio || {}), voiceProfiles: existingList };
  return { project: next, profile };
}

export function checkVoiceContinuity(project) {
  const profiles = new Map((Array.isArray(project?.audio?.voiceProfiles) ? project.audio.voiceProfiles : []).map(p => [p.characterId, p]));
  const assets = new Map((Array.isArray(project?.assets) ? project.assets : []).map(a => [a.id, a]));
  const issues = [];
  for (const cue of Array.isArray(project?.audio?.tracks) ? project.audio.tracks : []) {
    if (!cue?.characterId) continue;
    const profile = profiles.get(cue.characterId);
    if (!profile) {
      issues.push({ code: 'VOICE_PROFILE_MISSING', severity: 'warning', characterId: cue.characterId, cueId: cue.id || cue.assetId });
      continue;
    }
    const asset = assets.get(cue.assetId);
    const meta = asset?.metadata || {};
    if (meta.provider && meta.provider !== profile.providerId) {
      issues.push({ code: 'VOICE_IDENTITY_DRIFT', severity: 'high', characterId: cue.characterId, cueId: cue.id || cue.assetId, expected: profile.providerId, actual: meta.provider, field: 'providerId' });
    }
    if (meta.voiceId && meta.voiceId !== profile.voiceId) {
      issues.push({ code: 'VOICE_IDENTITY_DRIFT', severity: 'high', characterId: cue.characterId, cueId: cue.id || cue.assetId, expected: profile.voiceId, actual: meta.voiceId, field: 'voiceId' });
    }
  }
  return { ok: issues.every(i => i.severity !== 'high'), issues };
}
