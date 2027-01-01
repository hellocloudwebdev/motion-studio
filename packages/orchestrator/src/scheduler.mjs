import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// M1.9 resource-aware scheduling, bounded atomic checkpoints, and safe
// cancellation handling without blind write retries.

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

function assertRunId(runId) {
  if (typeof runId !== 'string' || !ID_PATTERN.test(runId)) {
    throw new Error('runId must be 1-80 characters of [a-zA-Z0-9_-].');
  }
  return runId;
}

export function assessHostResources({
  freeBytes = os.freemem(),
  totalBytes = os.totalmem(),
  cpuCount = os.cpus().length,
  requestedWorkers = 1,
  minFreeMemoryBytes = 2 * 1024 * 1024 * 1024,
  minTotalMemoryBytes = 4 * 1024 * 1024 * 1024
} = {}) {
  const requested = Math.max(1, Math.min(4, Number(requestedWorkers) || 1));
  const reasons = [];
  let effectiveWorkers = requested;
  if (Number.isFinite(freeBytes) && freeBytes < minFreeMemoryBytes) {
    effectiveWorkers = 1;
    reasons.push('FREE_MEMORY_LOW');
  }
  if (Number.isFinite(totalBytes) && totalBytes < minTotalMemoryBytes) {
    effectiveWorkers = 1;
    reasons.push('TOTAL_MEMORY_LOW');
  }
  if (Number.isFinite(cpuCount) && cpuCount <= 2) {
    effectiveWorkers = Math.min(effectiveWorkers, 1);
    reasons.push('CPU_COUNT_LOW');
  }
  return {
    effectiveWorkers,
    requestedWorkers: requested,
    constrained: effectiveWorkers < requested || reasons.length > 0,
    reasons,
    freeBytes,
    totalBytes,
    cpuCount
  };
}

function checkpointsDir(projectRoot, runId) {
  if (!projectRoot || typeof projectRoot !== 'string') throw new Error('projectRoot is required.');
  return path.join(path.resolve(projectRoot), 'checkpoints', assertRunId(runId));
}

export async function createCheckpoint(projectRoot, runId, state, { stage = 'unknown', keep = 3 } = {}) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('Checkpoint state must be an object.');
  const dir = checkpointsDir(projectRoot, runId);
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const existing = (await readdir(dir).catch(() => [])).filter(name => /^cp-\d+-.+\.json$/.test(name));
  const maxSeq = existing.reduce((max, name) => Math.max(max, Number((name.match(/^cp-(\d+)-/) || [])[1] || 0)), 0);
  const seq = String(maxSeq + 1).padStart(4, '0');
  const file = path.join(dir, `cp-${seq}-${stamp}.json`);
  const record = { schemaVersion: 1, runId, stage, createdAt: new Date().toISOString(), state: structuredClone(state) };
  const tmp = file + '.tmp-' + process.pid;
  await writeFile(tmp, JSON.stringify(record, null, 2) + '\n', 'utf8');
  await rename(tmp, file);
  await pruneCheckpoints(projectRoot, runId, { keep });
  return { path: file, record };
}

export async function loadLatestCheckpoint(projectRoot, runId) {
  const dir = checkpointsDir(projectRoot, runId);
  let entries;
  try { entries = (await readdir(dir)).filter(name => /^cp-\d+-.+\.json$/.test(name)).sort(); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!entries.length) return null;
  const latest = path.join(dir, entries.at(-1));
  return { path: latest, record: JSON.parse(await readFile(latest, 'utf8')) };
}

export async function pruneCheckpoints(projectRoot, runId, { keep = 3 } = {}) {
  if (!Number.isInteger(keep) || keep < 1) throw new Error('keep must be a positive integer.');
  const dir = checkpointsDir(projectRoot, runId);
  let entries;
  try { entries = (await readdir(dir)).filter(name => /^cp-\d+-.+\.json$/.test(name)).sort(); }
  catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
  const toDelete = entries.slice(0, Math.max(0, entries.length - keep));
  for (const name of toDelete) await rm(path.join(dir, name), { force: true });
  return toDelete.length;
}

export async function runCancellableTask({ signal, projectRoot, runId, stage = 'task', checkpointState = {}, task } = {}) {
  if (typeof task !== 'function') throw new Error('task function is required.');
  if (signal?.aborted) {
    const cp = projectRoot && runId ? await createCheckpoint(projectRoot, runId, { ...checkpointState, status: 'cancelled' }, { stage }) : null;
    return { status: 'cancelled', checkpoint: cp?.path ?? null, reason: 'aborted-before-start' };
  }
  try {
    const result = await task({ signal });
    return { status: 'completed', result };
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') {
      const cp = projectRoot && runId ? await createCheckpoint(projectRoot, runId, { ...checkpointState, status: 'cancelled', error: error?.message || 'aborted' }, { stage }) : null;
      return { status: 'cancelled', checkpoint: cp?.path ?? null, reason: error?.message || 'aborted' };
    }
    if (projectRoot && runId) {
      await createCheckpoint(projectRoot, runId, { ...checkpointState, status: 'failed', error: error?.message || String(error) }, { stage });
    }
    throw error;
  }
}

// Probes local CPU, RAM, and optional GPU VRAM (NVIDIA CUDA via nvidia-smi or Apple Silicon MPS).
// Never throws on missing GPU tooling; falls back cleanly to device: 'cpu'.
export async function probeComputeHardware({ platform = process.platform, arch = process.arch, timeoutMs = 4000 } = {}) {
  const cpuCount = os.cpus().length;
  const totalMemoryMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMemoryMb = Math.round(os.freemem() / (1024 * 1024));
  if (platform === 'darwin' && arch === 'arm64') {
    return { device: 'mps', gpuName: 'Apple Silicon (Metal/MPS)', vramMb: totalMemoryMb, cpuCount, totalMemoryMb, freeMemoryMb, recommendedLocalTts: totalMemoryMb >= 16384 ? 'qwen3-tts-1.7b' : 'kokoro-82m-local' };
  }
  const nvidia = await new Promise(resolve => {
    let out = '';
    let settled = false;
    const done = val => { if (!settled) { settled = true; clearTimeout(t); resolve(val); } };
    const t = setTimeout(() => { try { p.kill(); } catch {} done(null); }, timeoutMs);
    let p;
    try {
      p = spawn('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { return done(null); }
    p.stdout?.setEncoding('utf8');
    p.stdout?.on('data', d => { out += d; });
    p.once('error', () => done(null));
    p.once('close', code => {
      if (code !== 0 || !out.trim()) return done(null);
      const line = out.trim().split(/\r?\n/)[0];
      const [name, memStr] = line.split(',').map(s => s.trim());
      const vramMb = Number(memStr);
      done(Number.isFinite(vramMb) && vramMb > 0 ? { name, vramMb } : null);
    });
  });
  if (nvidia) {
    return {
      device: 'cuda',
      gpuName: nvidia.name,
      vramMb: nvidia.vramMb,
      cpuCount, totalMemoryMb, freeMemoryMb,
      recommendedLocalTts: nvidia.vramMb >= 6144 ? 'qwen3-tts-1.7b' : (nvidia.vramMb >= 4096 ? 'qwen3-tts-0.6b' : 'kokoro-82m-local')
    };
  }
  return { device: 'cpu', gpuName: null, vramMb: 0, cpuCount, totalMemoryMb, freeMemoryMb, recommendedLocalTts: 'kokoro-82m-local' };
}
