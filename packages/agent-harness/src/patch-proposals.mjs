import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyRepairPatch, projectIrSha256, validateProject, validateRepairPatch } from '../../core/src/index.mjs';

// Phase 7: Transactional AI IR Change Proposals built directly on top of
// packages/core/src/patch.mjs (CAS hash check, 6-op whitelist, no-new-issues gate).
// Every applied proposal saves a pre-apply backup snapshot under
// projects/<id>/history/ so revert is safe and never clobbers later manual edits.

const DEFAULT_CONFIG_DIR = () => path.join(os.homedir(), '.motion-studio-secrets');
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

function assertProjectId(id) {
  if (typeof id !== 'string' || !PROJECT_ID_PATTERN.test(id)) {
    throw new Error('Invalid projectId.');
  }
  return id;
}

function storePathFor(projectId, configDir = DEFAULT_CONFIG_DIR()) {
  return path.join(configDir, 'patch-proposals', assertProjectId(projectId) + '.json');
}

async function atomicWriteJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function loadProposals(projectId, configDir) {
  try {
    const parsed = JSON.parse(await readFile(storePathFor(projectId, configDir), 'utf8'));
    return Array.isArray(parsed?.proposals) ? parsed.proposals : [];
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

async function saveProposals(projectId, proposals, configDir) {
  await atomicWriteJson(storePathFor(projectId, configDir), {
    schemaVersion: '1.0.0',
    projectId,
    proposals
  });
}

function readContainedProjectPaths(projectsRoot, projectId) {
  const safeId = assertProjectId(projectId);
  const root = path.resolve(projectsRoot, safeId);
  const rel = path.relative(path.resolve(projectsRoot), root);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Project path escaped projectsRoot.');
  }
  return { root, projectFile: path.join(root, 'project.json'), historyDir: path.join(root, 'history') };
}

async function loadProjectFromDisk(projectsRoot, projectId) {
  const paths = readContainedProjectPaths(projectsRoot, projectId);
  const realRoot = await realpath(projectsRoot);
  const realFile = await realpath(paths.projectFile);
  const rel = path.relative(realRoot, realFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Resolved project path escaped projectsRoot.');
  }
  return { ...paths, projectFile: realFile, project: JSON.parse(await readFile(realFile, 'utf8')) };
}

export function buildProposalDiff(project, ops) {
  const diffs = [];
  for (const op of ops || []) {
    const scene = op?.target?.sceneId !== undefined
      ? (project?.scenes || []).find(s => s?.id === op.target.sceneId)
      : null;
    const layer = op?.target?.layerId !== undefined
      ? (scene?.layers || []).find(l => l?.id === op.target.layerId)
      : null;

    let before = null;
    if (op.type === 'set_typography') before = structuredClone(layer?.typography ?? {});
    else if (op.type === 'set_transform') before = structuredClone(layer?.transform ?? {});
    else if (op.type === 'set_motion') before = structuredClone(layer?.motion ?? {});
    else if (op.type === 'rebind_asset') before = { assetId: layer?.assetId ?? null };
    else if (op.type === 'set_timing') {
      if (op.target?.scope === 'project') before = { totalDurationFrames: project?.project?.totalDurationFrames ?? null };
      else if (layer) before = { startFrame: layer.startFrame ?? 0, durationFrames: layer.durationFrames ?? scene?.durationFrames ?? null };
      else if (scene) before = { startFrame: scene.startFrame ?? null, durationFrames: scene.durationFrames ?? null };
    } else if (op.type === 'set_audio_cue') {
      const list = op.target?.sceneId !== undefined ? scene?.audioCues : project?.audio?.tracks;
      before = structuredClone(list?.[op.target?.index] ?? null);
    }

    const after = before && typeof before === 'object' && !Array.isArray(before)
      ? { ...before, ...structuredClone(op.value || {}) }
      : structuredClone(op.value || {});

    diffs.push({
      type: op.type,
      target: structuredClone(op.target || {}),
      before,
      after
    });
  }
  return diffs;
}

export function createPatchProposalStore({ configDir = DEFAULT_CONFIG_DIR(), projectsRoot } = {}) {
  if (!projectsRoot) throw new Error('projectsRoot is required for createPatchProposalStore.');

  return {
    async list(projectId) {
      const items = await loadProposals(projectId, configDir);
      return items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },

    async create({ projectId, ops, summary, rationale = '', authorProfile = null, sessionId = null }) {
      const safeId = assertProjectId(projectId);
      const { project } = await loadProjectFromDisk(projectsRoot, safeId);
      const basedOnIrSha256 = projectIrSha256(project);
      const patch = {
        schemaVersion: '1.0.0',
        patchId: 'prop-' + randomBytes(6).toString('hex'),
        basedOnIrSha256,
        reason: String(summary || 'AI proposed edit').slice(0, 240),
        ops: Array.isArray(ops) ? ops : []
      };
      const validation = validateRepairPatch(patch, project);
      if (!validation.valid) {
        const err = new Error('Proposed IR patch failed validation: ' + validation.issues.map(i => `${i.code}: ${i.message}`).join('; '));
        err.status = 422;
        err.issues = validation.issues;
        throw err;
      }

      const proposal = {
        id: patch.patchId,
        projectId: safeId,
        sessionId: sessionId || null,
        authorProfile: authorProfile || null,
        summary: patch.reason,
        rationale: String(rationale || '').slice(0, 1000),
        status: 'pending',
        basedOnIrSha256,
        basedOnRevision: project?.project?.revision ?? 1,
        appliedIrSha256: null,
        appliedRevision: null,
        backupFile: null,
        ops: patch.ops,
        diffs: buildProposalDiff(project, patch.ops),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const list = await loadProposals(safeId, configDir);
      list.push(proposal);
      await saveProposals(safeId, list, configDir);
      return proposal;
    },

    async apply({ projectId, proposalId }) {
      const safeId = assertProjectId(projectId);
      const list = await loadProposals(safeId, configDir);
      const prop = list.find(p => p.id === proposalId);
      if (!prop) { const err = new Error('Proposal not found.'); err.status = 404; throw err; }
      if (prop.status !== 'pending') { const err = new Error(`Proposal is already ${prop.status}.`); err.status = 409; throw err; }

      const { projectFile, historyDir, project } = await loadProjectFromDisk(projectsRoot, safeId);
      const currentHash = projectIrSha256(project);
      if (currentHash !== prop.basedOnIrSha256) {
        return {
          ok: false,
          conflict: true,
          error: 'Project changed since this proposal was created (CAS hash mismatch).',
          expectedHash: prop.basedOnIrSha256,
          currentHash,
          proposal: prop
        };
      }

      const applied = applyRepairPatch(project, {
        schemaVersion: '1.0.0',
        patchId: prop.id,
        basedOnIrSha256: prop.basedOnIrSha256,
        reason: prop.summary,
        ops: prop.ops
      });

      const backupFile = path.join(historyDir, `proposal-${prop.id}.json`);
      await atomicWriteJson(backupFile, project);

      const nextProject = applied.project;
      const nextRevision = (Number.isInteger(project?.project?.revision) ? project.project.revision : 1) + 1;
      nextProject.project = { ...(nextProject.project || {}), revision: nextRevision };
      await atomicWriteJson(projectFile, nextProject);

      prop.status = 'applied';
      prop.appliedRevision = nextRevision;
      prop.appliedIrSha256 = projectIrSha256(nextProject);
      prop.backupFile = backupFile;
      prop.updatedAt = new Date().toISOString();
      await saveProposals(safeId, list, configDir);

      return { ok: true, proposal: prop, project: nextProject, revision: nextRevision };
    },

    async reject({ projectId, proposalId, reason = '' }) {
      const safeId = assertProjectId(projectId);
      const list = await loadProposals(safeId, configDir);
      const prop = list.find(p => p.id === proposalId);
      if (!prop) { const err = new Error('Proposal not found.'); err.status = 404; throw err; }
      if (prop.status !== 'pending') { const err = new Error(`Proposal is already ${prop.status}.`); err.status = 409; throw err; }
      prop.status = 'rejected';
      prop.rejectionReason = String(reason || '').slice(0, 500);
      prop.updatedAt = new Date().toISOString();
      await saveProposals(safeId, list, configDir);
      return { ok: true, proposal: prop };
    },

    async revert({ projectId, proposalId }) {
      const safeId = assertProjectId(projectId);
      const list = await loadProposals(safeId, configDir);
      const prop = list.find(p => p.id === proposalId);
      if (!prop) { const err = new Error('Proposal not found.'); err.status = 404; throw err; }
      if (prop.status !== 'applied' || !prop.backupFile) {
        const err = new Error('Only applied proposals with a backup snapshot can be reverted.');
        err.status = 409;
        throw err;
      }

      const { projectFile, project } = await loadProjectFromDisk(projectsRoot, safeId);
      const currentHash = projectIrSha256(project);
      if (currentHash !== prop.appliedIrSha256) {
        return {
          ok: false,
          conflict: true,
          error: 'Cannot auto-revert: project was modified after this proposal was applied.',
          expectedHash: prop.appliedIrSha256,
          currentHash,
          proposal: prop
        };
      }

      const restored = JSON.parse(await readFile(prop.backupFile, 'utf8'));
      const check = validateProject(restored);
      if (!check.valid) throw new Error('Backup snapshot failed Canonical Video IR validation.');
      const nextRevision = (Number.isInteger(project?.project?.revision) ? project.project.revision : 1) + 1;
      restored.project = { ...(restored.project || {}), revision: nextRevision };
      await atomicWriteJson(projectFile, restored);

      prop.status = 'reverted';
      prop.revertedAt = new Date().toISOString();
      prop.updatedAt = prop.revertedAt;
      await saveProposals(safeId, list, configDir);
      return { ok: true, proposal: prop, project: restored, revision: nextRevision };
    }
  };
}

export function createProposeIrPatchTool({ proposalStore }) {
  return {
    name: 'propose_ir_patch',
    risk: 'read', // Creates a pending review proposal; NEVER mutates project.json directly!
    description: 'Create a reviewable, CAS-bound IR change proposal with before/after diffs (user must click Apply or Reject).',
    parameters: {
      type: 'object',
      required: ['projectId', 'summary', 'ops'],
      properties: {
        projectId: { type: 'string' },
        summary: { type: 'string' },
        rationale: { type: 'string' },
        ops: { type: 'array' }
      }
    },
    execute: async ({ projectId, summary, rationale, ops }) => {
      const proposal = await proposalStore.create({ projectId, summary, rationale, ops });
      return { proposed: true, proposalId: proposal.id, status: proposal.status, diffCount: proposal.diffs.length, diffs: proposal.diffs };
    }
  };
}
