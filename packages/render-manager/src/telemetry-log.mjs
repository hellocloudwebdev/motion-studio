// Phase 2 Task 2.3: Incremental JSONL render telemetry logger.
// Appends one structured JSON line per event without buffering unbounded memory.

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export function createTelemetryLogger(filePath, { baseFields = {} } = {}) {
  if (!filePath || typeof filePath !== 'string') {
    throw new TypeError('createTelemetryLogger requires a filePath.');
  }
  const resolved = path.resolve(filePath);
  let ensuredDir = false;
  let writeChain = Promise.resolve();
  let eventCount = 0;

  function log(event, fields = {}) {
    const entry = {
      ts: new Date().toISOString(),
      ...baseFields,
      event: String(event || 'event'),
      ...fields
    };
    const line = JSON.stringify(entry) + '\n';
    eventCount += 1;
    writeChain = writeChain.then(async () => {
      if (!ensuredDir) {
        await mkdir(path.dirname(resolved), { recursive: true });
        ensuredDir = true;
      }
      await appendFile(resolved, line, 'utf8');
    }).catch(() => {});
    return entry;
  }

  return {
    filePath: resolved,
    log,
    flush: () => writeChain,
    getCount: () => eventCount
  };
}

export async function readTelemetryEvents(filePath) {
  let raw;
  try {
    raw = await readFile(path.resolve(filePath), 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => JSON.parse(line));
}
