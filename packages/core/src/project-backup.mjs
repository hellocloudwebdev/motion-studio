// Phase 14: Atomic project backup & SHA-256 verified recovery helper.
// Prevents data loss across edits/migrations with traversal-safe snapshot IDs.

import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const BACKUP_FILE_RE = /^bk-\d{10,}-[a-f0-9]{8}\.json$/;

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function assertProjectDir(projectsRoot, projectId) {
  if (!ID_RE.test(String(projectId || ''))) {
    throw new Error('Invalid projectId.');
  }
  const root = path.resolve(projectsRoot);
  const dir = path.resolve(root, projectId);
  const rel = path.relative(root, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Project path escapes projects root.');
  }
  return dir;
}

async function atomicWrite(file, content) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await writeFile(tmp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function createProjectBackup(projectsRoot, projectId, { reason = 'manual', keep = 10 } = {}) {
  const dir = assertProjectDir(projectsRoot, projectId);
  const projectFile = path.join(dir, 'project.json');
  const raw = await readFile(projectFile, 'utf8');
  const parsed = JSON.parse(raw);
  const hash = sha256(raw);
  const backupId = `bk-${Date.now()}-${randomBytes(4).toString('hex')}.json`;
  const backupsDir = path.join(dir, '.backups');
  const record = {
    schemaVersion: '1.0.0',
    backupId,
    projectId,
    reason: String(reason).slice(0, 120),
    createdAt: new Date().toISOString(),
    projectRevision: parsed?.project?.revision ?? null,
    sha256: hash,
    payload: raw
  };
  await atomicWrite(path.join(backupsDir, backupId), JSON.stringify(record, null, 2) + '\n');

  const maxKeep = Math.max(1, Math.min(50, Math.round(Number(keep) || 10)));
  const files = (await readdir(backupsDir)).filter(f => BACKUP_FILE_RE.test(f)).sort();
  for (const old of files.slice(0, Math.max(0, files.length - maxKeep))) {
    await rm(path.join(backupsDir, old), { force: true }).catch(() => {});
  }
  return { backupId, projectId, sha256: hash, createdAt: record.createdAt, projectRevision: record.projectRevision };
}

export async function listProjectBackups(projectsRoot, projectId) {
  const dir = assertProjectDir(projectsRoot, projectId);
  const backupsDir = path.join(dir, '.backups');
  let files = [];
  try {
    files = (await readdir(backupsDir)).filter(f => BACKUP_FILE_RE.test(f)).sort().reverse();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const file of files) {
    const rec = JSON.parse(await readFile(path.join(backupsDir, file), 'utf8'));
    out.push({
      backupId: rec.backupId,
      projectId: rec.projectId,
      reason: rec.reason,
      createdAt: rec.createdAt,
      projectRevision: rec.projectRevision,
      sha256: rec.sha256
    });
  }
  return out;
}

export async function restoreProjectBackup(projectsRoot, projectId, backupId) {
  if (!BACKUP_FILE_RE.test(String(backupId || ''))) {
    throw new Error('Invalid backupId.');
  }
  const dir = assertProjectDir(projectsRoot, projectId);
  const rec = JSON.parse(await readFile(path.join(dir, '.backups', backupId), 'utf8'));
  const actualHash = sha256(rec.payload);
  if (actualHash !== rec.sha256) {
    const err = new Error(`Backup checksum mismatch for ${backupId}: expected ${rec.sha256}, got ${actualHash}.`);
    err.code = 'BACKUP_CORRUPT';
    throw err;
  }
  JSON.parse(rec.payload); // Verify parseable JSON before overwriting
  await atomicWrite(path.join(dir, 'project.json'), rec.payload);
  return { restored: true, projectId, backupId, sha256: actualHash, projectRevision: rec.projectRevision };
}
