// Phase 9: Content-addressed local render/asset cache with SHA-256 keys,
// traversal protection, stats, and deterministic LRU byte-budget pruning.

import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const HEX64 = /^[a-f0-9]{64}$/i;

function assertKey(key) {
  const k = String(key || '').toLowerCase();
  if (!HEX64.test(k)) {
    const err = new Error('Cache key must be a 64-char SHA-256 hex digest.');
    err.code = 'INVALID_CACHE_KEY';
    throw err;
  }
  return k;
}

export function computeCacheKey(input) {
  const payload = typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input);
  return createHash('sha256').update(payload).digest('hex');
}

export function createRenderAssetCache({ cacheDir, maxBytes = 2 * 1024 * 1024 * 1024 } = {}) {
  if (!cacheDir || typeof cacheDir !== 'string') throw new Error('cacheDir is required.');
  const root = path.resolve(cacheDir);
  const indexFile = path.join(root, 'index.json');
  const budgetBytes = Math.max(1024, Number(maxBytes) || 2 * 1024 * 1024 * 1024);

  async function loadIndex() {
    try {
      const parsed = JSON.parse(await readFile(indexFile, 'utf8'));
      return parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object'
        ? parsed
        : { schemaVersion: '1.0.0', entries: {} };
    } catch (err) {
      if (err.code === 'ENOENT') return { schemaVersion: '1.0.0', entries: {} };
      throw err;
    }
  }

  async function saveIndex(index) {
    await mkdir(root, { recursive: true });
    await writeFile(indexFile, JSON.stringify(index, null, 2) + '\n', 'utf8');
  }

  function safeEntryPath(key, ext = '.bin') {
    const validKey = assertKey(key);
    const safeExt = /^\.[a-z0-9]{1,8}$/i.test(ext) ? ext.toLowerCase() : '.bin';
    const target = path.resolve(root, validKey.slice(0, 2), `${validKey}${safeExt}`);
    const rel = path.relative(root, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Cache path escapes cache root.');
    return target;
  }

  async function lookup(key) {
    const k = assertKey(key);
    const index = await loadIndex();
    const entry = index.entries[k];
    if (!entry) return null;
    const target = safeEntryPath(k, entry.ext);
    try {
      const info = await stat(target);
      if (!info.isFile()) return null;
      entry.lastAccessedAt = new Date().toISOString();
      await saveIndex(index);
      return { key: k, path: target, bytes: info.size, meta: entry.meta || {} };
    } catch {
      delete index.entries[k];
      await saveIndex(index);
      return null;
    }
  }

  async function storeFile(key, sourceFile, { meta = {} } = {}) {
    const k = assertKey(key);
    const ext = path.extname(sourceFile) || '.bin';
    const target = safeEntryPath(k, ext);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(sourceFile, target);
    const info = await stat(target);
    const now = new Date().toISOString();
    const index = await loadIndex();
    index.entries[k] = {
      ext: path.extname(target),
      bytes: info.size,
      createdAt: now,
      lastAccessedAt: now,
      meta: structuredClone(meta)
    };
    await saveIndex(index);
    return { key: k, path: target, bytes: info.size };
  }

  async function prune({ targetBytes = budgetBytes } = {}) {
    const limit = Math.max(0, Number(targetBytes) || 0);
    const index = await loadIndex();
    const items = Object.entries(index.entries).map(([key, e]) => ({ key, ...e }));
    let total = items.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0);
    if (total <= limit) return { removed: 0, freedBytes: 0, remainingBytes: total };
    items.sort((a, b) => String(a.lastAccessedAt || a.createdAt || '').localeCompare(String(b.lastAccessedAt || b.createdAt || '')));
    let removed = 0;
    let freedBytes = 0;
    for (const item of items) {
      if (total <= limit) break;
      await rm(safeEntryPath(item.key, item.ext), { force: true }).catch(() => {});
      delete index.entries[item.key];
      const sz = Number(item.bytes) || 0;
      total -= sz;
      freedBytes += sz;
      removed += 1;
    }
    await saveIndex(index);
    return { removed, freedBytes, remainingBytes: Math.max(0, total) };
  }

  async function stats() {
    const index = await loadIndex();
    const values = Object.values(index.entries);
    const totalBytes = values.reduce((sum, e) => sum + (Number(e.bytes) || 0), 0);
    return { cacheDir: root, count: values.length, totalBytes, maxBytes: budgetBytes };
  }

  return { lookup, storeFile, prune, stats, computeCacheKey };
}
