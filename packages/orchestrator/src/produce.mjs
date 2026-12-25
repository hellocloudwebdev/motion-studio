import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateProject, routeScenes, runProjectQA } from '../../core/src/index.mjs';
import { assessHostResources, createCheckpoint, runCancellableTask } from './scheduler.mjs';

// One-shot end-to-end production pipeline (ROADMAP §3):
// idea/plan -> validate -> route -> QA -> (optional narration) -> render
// (HyperFrames or mixed) -> (optional bounded repair) -> editorial + FCPXML
// interchange -> delivery package + integrity verification.
// Uses checkpoints, resource-aware concurrency clamping, and AbortSignal
// handling without blind retries.

export async function runProductionPipeline({
  idea = null,
  intakeOptions = {},
  project: initialProject = null,
  projectFile = null,
  projectRoot,
  outputRoot = null,
  quality = 'draft',
  useCache = true,
  autoRepair = true,
  exportStems = false,
  includeInterchange = true,
  colorGrade = null,
  workers = 1,
  runId = 'produce-' + Date.now(),
  signal,
  deps = {}
} = {}) {
  if (!projectRoot || typeof projectRoot !== 'string') throw new Error('projectRoot is required for runProductionPipeline.');
  if (!initialProject && !idea) throw new Error('Either project or idea is required for runProductionPipeline.');
  const root = path.resolve(projectRoot);
  await mkdir(root, { recursive: true });
  const resources = assessHostResources({ requestedWorkers: workers });
  const stages = [];
  const record = async (stage, data) => {
    stages.push({ stage, completedAt: new Date().toISOString(), status: 'ok' });
    await createCheckpoint(root, runId, { stage, stages: stages.map(s => s.stage), ...data }, { stage });
  };

  return runCancellableTask({
    signal,
    projectRoot: root,
    runId,
    stage: 'produce',
    checkpointState: { stages },
    task: async ({ signal: taskSignal }) => {
      let project = initialProject;
      let resolvedProjectFile = projectFile ? path.resolve(projectFile) : path.join(root, 'project.json');

      if (!project && idea) {
        if (typeof deps.generateProduction !== 'function') {
          throw new Error('deps.generateProduction is required when starting from a natural-language idea.');
        }
        const generated = await deps.generateProduction(idea, intakeOptions);
        project = generated.project;
        await writeFile(resolvedProjectFile, JSON.stringify(project, null, 2) + '\n', 'utf8');
        await record('plan', { projectId: project?.project?.id ?? null });
      }

      const validation = validateProject(project);
      if (!validation.valid) {
        throw Object.assign(new Error('Canonical Video IR failed validation before rendering.'), { validation });
      }
      const routing = routeScenes(project);
      const qa = runProjectQA(project, routing);
      await record('validate-route-qa', { valid: true, qaPassed: qa.passed, defects: qa.defects.length });

      if (typeof deps.generateNarration === 'function') {
        const narration = await deps.generateNarration({ project, projectFile: resolvedProjectFile, projectRoot: root, signal: taskSignal });
        if (narration?.project) project = narration.project;
        await record('narration', { generated: true });
      }

      const hasMixedEngines = routing.plans.some(plan => plan.tasks.some(task => task.engine !== 'hyperframes'));
      let renderManifest;
      if (hasMixedEngines && typeof deps.renderMixed === 'function') {
        renderManifest = await deps.renderMixed(project, {
          projectRoot: root, quality, workers: resources.effectiveWorkers,
          useCache, signal: taskSignal, throwOnQaFailure: false
        });
      } else if (typeof deps.renderHyperFrames === 'function') {
        renderManifest = await deps.renderHyperFrames(project, {
          projectRoot: root, quality, workers: resources.effectiveWorkers,
          useCache, signal: taskSignal, throwOnQaFailure: false
        });
      } else {
        throw new Error('No render dependency provided for runProductionPipeline.');
      }
      await record('render', { engine: renderManifest?.engine ?? null, verified: renderManifest?.verified === true });

      let repairResult = null;
      if (autoRepair && !renderManifest?.productionReady && typeof deps.runRepair === 'function') {
        repairResult = await deps.runRepair({ project, projectFile: resolvedProjectFile, projectRoot: root, quality, signal: taskSignal });
        if (repairResult?.renderManifests?.length) renderManifest = repairResult.renderManifests.at(-1);
        if (repairResult?.project) project = repairResult.project;
        await record('repair', { exitCode: repairResult?.exitCode ?? null });
      }

      let editorialAssembly = null;
      let editorialInterchangePath = null;
      if (typeof deps.createEditorialAssembly === 'function') {
        editorialAssembly = deps.createEditorialAssembly(project);
        if (includeInterchange && typeof deps.exportEditorialInterchange === 'function') {
          const interDir = path.join(root, 'editorial');
          await mkdir(interDir, { recursive: true });
          const exported = await deps.exportEditorialInterchange(editorialAssembly, { assetRoot: path.dirname(resolvedProjectFile), signal: taskSignal });
          if (exported?.fcpxmlPath || exported?.outputPath) {
            editorialInterchangePath = exported.fcpxmlPath || exported.outputPath;
          } else if (exported?.valid && typeof exported.xml === 'string') {
            editorialInterchangePath = path.join(interDir, 'handoff.fcpxml');
            await writeFile(editorialInterchangePath, exported.xml, 'utf8');
          }
        }
        await record('editorial-interchange', { hasInterchange: Boolean(editorialInterchangePath) });
      }

      let delivery = null;
      if (typeof deps.buildDeliveryPackage === 'function') {
        const audioInputs = typeof deps.audioInputsFromProject === 'function'
          ? await deps.audioInputsFromProject(project, resolvedProjectFile)
          : [];
        const engineProjects = typeof deps.discoverEngineProjects === 'function'
          ? await deps.discoverEngineProjects({ projectRoot: root })
          : [];
        const packageDir = path.resolve(outputRoot || path.join(root, 'deliverables'));
        const sourceVideo = renderManifest?.output;
        if (!sourceVideo) throw new Error('Render stage did not emit an output video path for delivery.');
        delivery = await deps.buildDeliveryPackage({
          project, projectFile: resolvedProjectFile, sourceVideo, projectRoot: root, outputRoot: packageDir,
          renderManifest, editorialAssembly, editorialInterchangePath,
          operationHistory: project.qa?.repairHistory || [],
          audioInputs, engineProjects, exportStems, colorGrade, requireCompleteLineage: true,
          signal: taskSignal
        });
        await record('deliver', { status: delivery?.status ?? null, accepted: delivery?.acceptance?.passed === true });
      }

      return {
        runId,
        projectId: project.project.id,
        resources,
        stages,
        validation,
        routing,
        qa,
        renderManifest,
        repairResult,
        editorialAssembly,
        editorialInterchangePath,
        delivery,
        accepted: delivery?.acceptance?.passed === true
      };
    }
  });
}

export async function loadProjectFile(projectFile) {
  return JSON.parse(await readFile(path.resolve(projectFile), 'utf8'));
}
