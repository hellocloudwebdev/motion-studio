import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

// File-backed Skills Manager for Motion Studio (skills/<id>/SKILL.md).
// Format matches standard SKILL.md YAML frontmatter used across Codex,
// Claude Code, OpenCode, and Antigravity. Strict ID validation + realpath
// containment prevents directory traversal or symlink escapes.

const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;

export function assertValidSkillId(id) {
  if (typeof id !== 'string' || !SKILL_ID_PATTERN.test(id)) {
    throw new Error('Skill ID must be 2-64 lowercase letters, digits, or hyphens (starting with a letter or digit).');
  }
  return id;
}

export function parseSkillMarkdown(raw, fallbackId = '') {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  let name = fallbackId;
  let description = '';
  let body = text;
  const fm = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (fm) {
    for (const line of fm[1].split('\n')) {
      const m = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
      if (!m) continue;
      const val = m[2].trim().replace(/^["']|["']$/g, '');
      if (m[1] === 'name' && val) name = val;
      if (m[1] === 'description') description = val;
    }
    body = fm[2].replace(/^\n+/, '');
  }
  return { name, description, body, content: text };
}

export function formatSkillMarkdown({ id, name, description, body }) {
  const safeName = String(name || id || '').replace(/[\r\n]+/g, ' ').trim();
  const safeDesc = String(description || '').replace(/[\r\n]+/g, ' ').trim();
  const quote = s => JSON.stringify(s);
  const cleanBody = String(body || '').replace(/\r\n/g, '\n').trim();
  return `---\nname: ${quote(safeName)}\ndescription: ${quote(safeDesc)}\n---\n\n${cleanBody}\n`;
}

async function resolveSkillDir(skillsRoot, id, { mustExist = false } = {}) {
  const safeId = assertValidSkillId(id);
  const base = path.resolve(skillsRoot);
  const target = path.resolve(base, safeId);
  const rel = path.relative(base, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Skill path escaped skills directory.');
  }
  if (mustExist) {
    const realBase = await realpath(base);
    const realTarget = await realpath(target);
    const realRel = path.relative(realBase, realTarget);
    if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new Error('Resolved skill path escaped skills directory.');
    }
  }
  return { safeId, dir: target, file: path.join(target, 'SKILL.md') };
}

async function writeFileAtomic(target, content) {
  const tmp = target + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(tmp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, target);
    await chmod(target, 0o644).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function listSkills({ skillsRoot }) {
  const base = path.resolve(skillsRoot);
  const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !SKILL_ID_PATTERN.test(entry.name)) continue;
    const skillFile = path.join(base, entry.name, 'SKILL.md');
    try {
      const [raw, info, children] = await Promise.all([
        readFile(skillFile, 'utf8'),
        stat(skillFile),
        readdir(path.join(base, entry.name)).catch(() => [])
      ]);
      const parsed = parseSkillMarkdown(raw, entry.name);
      skills.push({
        id: entry.name,
        name: parsed.name || entry.name,
        description: parsed.description || '',
        bytes: info.size,
        updatedAt: info.mtime.toISOString(),
        hasReferences: children.includes('references')
      });
    } catch {
      // Ignore folders without a readable SKILL.md
    }
  }
  return skills.sort((a, b) => a.id.localeCompare(b.id));
}

export async function getSkill(id, { skillsRoot }) {
  const { safeId, dir, file } = await resolveSkillDir(skillsRoot, id, { mustExist: true });
  const [raw, info, children] = await Promise.all([
    readFile(file, 'utf8'),
    stat(file),
    readdir(dir).catch(() => [])
  ]);
  const parsed = parseSkillMarkdown(raw, safeId);
  return {
    id: safeId,
    name: parsed.name || safeId,
    description: parsed.description || '',
    body: parsed.body,
    content: parsed.content,
    bytes: info.size,
    updatedAt: info.mtime.toISOString(),
    hasReferences: children.includes('references')
  };
}

export async function createSkill(input, { skillsRoot }) {
  const { safeId, dir, file } = await resolveSkillDir(skillsRoot, input?.id);
  const exists = await stat(file).then(() => true, () => false);
  if (exists) {
    const err = new Error('Skill already exists: ' + safeId);
    err.status = 409;
    throw err;
  }
  const content = typeof input?.content === 'string' && input.content.trim().startsWith('---')
    ? input.content.replace(/\r\n/g, '\n')
    : formatSkillMarkdown({ id: safeId, name: input?.name || safeId, description: input?.description || '', body: input?.body ?? input?.content ?? '' });
  await mkdir(dir, { recursive: true });
  await writeFileAtomic(file, content);
  return getSkill(safeId, { skillsRoot });
}

export async function updateSkill(id, input, { skillsRoot }) {
  const { safeId, file } = await resolveSkillDir(skillsRoot, id, { mustExist: true });
  const rawCurrent = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');
  const current = parseSkillMarkdown(rawCurrent, safeId);
  let content;
  if (typeof input?.content === 'string' && input.content.trim().startsWith('---')) {
    content = input.content.replace(/\r\n/g, '\n');
  } else {
    const nextName = input?.name !== undefined ? input.name : current.name;
    const nextDesc = input?.description !== undefined ? input.description : current.description;
    const nextBody = input?.body !== undefined ? input.body : (input?.content !== undefined ? input.content : current.body);
    const fmMatch = /^---\n([\s\S]*?)\n---\n?/.exec(rawCurrent);
    if (fmMatch) {
      const safeName = String(nextName || safeId).replace(/[\r\n]+/g, ' ').trim();
      const safeDesc = String(nextDesc || '').replace(/[\r\n]+/g, ' ').trim();
      const keptLines = [];
      let sawName = false;
      let sawDesc = false;
      for (const line of fmMatch[1].split('\n')) {
        if (/^name:\s*/.test(line)) { keptLines.push(`name: ${JSON.stringify(safeName)}`); sawName = true; }
        else if (/^description:\s*/.test(line)) { keptLines.push(`description: ${JSON.stringify(safeDesc)}`); sawDesc = true; }
        else keptLines.push(line);
      }
      if (!sawName) keptLines.unshift(`name: ${JSON.stringify(safeName)}`);
      if (!sawDesc) keptLines.splice(sawName ? 1 : 0, 0, `description: ${JSON.stringify(safeDesc)}`);
      const cleanBody = String(nextBody || '').replace(/\r\n/g, '\n').trim();
      content = `---\n${keptLines.join('\n')}\n---\n\n${cleanBody}\n`;
    } else {
      content = formatSkillMarkdown({ id: safeId, name: nextName, description: nextDesc, body: nextBody });
    }
  }
  await writeFileAtomic(file, content);
  return getSkill(safeId, { skillsRoot });
}

export async function deleteSkill(id, { skillsRoot }) {
  const { safeId, dir } = await resolveSkillDir(skillsRoot, id, { mustExist: true });
  await rm(dir, { recursive: true, force: true });
  return { ok: true, id: safeId, deleted: true };
}
