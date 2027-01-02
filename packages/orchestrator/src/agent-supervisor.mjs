import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BUILTIN_AGENT_PROFILES } from '../../agent-harness/src/agent-profiles.mjs';
import { createRunEventBuffer } from '../../agent-harness/src/event-stream.mjs';

// Dynamic Multi-Agent DAG Supervisor (Phase 4).
// Selects only relevant specialist roles from BUILTIN_AGENT_PROFILES, schedules
// independent tasks in parallel within bounded budgets/concurrency, serializes
// project mutations, validates structured output contracts, propagates parent
// cancellation cleanly, forbids child self-approval, and persists run records.

const VALID_STATUSES = new Set(['completed', 'blocked', 'failed']);
const projectMutexes = new Map();

export async function withProjectMutationLock(projectId, fn) {
  const key = String(projectId || '__global__');
  const prev = projectMutexes.get(key) || Promise.resolve();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  projectMutexes.set(key, prev.then(() => gate));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (projectMutexes.get(key) === gate) projectMutexes.delete(key);
  }
}

export function selectSpecialistRoles(taskText = '', { maxRoles = 6 } = {}) {
  const t = String(taskText || '').toLowerCase();
  const picked = ['motion-director'];
  if (/\b(3d|blender|cycles|eevee|three\.?js|webgl|geometry nodes|physics)\b/.test(t)) picked.push('3d-specialist');
  if (/\b(vfx|effectcraft|mask|matte|roto|compositing|tracking)\b/.test(t)) picked.push('vfx-specialist');
  if (/\b(typography|font|caption|subtitle|devanagari|hinglish|kinetic)\b/.test(t)) picked.push('typography-specialist');
  if (/\b(voice|narration|tts|kokoro|fish audio|gemini tts|hinglish|hindi|pronunciation|audio)\b/.test(t)) {
    picked.push('voice-director', 'narration', 'audio-qa');
  }
  if (!picked.includes('3d-specialist') && !picked.includes('vfx-specialist')) picked.push('motion-designer');
  if (/\b(render|export|encode|mux|filmcraft|fcpxml|delivery)\b/.test(t)) picked.push('render-engineer');
  picked.push('quality-reviewer');

  const known = new Set(BUILTIN_AGENT_PROFILES.map(p => p.id));
  return [...new Set(picked)].filter(id => known.has(id)).slice(0, Math.max(1, maxRoles));
}

export function validateAgentTaskOutput(raw, { taskId, agentId }) {
  const issues = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, issues: ['Output must be a JSON object.'] };
  }
  if (raw.taskId !== undefined && raw.taskId !== taskId) issues.push(`taskId mismatch (expected ${taskId}).`);
  if (raw.agentId !== undefined && raw.agentId !== agentId) issues.push(`agentId mismatch (expected ${agentId}).`);
  if (!VALID_STATUSES.has(raw.status)) issues.push('status must be "completed", "blocked", or "failed".');
  if (typeof raw.summary !== 'string' || !raw.summary.trim()) issues.push('summary must be a non-empty string.');
  for (const field of ['decisions', 'artifacts', 'evidence', 'risks', 'blockers', 'recommendedNextTasks', 'toolReceipts']) {
    if (raw[field] !== undefined && !Array.isArray(raw[field])) issues.push(`${field} must be an array.`);
  }
  if (issues.length) return { valid: false, issues };
  return {
    valid: true,
    output: {
      taskId,
      agentId,
      status: raw.status,
      summary: raw.summary.trim(),
      decisions: raw.decisions || [],
      artifacts: raw.artifacts || [],
      evidence: raw.evidence || [],
      risks: raw.risks || [],
      blockers: raw.blockers || [],
      recommendedNextTasks: raw.recommendedNextTasks || [],
      toolReceipts: raw.toolReceipts || [],
      inputVersion: raw.inputVersion ?? null,
      outputVersion: raw.outputVersion ?? null
    }
  };
}

function assertValidDag(tasks, { maxAgents, maxDepth }) {
  if (!Array.isArray(tasks) || tasks.length === 0) throw new Error('DAG requires at least one task.');
  if (tasks.length > maxAgents) throw new Error(`DAG task count (${tasks.length}) exceeds maxAgents (${maxAgents}).`);
  const map = new Map();
  for (const t of tasks) {
    if (!t?.id || !t?.agentId) throw new Error('Every task requires id and agentId.');
    if (map.has(t.id)) throw new Error(`Duplicate task id: ${t.id}`);
    const depth = Number(t.depth || 0);
    if (depth > maxDepth) throw new Error(`Task "${t.id}" depth (${depth}) exceeds maxDepth (${maxDepth}).`);
    map.set(t.id, t);
  }
  const indegree = new Map();
  const adj = new Map();
  for (const t of tasks) {
    indegree.set(t.id, 0);
    adj.set(t.id, []);
  }
  for (const t of tasks) {
    for (const dep of (t.dependsOn || [])) {
      if (!map.has(dep)) throw new Error(`Task "${t.id}" depends on unknown task "${dep}".`);
      adj.get(dep).push(t.id);
      indegree.set(t.id, indegree.get(t.id) + 1);
    }
  }
  const q = [...indegree.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  let visited = 0;
  while (q.length) {
    const id = q.shift();
    visited += 1;
    for (const next of adj.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) q.push(next);
    }
  }
  if (visited !== tasks.length) throw new Error('Agent task DAG contains a dependency cycle.');
  return map;
}

async function atomicSaveRun(storeDir, run) {
  if (!storeDir) return;
  await mkdir(storeDir, { recursive: true, mode: 0o700 });
  const file = path.join(storeDir, `${run.runId}.json`);
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(run, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function loadAgentRun(storeDir, runId) {
  if (!storeDir || !/^[a-zA-Z0-9_-]{1,80}$/.test(String(runId || ''))) return null;
  try {
    return JSON.parse(await readFile(path.join(storeDir, `${runId}.json`), 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

export async function listAgentRuns(storeDir) {
  if (!storeDir) return [];
  const entries = await readdir(storeDir).catch(() => []);
  const out = [];
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const run = await loadAgentRun(storeDir, name.slice(0, -5)).catch(() => null);
    if (run) out.push(run);
  }
  return out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export async function runAgentDag({
  runId = `dag-${Date.now()}-${randomBytes(2).toString('hex')}`,
  sessionId = null,
  projectId = null,
  tasks = [],
  storeDir = null,
  maxAgents = 8,
  maxConcurrent = 3,
  maxDepth = 2,
  maxRetries = 1,
  timeoutMs = 120_000,
  signal = null,
  resumeFrom = null,
  executor,
  onEvent = () => {}
} = {}) {
  if (typeof executor !== 'function') throw new Error('executor function is required for runAgentDag.');
  const taskMap = assertValidDag(tasks, { maxAgents, maxDepth });
  const eventBuffer = createRunEventBuffer({ maxEvents: 500 });
  const emit = evt => {
    const wrapped = eventBuffer.append(evt, { runId, sessionId });
    onEvent(wrapped);
  };

  const state = resumeFrom && resumeFrom.runId === runId
    ? structuredClone(resumeFrom)
    : {
      schemaVersion: '1.0.0',
      runId,
      sessionId,
      projectId,
      status: 'running',
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      tasks: Object.fromEntries(tasks.map(t => [t.id, {
        id: t.id,
        agentId: t.agentId,
        dependsOn: [...(t.dependsOn || [])],
        depth: Number(t.depth || 0),
        status: 'pending',
        attempts: 0,
        output: null,
        error: null,
        startedAt: null,
        completedAt: null
      }]))
    };

  const childControllers = new Map();
  const onParentAbort = () => {
    for (const c of childControllers.values()) c.abort(signal.reason || new Error('Parent run cancelled'));
  };
  if (signal) signal.addEventListener('abort', onParentAbort, { once: true });

  const persist = async () => {
    state.updatedAt = new Date().toISOString();
    await atomicSaveRun(storeDir, state);
  };

  emit({ type: 'run.started', event: 'run.started', projectId, taskCount: tasks.length });
  await persist();

  const active = new Map();
  const runOne = async task => {
    const rec = state.tasks[task.id];
    const depSnapshots = {};
    for (const dep of (task.dependsOn || [])) {
      depSnapshots[dep] = Object.freeze(structuredClone(state.tasks[dep].output));
    }
    rec.status = 'running';
    rec.startedAt = new Date().toISOString();
    emit({ type: 'agent.spawned', event: 'agent.spawned', taskId: task.id, agentId: task.agentId, dependsOn: task.dependsOn || [] });
    emit({ type: 'agent.started', event: 'agent.started', taskId: task.id, agentId: task.agentId });
    await persist();

    const childCtrl = new AbortController();
    childControllers.set(task.id, childCtrl);
    const taskTimer = setTimeout(() => childCtrl.abort(new Error(`Agent task "${task.id}" timed out after ${timeoutMs}ms.`)), timeoutMs);
    taskTimer.unref?.();
    const combined = signal ? AbortSignal.any([signal, childCtrl.signal]) : childCtrl.signal;

    let lastErr = null;
    try {
      for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
        if (combined.aborted) throw combined.reason || new Error('Cancelled');
        rec.attempts = attempt;
        try {
          const raw = await executor({
            task: Object.freeze(structuredClone(task)),
            dependencyOutputs: Object.freeze(depSnapshots),
            signal: combined,
            attempt,
            // Hard invariant: child agents may never self-approve governed actions.
            canSelfApprove: false,
            approvalDecision: undefined,
            withProjectLock: fn => withProjectMutationLock(projectId, fn),
            reportStatus: msg => emit({ type: 'agent.status', event: 'agent.status', taskId: task.id, agentId: task.agentId, status: String(msg || '').slice(0, 200) })
          });
          const check = validateAgentTaskOutput(raw, { taskId: task.id, agentId: task.agentId });
          if (!check.valid) throw new Error('Invalid agent output: ' + check.issues.join('; '));
          rec.output = check.output;
          rec.status = check.output.status === 'failed' ? 'failed' : 'completed';
          rec.error = check.output.status === 'failed' ? check.output.summary : null;
          rec.completedAt = new Date().toISOString();
          emit({ type: rec.status === 'completed' ? 'agent.completed' : 'agent.failed', event: rec.status === 'completed' ? 'agent.completed' : 'agent.failed', taskId: task.id, agentId: task.agentId, summary: check.output.summary });
          await persist();
          return;
        } catch (err) {
          lastErr = err;
          if (combined.aborted) break;
        }
      }
      if (combined.aborted) {
        rec.status = 'cancelled';
        rec.error = String(lastErr?.message || 'Cancelled');
        rec.completedAt = new Date().toISOString();
        emit({ type: 'agent.cancelled', event: 'agent.cancelled', taskId: task.id, agentId: task.agentId });
      } else {
        rec.status = 'failed';
        rec.error = String(lastErr?.message || 'Task failed');
        rec.completedAt = new Date().toISOString();
        emit({ type: 'agent.failed', event: 'agent.failed', taskId: task.id, agentId: task.agentId, error: rec.error });
      }
      await persist();
    } finally {
      clearTimeout(taskTimer);
      childControllers.delete(task.id);
    }
  };

  try {
    while (true) {
      if (signal?.aborted) {
        for (const rec of Object.values(state.tasks)) {
          if (rec.status === 'pending') {
            rec.status = 'cancelled';
            rec.error = 'Parent run cancelled';
            rec.completedAt = new Date().toISOString();
          }
        }
        break;
      }

      const pending = [...taskMap.values()].filter(t => state.tasks[t.id].status === 'pending');
      // Block any pending task whose dependency failed or was cancelled.
      let blockedAny = false;
      for (const t of pending) {
        const badDep = (t.dependsOn || []).find(d => ['failed', 'cancelled', 'blocked'].includes(state.tasks[d].status));
        if (badDep) {
          const rec = state.tasks[t.id];
          rec.status = 'blocked';
          rec.error = `Dependency "${badDep}" did not complete (${state.tasks[badDep].status}).`;
          rec.completedAt = new Date().toISOString();
          emit({ type: 'agent.failed', event: 'agent.failed', taskId: t.id, agentId: t.agentId, error: rec.error });
          blockedAny = true;
        }
      }
      if (blockedAny) await persist();

      const ready = [...taskMap.values()].filter(t => {
        if (state.tasks[t.id].status !== 'pending' || active.has(t.id)) return false;
        return (t.dependsOn || []).every(d => state.tasks[d].status === 'completed');
      });

      while (active.size < maxConcurrent && ready.length > 0) {
        const next = ready.shift();
        const p = runOne(next).finally(() => active.delete(next.id));
        active.set(next.id, p);
      }

      if (active.size === 0) break;
      await Promise.race(active.values());
    }

    if (active.size > 0) await Promise.allSettled(active.values());
    const statuses = Object.values(state.tasks).map(t => t.status);
    if (signal?.aborted || statuses.includes('cancelled')) state.status = 'cancelled';
    else if (statuses.some(s => s === 'failed' || s === 'blocked')) state.status = 'failed';
    else state.status = 'completed';
    state.completedAt = new Date().toISOString();
    await persist();
    emit({ type: `run.${state.status}`, event: `run.${state.status}`, status: state.status });
    return { run: state, events: eventBuffer.snapshot() };
  } finally {
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}
