// Auth-protected loopback REST endpoints for Motion Studio's AI Voice & Audio System.
// Zero secret leakage; validates all project paths and payloads strictly.

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  applyLayeredPronunciation,
  checkVoiceContinuity,
  createDefaultVoiceSystem,
  detectSegmentLanguage,
  runAudioQaChecks,
  upsertCharacterVoiceProfile
} from '../../../packages/speech-adapter/src/voice-system.mjs';
import { VOICE_MASTERING_PRESETS } from '../../../packages/ffmpeg/src/audio-chain.mjs';
import { probeComputeHardware } from '../../../packages/orchestrator/src/scheduler.mjs';

async function atomicWriteJson(file, value) {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function createVoiceRoutes({ send, readJson, HttpError, resolveProjectRoot, secretStore, env = process.env, modelsDir, configDir }) {
  const usageStoreFile = configDir ? path.join(configDir, 'audio-usage.json') : null;
  const voiceSystem = createDefaultVoiceSystem({ env, modelsDir, usageStoreFile, hardwareProbe: probeComputeHardware });

  return {
    voiceSystem,
    async handle(req, res, pathname, parsedUrl) {
      if (!pathname.startsWith('/api/voice/') && !/^\/api\/projects\/[a-zA-Z0-9_-]{1,80}\/(?:voice-profiles|pronunciation|audio-qa)$/.test(pathname)) {
        return false;
      }

      if (pathname === '/api/voice/providers' && req.method === 'GET') {
        const providers = voiceSystem.registry.listProviders();
        const health = {};
        for (const p of providers) {
          health[p.id] = await voiceSystem.registry.get(p.id).checkHealth({ env, secretStore }).catch(err => ({ available: false, reason: err?.message }));
        }
        return send(res, 200, { providers, health, masteringPresets: Object.values(VOICE_MASTERING_PRESETS), usage: await voiceSystem.usageLedger.summary() });
      }

      if (pathname === '/api/voice/local-status' && req.method === 'GET') {
        const hardware = await probeComputeHardware();
        const kokoro = await voiceSystem.registry.get('kokoro-local').checkHealth();
        const qwen3 = await voiceSystem.registry.get('qwen3-tts-local').checkHealth();
        return send(res, 200, { hardware, engines: { kokoro, qwen3 } });
      }

      if (pathname === '/api/voice/search' && req.method === 'GET') {
        const qs = parsedUrl?.searchParams;
        const result = await voiceSystem.registry.search({
          query: qs?.get('q') || '',
          language: qs?.get('language') || '',
          gender: qs?.get('gender') || '',
          style: qs?.get('style') || '',
          providerId: qs?.get('providerId') || '',
          onlyOffline: qs?.get('onlyOffline') === '1',
          self: qs?.get('self') === '1',
          pageSize: Number(qs?.get('pageSize') || 20),
          ctx: { env, secretStore }
        });
        return send(res, 200, result);
      }

      if (pathname === '/api/voice/route' && req.method === 'POST') {
        const body = await readJson(req);
        const { eligible, rejected } = await voiceSystem.router.selectCandidates({
          preferredProviderId: body.preferredProviderId || null,
          lockedProviderId: body.lockedProviderId || null,
          language: body.language || '',
          requireEmotion: body.requireEmotion === true,
          offlineOnly: body.offlineOnly === true,
          allowPaidCloud: body.allowPaidCloud !== false,
          ctx: { env, secretStore }
        });
        return send(res, 200, {
          eligible: eligible.map(c => ({ providerId: c.adapter.id, kind: c.adapter.kind, score: c.score, model: c.health?.model || null })),
          rejected
        });
      }

      const m = /^\/api\/projects\/([a-zA-Z0-9_-]{1,80})\/(voice-profiles|pronunciation|audio-qa)$/.exec(pathname);
      if (m) {
        const [, projectId, sub] = m;
        const projDir = await resolveProjectRoot(projectId);
        const projFile = path.join(projDir, 'project.json');
        const project = JSON.parse(await readFile(projFile, 'utf8'));

        if (sub === 'voice-profiles' && req.method === 'GET') {
          return send(res, 200, { voiceProfiles: project.audio?.voiceProfiles || [], continuity: checkVoiceContinuity(project) });
        }
        if (sub === 'voice-profiles' && req.method === 'PUT') {
          const body = await readJson(req);
          try {
            const updated = upsertCharacterVoiceProfile(project, body.profile, { approval: body.approval || null });
            await atomicWriteJson(projFile, updated.project);
            return send(res, 200, { ok: true, profile: updated.profile, voiceProfiles: updated.project.audio.voiceProfiles });
          } catch (err) {
            if (err?.code === 'VOICE_IDENTITY_LOCKED') {
              return send(res, 409, { error: err.message, code: err.code, requiredChangeDigest: err.requiredChangeDigest, previous: err.previous, requested: err.requested });
            }
            throw new HttpError(400, err?.message || 'Invalid voice profile.');
          }
        }
        if (sub === 'pronunciation' && req.method === 'GET') {
          return send(res, 200, { pronunciationDictionary: project.audio?.pronunciationDictionary || [] });
        }
        if (sub === 'pronunciation' && req.method === 'POST') {
          const body = await readJson(req);
          const projDict = Array.isArray(project.audio?.pronunciationDictionary) ? project.audio.pronunciationDictionary : [];
          if (body.action === 'preview') {
            const profile = body.characterId ? (project.audio?.voiceProfiles || []).find(p => p.characterId === body.characterId) : null;
            return send(res, 200, {
              language: detectSegmentLanguage(body.text || ''),
              ...applyLayeredPronunciation(body.text || '', {
                projectEntries: projDict,
                characterEntries: profile?.pronunciationOverrides || [],
                supportsIpa: body.supportsIpa === true
              })
            });
          }
          if (!body.entry?.term) throw new HttpError(400, 'entry.term is required.');
          const nextDict = [...projDict.filter(e => String(e.term).toLowerCase() !== String(body.entry.term).toLowerCase()), body.entry];
          const nextProj = { ...project, audio: { ...(project.audio || {}), pronunciationDictionary: nextDict } };
          await atomicWriteJson(projFile, nextProj);
          return send(res, 200, { ok: true, pronunciationDictionary: nextDict });
        }
        if (sub === 'audio-qa' && req.method === 'POST') {
          const body = await readJson(req);
          if (!body.audioRelPath) return send(res, 200, { ok: checkVoiceContinuity(project).ok, continuity: checkVoiceContinuity(project) });
          const abs = path.resolve(projDir, body.audioRelPath);
          const rel = path.relative(projDir, abs);
          if (rel.startsWith('..') || path.isAbsolute(rel)) throw new HttpError(403, 'audioRelPath escapes project directory.');
          return send(res, 200, await runAudioQaChecks({ audioPath: abs, transcript: body.transcript || '', project }));
        }
      }
      return false;
    }
  };
}
