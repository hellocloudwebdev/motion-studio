import { validateProject } from './validate-project.mjs';

// Phase 2: versioned Canonical Video IR migrations & deterministic round-trip
// serialization. Never mutates inputs and preserves unknown/namespaced adapter
// extension data rather than dropping it.

export const CURRENT_IR_SCHEMA_VERSION = '1.0.0';

function parseSemver(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || '').trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

function toRationalFrameRate(rawFps) {
  if (rawFps && typeof rawFps === 'object' && Number.isInteger(rawFps.numerator) && rawFps.numerator > 0 && Number.isInteger(rawFps.denominator) && rawFps.denominator > 0) {
    return { numerator: rawFps.numerator, denominator: rawFps.denominator };
  }
  const n = Number(rawFps);
  if (!Number.isFinite(n) || n <= 0) return { numerator: 30, denominator: 1 };
  if (Math.abs(n - 23.976) < 0.01) return { numerator: 24000, denominator: 1001 };
  if (Math.abs(n - 29.97) < 0.01) return { numerator: 30000, denominator: 1001 };
  if (Math.abs(n - 59.94) < 0.01) return { numerator: 60000, denominator: 1001 };
  return { numerator: Math.round(n), denominator: 1 };
}

const MIGRATIONS = new Map();

export function registerIrMigration(fromVersion, toVersion, migrateFn) {
  if (typeof fromVersion !== 'string' || typeof toVersion !== 'string' || typeof migrateFn !== 'function') {
    throw new TypeError('registerIrMigration requires (fromVersion, toVersion, migrateFn).');
  }
  MIGRATIONS.set(`${fromVersion}->${toVersion}`, { fromVersion, toVersion, migrateFn });
}

// Built-in legacy 0.9.0 -> 1.0.0 migration (converts numeric fps/durationSeconds
// into rational frameRate + integer totalDurationFrames, keeps all custom data).
registerIrMigration('0.9.0', '1.0.0', (doc, warnings) => {
  const next = structuredClone(doc);
  next.project = next.project && typeof next.project === 'object' ? next.project : {};
  if (!next.project.frameRate) {
    next.project.frameRate = toRationalFrameRate(next.project.fps ?? 30);
    delete next.project.fps;
    warnings.push({ code: 'MIGRATED_FRAME_RATE', message: 'Converted legacy numeric fps to rational frameRate.' });
  }
  const fpsVal = next.project.frameRate.numerator / next.project.frameRate.denominator;
  if (!Number.isInteger(next.project.totalDurationFrames) && Number.isFinite(Number(next.project.durationSeconds))) {
    next.project.totalDurationFrames = Math.max(1, Math.round(Number(next.project.durationSeconds) * fpsVal));
    delete next.project.durationSeconds;
    warnings.push({ code: 'MIGRATED_TOTAL_DURATION', message: 'Converted legacy durationSeconds to integer totalDurationFrames.' });
  }
  if (Array.isArray(next.scenes)) {
    next.scenes = next.scenes.map(scene => {
      if (!scene || typeof scene !== 'object') return scene;
      const copy = { ...scene };
      if (!Number.isInteger(copy.durationFrames) && Number.isFinite(Number(copy.durationSeconds))) {
        copy.durationFrames = Math.max(1, Math.round(Number(copy.durationSeconds) * fpsVal));
        delete copy.durationSeconds;
        warnings.push({ code: 'MIGRATED_SCENE_DURATION', message: `Converted scene "${copy.id || '(unnamed)'}" durationSeconds to integer frames.` });
      }
      return copy;
    });
  }
  next.schemaVersion = '1.0.0';
  return next;
});

export function migrateProject(project, { targetVersion = CURRENT_IR_SCHEMA_VERSION } = {}) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) {
    throw new TypeError('migrateProject expects a JSON object.');
  }
  const fromVersion = typeof project.schemaVersion === 'string' && project.schemaVersion.trim()
    ? project.schemaVersion.trim()
    : '0.9.0';
  const warnings = [];
  const applied = [];

  if (fromVersion === targetVersion) {
    const copy = structuredClone(project);
    const validation = validateProject(copy);
    return { project: copy, migrated: false, applied, fromVersion, toVersion: targetVersion, warnings, validation };
  }

  const fromParsed = parseSemver(fromVersion);
  const targetParsed = parseSemver(targetVersion);
  if (fromParsed && targetParsed && fromParsed.major > targetParsed.major) {
    throw new Error(`Refusing to downgrade future IR schemaVersion ${fromVersion} to ${targetVersion}.`);
  }

  let current = structuredClone(project);
  let cursor = fromVersion;
  const visited = new Set([cursor]);
  while (cursor !== targetVersion) {
    const candidates = [...MIGRATIONS.values()].filter(m => m.fromVersion === cursor);
    if (candidates.length === 0) {
      throw new Error(`No migration path registered from IR schemaVersion ${cursor} to ${targetVersion}.`);
    }
    const step = candidates.find(m => m.toVersion === targetVersion) || candidates[0];
    if (visited.has(step.toVersion)) {
      throw new Error(`Migration cycle detected at schemaVersion ${step.toVersion}.`);
    }
    current = step.migrateFn(current, warnings);
    applied.push(`${step.fromVersion}->${step.toVersion}`);
    visited.add(step.toVersion);
    cursor = step.toVersion;
  }

  const validation = validateProject(current);
  return { project: current, migrated: applied.length > 0, applied, fromVersion, toVersion: targetVersion, warnings, validation };
}

export function serializeProject(project) {
  return JSON.stringify(project, null, 2) + '\n';
}

export function deserializeProject(jsonText, { autoMigrate = false, targetVersion = CURRENT_IR_SCHEMA_VERSION } = {}) {
  if (typeof jsonText !== 'string') throw new TypeError('deserializeProject requires a JSON string.');
  const parsed = JSON.parse(jsonText);
  if (autoMigrate) return migrateProject(parsed, { targetVersion });
  return { project: parsed, migrated: false, applied: [], fromVersion: parsed?.schemaVersion ?? null, toVersion: parsed?.schemaVersion ?? null, warnings: [], validation: validateProject(parsed) };
}
