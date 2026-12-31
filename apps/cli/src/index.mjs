#!/usr/bin/env node
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateProject, routeScenes, runProjectQA, calculateTypeScale, persistQaRecord } from '../../../packages/core/src/index.mjs';
import { buildExecutionGraph, validateExecutionGraph, runProductionPipeline } from '../../../packages/orchestrator/src/index.mjs';
import { evaluateHostReadiness } from '../../../packages/orchestrator/src/host-readiness.mjs';
import { loadQualityGates } from '../../../packages/orchestrator/src/quality-gates.mjs';
import { compileHyperFramesProject } from '../../../packages/hyperframes-adapter/src/index.mjs';
import { renderDeliveryVariants, renderHyperFramesProject } from '../../../packages/render-manager/src/index.mjs';
import { renderMixedProject } from '../../../packages/render-manager/src/mixed-render.mjs';
import { runRepairLoop } from '../../../packages/repair-executor/src/index.mjs';
import { scanAssetDirectory, verifyAssetRegistry, approveAssetRights, attachAssetRegistry, probeAsset } from '../../../packages/asset-registry/src/index.mjs';
import { generateMediaDerivatives } from '../../../packages/media-derivatives/src/index.mjs';
import { createEditorialAssembly, validateEditorialAssembly } from '../../../packages/editorial-assembly/src/index.mjs';
import { exportEditorialInterchange } from '../../../packages/editorial-interchange/src/index.mjs';
import { importInterchangeIntoFilmCraft } from '../../../packages/editorial-interchange/src/filmcraft-commands.mjs';
import { renderEffectCraftScene } from '../../../packages/effectcraft-adapter/src/index.mjs';
import { aggregateProductionStats } from '../../../packages/orchestrator/src/failure-tracking.mjs';
import { buildDeliveryPackage, compareDeliveryPackages, discoverEngineProjects } from '../../../packages/delivery-manager/src/index.mjs';
import { audioInputsFromProject } from '../../../packages/delivery-manager/src/audio-inputs.mjs';
import { createOpenRouterProvider, generateProduction } from '../../../packages/creative-pipeline/src/index.mjs';
import { renderThreeJsScene } from '../../../packages/threejs-adapter/src/index.mjs';
import { createSecretStore } from '../../../packages/orchestrator/src/secret-store.mjs';
import { validateLocaleTag, validateNarrationDirection } from '../../../packages/speech-adapter/src/index.mjs';
import { resolveFishAudioConfig } from '../../../packages/speech-adapter/src/fish-audio.mjs';
import { generateProjectNarration, resolveFishSecretsFromStore } from '../../../packages/speech-adapter/src/narration.mjs';
import { resolveProviderSlotRuntime, getProviderSummary } from '../../../packages/orchestrator/src/provider-config.mjs';
import { createMotionStudioTools, createSession, loadSession, runAgentTurn } from '../../../packages/agent-harness/src/index.mjs';

const [command, file, ...args] = process.argv.slice(2);
const print = value => console.log(JSON.stringify(value, null, 2));
function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
function flags() { return new Set(args.filter(x => x.startsWith('--'))); }
async function load(pathName) { return JSON.parse(await readFile(pathName, 'utf8')); }
function paths(project, sourceFile) {
  const projectRoot = path.join(process.cwd(), 'projects', project.project.id);
  return { sourceRoot: path.dirname(path.resolve(sourceFile)), projectRoot, engineRoot: path.join(projectRoot, 'engines', 'hyperframes'), outputRoot: path.join(projectRoot, 'renders') };
}

if (command === 'assets') {
  const subcommand = file;
  if (subcommand === 'scan') {
    const root = args.find(x => !x.startsWith('--'));
    if (!root) throw new Error('Usage: motion-studio assets scan <directory> --output <registry.json> [--previous <registry.json>]');
    const previousFile = option('--previous', '');
    const previous = previousFile ? await load(previousFile) : null;
    const metadataByPath = previous ? Object.fromEntries((previous.assets || []).map(asset => [asset.relativePath, asset.metadata || {}])) : undefined;
    const registry = await scanAssetDirectory(root, { recursive: !flags().has('--no-recursive'), includeHidden: flags().has('--include-hidden'), maxFiles: Number(option('--max-files', '10000')), metadataByPath });
    const output = path.resolve(option('--output', path.join(root, 'asset-registry.json')));
    await writeFile(output, JSON.stringify(registry, null, 2) + '\n');
    print({ output, assetCount: registry.assetCount, summary: registry.summary, duplicates: registry.duplicates });
  } else if (subcommand === 'verify') {
    const registryFile = args.find(x => !x.startsWith('--'));
    if (!registryFile) throw new Error('Usage: motion-studio assets verify <registry.json> [--root <directory>]');
    const registry = await load(registryFile);
    const result = await verifyAssetRegistry(registry, { rootPath: option('--root', undefined) });
    const report = option('--report', '');
    if (report) await writeFile(path.resolve(report), JSON.stringify(result, null, 2) + '\n');
    print(result);
    if (!result.valid) process.exitCode = 4;
  } else if (subcommand === 'approve-rights') {
    const registryFile = args.find(x => !x.startsWith('--'));
    if (!registryFile) throw new Error('Usage: motion-studio assets approve-rights <registry.json> --asset-id <id> --actor <name> --license <license> --usage <scope> [--attribution <text>]');
    const registry = await load(registryFile);
    const updated = approveAssetRights(registry, { assetId: option('--asset-id', ''), actor: option('--actor', ''), license: option('--license', ''), usageScope: option('--usage', ''), attribution: option('--attribution', null), expiresAt: option('--expires-at', null), note: option('--note', '') });
    const output = path.resolve(option('--output', registryFile));
    await writeFile(output, JSON.stringify(updated, null, 2) + '\n');
    print({ updated: true, assetId: option('--asset-id', ''), output, needsRightsReview: updated.summary.needsRightsReview });
  } else if (subcommand === 'probe') {
    const assetFile = args.find(x => !x.startsWith('--'));
    if (!assetFile) throw new Error('Usage: motion-studio assets probe <media-file> [--ffprobe <path>]');
    const report = await probeAsset(assetFile, { ffprobePath: option('--ffprobe', undefined), timeoutMs: Number(option('--timeout-ms', '15000')) });
    print(report);
  } else if (subcommand === 'attach') {
    const projectFile = args.find(x => !x.startsWith('--'));
    const registryFile = option('--registry', '');
    if (!projectFile || !registryFile) throw new Error('Usage: motion-studio assets attach <project.json> --registry <registry.json> [--output <project-with-assets.json>]');
    const project = await load(projectFile), registry = await load(registryFile);
    const result = attachAssetRegistry(project, registry);
    const output = path.resolve(option('--output', 'project-with-assets.json'));
    await writeFile(output, JSON.stringify(result.project, null, 2) + '\n');
    print({ output, report: result.report });
  } else throw new Error('Unknown assets command. Use scan, verify, probe, approve-rights or attach.');
} else if (command === 'editorial' && file === 'plan') {
  const projectFile = args.find(x => !x.startsWith('--'));
  if (!projectFile) throw new Error('Usage: motion-studio editorial plan <project.json> --output <assembly.json>');
  const project = await load(projectFile);
  const assembly = createEditorialAssembly(project, { sequenceName: option('--sequence-name', undefined) });
  const output = option('--output', '');
  if (output) await writeFile(path.resolve(output), JSON.stringify(assembly, null, 2) + '\n');
  print(assembly);
  if (!assembly.summary.valid) process.exitCode = 2;
} else if (command === 'editorial' && file === 'validate') {
  const assemblyFile = args.find(x => !x.startsWith('--'));
  if (!assemblyFile) throw new Error('Usage: motion-studio editorial validate <assembly.json>');
  const result = validateEditorialAssembly(await load(assemblyFile));
  print(result);
  if (!result.valid) process.exitCode = 2;
} else if (command === 'interchange' && file === 'export') {
  const assemblyFile = args.find(x => !x.startsWith('--'));
  if (!assemblyFile) throw new Error('Usage: motion-studio interchange export <assembly.json> --output <sequence.fcpxml> [--asset-root <directory>] [--manifest <handoff.json>] [--allow-unsupported] (subcommand filmcraft builds a live .fcproj)');
  const assembly = await load(assemblyFile);
  const result = await exportEditorialInterchange(assembly, {
    assetRoot: option('--asset-root', undefined),
    sequenceName: option('--sequence-name', undefined),
    width: Number(option('--width', '1920')),
    height: Number(option('--height', '1080')),
    allowUnsupportedClips: args.includes('--allow-unsupported')
  });
  if (!result.valid) { print(result); process.exitCode = 2; }
  else {
    const output = option('--output', 'sequence.fcpxml');
    await writeFile(path.resolve(output), result.xml, 'utf8');
    const manifestPath = option('--manifest', 'editorial-handoff.json');
    await writeFile(path.resolve(manifestPath), JSON.stringify(result.manifest, null, 2) + '\n', 'utf8');
    print({ valid: true, output: path.resolve(output), manifest: path.resolve(manifestPath), warnings: result.issues });
  }
} else if (command === 'interchange' && file === 'filmcraft') {
  // FilmCraft handoff: import a Motion Studio FCPXML interchange into a real
  // .fcproj through FilmCraft's own file.import (which accepts interchange
  // documents and links the referenced media). Fails closed when
  // filmcraft-cli is not installed.
  const fcpxmlFile = args.find(x => !x.startsWith('--'));
  if (!fcpxmlFile) throw new Error('Usage: motion-studio interchange filmcraft <sequence.fcpxml> --project <out.fcproj> [--filmcraft-cli <path>]');
  const result = await importInterchangeIntoFilmCraft({
    fcpxmlPath: path.resolve(fcpxmlFile),
    projectPath: path.resolve(option('--project', 'imported.fcproj')),
    filmcraftCommand: option('--filmcraft-cli', undefined)
  });
  print(result);
  if (!result.ok) process.exitCode = 2;
} else if (command === 'media' && file === 'derive') {
  const source = args.find(x => !x.startsWith('--'));
  const outputDir = option('--output-dir', 'media-derived');
  if (!source) throw new Error('Usage: motion-studio media derive <media-file> --output-dir <directory> [--profile all|proxy|preview] [--overwrite]');
  const result = await generateMediaDerivatives(source, outputDir, {
    profile: option('--profile', 'all'),
    thumbnailAtSeconds: Number(option('--at-seconds', '1')),
    ffmpegPath: option('--ffmpeg', undefined), ffprobePath: option('--ffprobe', undefined),
    timeoutMs: Number(option('--timeout-ms', '120000')), overwrite: flags().has('--overwrite')
  });
  const manifestPath = option('--manifest', '');
  if (manifestPath) await writeFile(path.resolve(manifestPath), JSON.stringify(result, null, 2) + '\n');
  print(result);
} else if (command === 'render-effectcraft') {
  // EffectCraft adapter (free default specialist engine): IR scene → engine
  // commands → .ecproj → rendered, FFprobe-verified MP4.
  const sceneId = args.find(value => !value.startsWith('--'));
  if (!file || !sceneId) throw new Error('Usage: motion-studio render-effectcraft <project.json> <scene-id> [--quality draft|standard|high] [--project-root <workspace-directory>] [--filmcraft-cli <path>]');
  const project = await load(file);
  const projectRoot = path.resolve(option('--project-root', path.dirname(path.resolve(file))));
  const relativeProjectRoot = path.relative(path.resolve(process.cwd()), projectRoot);
  if (!relativeProjectRoot || relativeProjectRoot.startsWith('..') || path.isAbsolute(relativeProjectRoot)) throw new Error('--project-root must be a child directory of the current workspace.');
  const receipt = await renderEffectCraftScene(project, sceneId, { projectRoot, quality: option('--quality', 'draft'), effectcraftCommand: option('--effectcraft-cli', undefined), timeoutMs: Number(option('--timeout-ms', '600000')) });
  print(receipt);
  if (!receipt.verified) process.exitCode = 2;
} else if (command === 'render-threejs') {
  const sceneId = args.find(value => !value.startsWith('--'));
  if (!file || !sceneId) throw new Error('Usage: motion-studio render-threejs <project.json> <scene-id> [--quality draft|standard|high] [--project-root <workspace-directory>]');
  const project = await load(file);
  const projectRoot = path.resolve(option('--project-root', path.dirname(path.resolve(file))));
  const relativeProjectRoot = path.relative(path.resolve(process.cwd()), projectRoot);
  if (!relativeProjectRoot || relativeProjectRoot.startsWith('..') || path.isAbsolute(relativeProjectRoot)) throw new Error('--project-root must be a child directory of the current workspace.');
  const receipt = await renderThreeJsScene(project, sceneId, { projectRoot, installRoot: process.cwd(), quality: option('--quality', 'draft'), timeoutMs: Number(option('--timeout-ms', '600000')) });
  print(receipt);
  if (!receipt.verified) process.exitCode = 2;
} else if (command === 'narration-generate') {
  if (!file) throw new Error('Usage: motion-studio narration-generate <project.json> [--project-root <projects/project-id>] [--speech-provider fish-audio|local] [--speech-transport api|mcp] [--speech-base-url <url>] [--speech-mcp-url <url>] [--speech-mcp-tool <name>] [--speech-auth-mode auto|api-key|bearer|none] [--speech-model <fish-audio-model-id>] [--speech-voice <fish-audio-voice-id>] [--speech-speed <0.5-2>] [--locale en-US] [--pronunciation "Term=Phonetic"]…');
  for (const secretFlag of ['--api-key', '--speech-api-key', '--auth-token', '--speech-auth-token']) {
    if (args.includes(secretFlag)) throw new Error('Do not pass secrets via ' + secretFlag + '. Set FISH_AUDIO_API_KEY or FISH_AUDIO_AUTH_TOKEN in a protected local environment or secretStore.');
  }
  const speechProvider = option('--speech-provider', 'fish-audio');
  if (speechProvider !== 'local' && speechProvider !== 'fish-audio') throw new Error('--speech-provider must be "local" or "fish-audio".');
  const speechModel = option('--speech-model', undefined);
  if (speechModel !== undefined && speechProvider !== 'fish-audio') throw new Error('--speech-model only applies when --speech-provider is fish-audio.');
  const speechVoice = option('--speech-voice', undefined);
  const speechSpeed = option('--speech-speed', undefined);
  const speechSpeedNumber = speechSpeed === undefined ? undefined : Number(speechSpeed);
  const speechTransport = option('--speech-transport', undefined);
  const speechBaseUrl = option('--speech-base-url', undefined);
  const speechMcpUrl = option('--speech-mcp-url', undefined);
  const speechMcpTool = option('--speech-mcp-tool', undefined);
  const speechAuthMode = option('--speech-auth-mode', undefined);
  if ((speechVoice !== undefined || speechSpeedNumber !== undefined) && speechProvider !== 'fish-audio') throw new Error('--speech-voice and --speech-speed only apply when --speech-provider is fish-audio.');
  if ((speechTransport !== undefined || speechBaseUrl !== undefined || speechMcpUrl !== undefined || speechMcpTool !== undefined || speechAuthMode !== undefined) && speechProvider !== 'fish-audio') throw new Error('--speech-transport, --speech-base-url, --speech-mcp-url, --speech-mcp-tool and --speech-auth-mode only apply when --speech-provider is fish-audio.');
  if (speechSpeed !== undefined && (!Number.isFinite(speechSpeedNumber) || speechSpeedNumber < 0.5 || speechSpeedNumber > 2)) throw new Error('--speech-speed must be a number between 0.5 and 2.');
  const locale = option('--locale', undefined);
  if (locale !== undefined) validateLocaleTag(locale);
  const pronunciationSpecs = [];
  for (let index = args.indexOf('--pronunciation'); index >= 0; index = args.indexOf('--pronunciation', index + 1)) {
    if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error('--pronunciation requires a "Term=Phonetic" value.');
    pronunciationSpecs.push(args[index + 1]);
  }
  const direction = validateNarrationDirection({ locale, speed: speechSpeedNumber, pronunciation: pronunciationSpecs });
  const needsSecretStore = speechProvider === 'fish-audio' && String(speechAuthMode ?? process.env.FISH_AUDIO_AUTH_MODE ?? 'auto').trim().toLowerCase() !== 'none' && !process.env.FISH_AUDIO_API_KEY && !process.env.FISH_API_KEY && !process.env.FISH_AUDIO_AUTH_TOKEN;
  const secretStore = needsSecretStore ? createSecretStore() : null;
  if (speechProvider === 'fish-audio') {
    const fishSecrets = await resolveFishSecretsFromStore({ env: process.env, authMode: speechAuthMode, secretStore });
    resolveFishAudioConfig(process.env, { apiKey: fishSecrets.apiKey, authToken: fishSecrets.authToken, authMode: speechAuthMode, transport: speechTransport, baseUrl: speechBaseUrl, mcpUrl: speechMcpUrl, mcpTool: speechMcpTool, model: speechModel, voiceId: speechVoice });
  }
  const sourceProject = await load(file);
  const projectId = sourceProject.project?.id;
  if (typeof projectId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(projectId)) throw new Error('Project id must contain only letters, numbers, underscores or hyphens.');
  const projectsRoot = path.resolve(process.cwd(), 'projects');
  const projectRoot = path.resolve(option('--project-root', path.join(projectsRoot, projectId)));
  const relative = path.relative(projectsRoot, projectRoot);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('--project-root must remain inside the current workspace projects directory.');
  await mkdir(projectRoot, { recursive: true });
  const realProjectsRoot = await realpath(projectsRoot);
  const realProjectRoot = await realpath(projectRoot);
  const realRelative = path.relative(realProjectsRoot, realProjectRoot);
  if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) throw new Error('Resolved project root escaped the workspace projects directory.');
  const projectFile = path.join(realProjectRoot, 'project.json');
  try {
    const existing = await load(projectFile);
    if (JSON.stringify(existing) !== JSON.stringify(sourceProject)) throw new Error('A different project already exists in this project workspace.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; await writeFile(projectFile, JSON.stringify(sourceProject, null, 2) + '\n', { flag: 'wx' }); }
  const initialProject = await load(projectFile);
  const generated = await generateProjectNarration(initialProject, {
    projectRoot: realProjectRoot, speechProvider, model: speechModel, voiceId: speechVoice, speed: speechSpeedNumber,
    locale: direction.locale, pronunciation: direction.pronunciation, transport: speechTransport, baseUrl: speechBaseUrl,
    mcpUrl: speechMcpUrl, mcpTool: speechMcpTool, authMode: speechAuthMode, gain: Number(option('--gain', '1')),
    timeoutMs: Number(option('--timeout-ms', '120000')), env: process.env, secretStore
  });
  const validation = validateProject(generated.project);
  if (!validation.valid) throw new Error('Generated narration project failed Canonical Video IR validation: ' + JSON.stringify(validation.issues));
  await writeFile(projectFile, JSON.stringify(generated.project, null, 2) + '\n');
  print({ provider: generated.provider, segments: generated.segments, assetIds: generated.assetIds, captionCount: generated.captionCount, projectFile, projectId, projectRevision: generated.project.project.revision || 1, validation, rightsReviewRequired: true });
} else if (command === 'plan') {
  const optionValues = new Set(['--duration', '--audience', '--purpose', '--language', '--platform', '--aspect-ratio', '--model', '--output', '--references-json', '--assets-json', '--brand-json']);
  const ideaParts = [];
  let skipValue = false;
  for (const value of [file, ...args]) {
    if (!value) continue;
    if (skipValue) { skipValue = false; continue; }
    if (value.startsWith('--')) { if (optionValues.has(value)) skipValue = true; continue; }
    ideaParts.push(value);
  }
  const idea = ideaParts.join(' ').trim();
  if (!idea) throw new Error('Usage: motion-studio plan "<video idea>" [--duration 45] [--audience <text>] [--purpose <text>] [--language English] [--platform youtube] [--aspect-ratio 16:9] [--output <directory>] [--allow-web-search]');
  const options = {
    durationSeconds: option('--duration', undefined) === undefined ? undefined : Number(option('--duration', undefined)),
    audience: option('--audience', undefined), purpose: option('--purpose', undefined),
    language: option('--language', undefined), platform: option('--platform', undefined), aspectRatio: option('--aspect-ratio', undefined)
  };
  const referencesFile = option('--references-json', '');
  const assetsFile = option('--assets-json', '');
  const brandFile = option('--brand-json', '');
  if (referencesFile) options.references = await load(referencesFile);
  if (assetsFile) options.suppliedAssets = await load(assetsFile);
  if (brandFile) options.brand = await load(brandFile);
  const provider = createOpenRouterProvider({ model: option('--model', process.env.MOTION_STUDIO_MODEL), enableWebSearch: flags().has('--allow-web-search') });
  const production = await generateProduction(provider, { idea, options });
  if (production.status === 'needs-input') { print(production); process.exitCode = 3; }
  else {
    const outputDir = path.resolve(option('--output', path.join(process.cwd(), 'projects', production.project.project.id)));
    await mkdir(outputDir, { recursive: true });
    const projectFile = path.join(outputDir, 'project.json'), planFile = path.join(outputDir, 'production-plan.json');
    const plan = { ...production }; delete plan.project;
    await writeFile(projectFile, JSON.stringify(production.project, null, 2) + '\n', { flag: 'wx' });
    await writeFile(planFile, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' });
    print({ status: production.status, projectFile, planFile, validation: production.validation, acceptance: production.acceptance });
  }
} else if (command === 'qa-approve') {
  if (!file) throw new Error('Usage: motion-studio qa-approve <project-with-qa.json> --actor <name> [--note <text>] [--output <path>]');
  const project = await load(file);
  const runs = project.qa?.runs || [];
  const latest = runs.at(-1);
  if (!latest || latest.passed !== true || latest.productionReady !== true) throw new Error('Only a passing, production-ready QA run can be approved.');
  const repairPlan = (project.qa?.repairHistory || []).findLast(item => item.runId === latest.id) || { attempt: 0, status: 'no-action', actions: [] };
  const actor = option('--actor', 'producer');
  const approved = persistQaRecord(project, {
    run: { id: latest.id, renderManifest: latest.renderManifest, createdAt: latest.createdAt },
    qaResult: latest, repairPlan,
    approval: { approved: true, actor, note: option('--note', '') }
  });
  const output = path.resolve(option('--output', 'project-approved.json'));
  await writeFile(output, JSON.stringify(approved, null, 2) + '\n');
  print({ approved: true, runId: latest.id, actor, output });
} else if (['validate', 'route', 'qa', 'graph', 'preflight', 'compile', 'render', 'deliver'].includes(command)) {
  if (!file) throw new Error('Usage: motion-studio ' + command + ' <project.json> [--host-checks <host-checks.json>] [--output <path>]');
  const project = await load(file);
  const validation = validateProject(project);
  if (command === 'validate') { print(validation); if (!validation.valid) process.exitCode = 1; }
  else if (command === 'route') {
    const availableEngines = args.filter(x => !x.startsWith('--'));
    const routing = routeScenes(project, { availableEngines: availableEngines.length ? availableEngines : undefined });
    print(routing);
  } else if (command === 'qa') {
    const routing = routeScenes(project);
    print({ validation, routing, qa: runProjectQA(project, routing) });
  } else if (command === 'graph') {
    const routing = routeScenes(project);
    const graph = buildExecutionGraph(routing);
    print({ routing, graph, graphValidation: validateExecutionGraph(graph) });
  } else if (command === 'preflight') {
    if (!validation.valid) { print({ validation, ready: false }); process.exitCode = 1; }
    else {
      const hostChecksFile = option('--host-checks', '');
      if (!hostChecksFile) throw new Error('preflight requires --host-checks <host-checks.json> with verified host evidence.');
      const routing = routeScenes(project);
      const readiness = evaluateHostReadiness(routing, await load(hostChecksFile));
      print({ validation, routing, readiness });
      if (!readiness.ready) process.exitCode = 3;
    }
  } else if (command === 'deliver') {
    const sourceVideo = args.find(x => !x.startsWith('--'));
    if (!sourceVideo) throw new Error('Usage: motion-studio deliver <project.json> <rendered.mp4> [--reflow] [--quality draft|standard|high] [--no-engine-projects]');
    const target = paths(project, file);
    let renderManifest = null;
    try { renderManifest = JSON.parse(await readFile(path.resolve(sourceVideo) + '.render.json', 'utf8')); } catch {}
    const assembly = createEditorialAssembly(project);
    // --reflow: aspect-mismatched targets are re-rendered from a reflowed IR
    // (true per-profile layout) instead of pad-barring the master.
    const variantSources = flags().has('--reflow')
      ? await renderDeliveryVariants(project, {
          targets: project.delivery.targets,
          projectRoot: target.projectRoot,
          sourceRoot: target.sourceRoot,
          quality: option('--quality', 'draft')
        })
      : {};
    // M1.8: engine projects created during the production (EffectCraft/FilmCraft/
    // Blender) are conditionally packaged from the workspace; --no-engine-projects
    // opts out when a producer wants a media-only bundle.
    const delivery = await buildDeliveryPackage({ project, projectFile: file, sourceVideo, projectRoot: target.projectRoot, outputRoot: option('--output', path.join(target.projectRoot, 'deliverables')), renderManifest, editorialAssembly: assembly, operationHistory: project.qa?.repairHistory || [], audioInputs: await audioInputsFromProject(project, file), variantSources, exportStems: flags().has('--stems') ? true : undefined, engineProjects: flags().has('--no-engine-projects') ? [] : await discoverEngineProjects({ projectRoot: target.projectRoot }) });
    print(delivery);
    if (!delivery.acceptance.passed) process.exitCode = 2;
  } else if (command === 'compile' || command === 'render') {
    if (!validation.valid) { print(validation); process.exitCode = 1; }
    else {
      const target = paths(project, file);
      const outputDir = option('--output', target.engineRoot);
      if (command === 'compile') {
        const result = await compileHyperFramesProject(project, { outputDir, sourceRoot: target.sourceRoot });
        print({ outputDir: result.outputDir, rootHtml: path.join(result.outputDir, 'index.html'), manifest: result.manifest, warnings: result.warnings });
      } else {
        const quality = option('--quality', 'draft');
        // Repair-cycle budget defaults to the governed quality gates; the
        // explicit flag overrides the policy.
        const qualityGates = await loadQualityGates(path.resolve('configs/quality-gates.json'));
        const result = await renderHyperFramesProject(project, {
          projectRoot: target.projectRoot, engineRoot: option('--engine-dir', target.engineRoot),
          outputRoot: option('--render-dir', target.outputRoot), installRoot: process.cwd(),
          sourceRoot: target.sourceRoot, quality, workers: Number(option('--workers', '1')),
          repairAttempt: Number(option('--repair-attempt', '0')),
          maxRepairAttempts: Number(option('--max-repair-attempts', String(qualityGates.repair.maxCycles))),
          mediaAnalysis: {
            ocr: !flags().has('--no-ocr'), requireOcr: flags().has('--require-ocr'),
            requireContinuousAudio: flags().has('--require-continuous-audio'),
            strictFreeze: flags().has('--strict-freeze'),
            blackDurationSeconds: Number(option('--black-duration', '0.25')),
            freezeDurationSeconds: Number(option('--freeze-duration', '2')),
            silenceDurationSeconds: Number(option('--silence-duration', '2.5'))
          }
        });
        print(result);
        if (!result.productionReady) process.exitCode = 2;
      }
    }
  }
} else if (command === 'render-mixed') {
  // Mixed 2D/3D path: routes each scene to its engine (HyperFrames scoped
  // segments / Blender frame sequences), assembles in IR scene order and
  // verifies the master. Concurrency stays 1; fails closed on unsupported
  // shapes (mixed engines in one scene, non-contiguous timelines).
  if (!file) throw new Error('Usage: motion-studio render-mixed <project.json> [--quality draft] [--threads 2] [--project-root <dir>]');
  const mixedProject = await load(file);
  const mixedValidation = validateProject(mixedProject);
  if (!mixedValidation.valid) { print(mixedValidation); process.exitCode = 1; }
  else {
    const target = paths(mixedProject, file);
    const result = await renderMixedProject(mixedProject, {
      projectRoot: option('--project-root', target.projectRoot),
      outputRoot: option('--render-dir', target.outputRoot),
      quality: option('--quality', 'draft'),
      threads: Number(option('--threads', '2')),
      installRoot: process.cwd()
    });
    print(result);
    if (!result.verified || !result.productionReady) process.exitCode = 2;
  }
} else if (command === 'repair') {
  // Repair loop entry (design §4.2 step 1). No shell spawning: the executor
  // renders through render-manager's fixed-executable argv paths, workers
  // always 1 and placeholders always off.
  if (!file) throw new Error('Usage: motion-studio repair <project.json> [--max-cycles N] [--no-targeted] [--quality draft] [--dry-run] [--project-root <dir>]');
  const maxCyclesRaw = option('--max-cycles', undefined);
  const projectRootOption = option('--project-root', undefined);
  let projectRootResolved = null;
  if (projectRootOption) {
    projectRootResolved = path.resolve(projectRootOption);
    const relativeProjectRoot = path.relative(path.resolve(process.cwd()), projectRootResolved);
    if (!relativeProjectRoot || relativeProjectRoot.startsWith('..') || path.isAbsolute(relativeProjectRoot)) throw new Error('--project-root must be a child directory of the current workspace.');
  }
  const result = await runRepairLoop({
    projectFile: path.resolve(file),
    configPath: path.resolve('configs/quality-gates.json'),
    maxCyclesOverride: maxCyclesRaw === undefined ? undefined : Number(maxCyclesRaw),
    quality: option('--quality', 'draft'),
    dryRun: flags().has('--dry-run'),
    targetedRerender: flags().has('--no-targeted') ? false : undefined,
    ...(projectRootResolved ? { projectRoot: projectRootResolved } : {})
  });
  print({
    status: result.status,
    exitCode: result.exitCode,
    runId: result.run?.id ?? null,
    cycles: result.cycles,
    patch: result.patch ?? null,
    wouldEscalate: result.wouldEscalate ?? null,
    escalationReasons: result.escalationReasons ?? [],
    escalations: result.escalations.map(item => ({ jsonPath: item.jsonPath, markdownPath: item.markdownPath })),
    creativeCritique: result.creativeCritique ? { provider: result.creativeCritique.provider, verdict: result.creativeCritique.verdict, findings: result.creativeCritique.findings?.length ?? 0, repairsApplied: result.creativeCritique.repairsApplied ?? null, unresolvedAdvisory: result.creativeCritique.unresolvedAdvisory?.length ?? 0, error: result.creativeCritique.error ?? null } : null,
    renderManifests: result.renderManifests.map(manifest => ({ output: manifest.output, verified: manifest.verified, productionReady: manifest.productionReady, resumed: manifest.resumed === true })),
    errors: result.errors
  });
  process.exitCode = result.exitCode;
} else if (command === 'produce') {
  const ideaText = option('--idea', null);
  if (!file && !ideaText) throw new Error('Usage: motion-studio produce <project.json> | --idea "<video idea>" [--quality draft|standard|high] [--stems] [--no-repair] [--no-interchange] [--no-cache] [--project-root <dir>]');
  const project = file && !file.startsWith('--') ? await load(file) : null;
  const projectRoot = path.resolve(option('--project-root', project ? paths(project, file).projectRoot : path.join(process.cwd(), 'projects', 'produce-' + Date.now())));
  const result = await runProductionPipeline({
    idea: ideaText,
    project,
    projectFile: file && !file.startsWith('--') ? file : path.join(projectRoot, 'project.json'),
    projectRoot,
    quality: option('--quality', 'draft'),
    useCache: !flags().has('--no-cache'),
    autoRepair: !flags().has('--no-repair'),
    exportStems: flags().has('--stems'),
    includeInterchange: !flags().has('--no-interchange'),
    deps: {
      generateProduction: (idea, opts) => generateProduction(createOpenRouterProvider(), { idea, options: opts }),
      renderHyperFrames: renderHyperFramesProject,
      renderMixed: renderMixedProject,
      runRepair: ({ projectFile: pf, projectRoot: pr, quality: q }) => runRepairLoop({ projectFile: pf, projectRoot: pr, quality: q }),
      createEditorialAssembly,
      exportEditorialInterchange,
      buildDeliveryPackage,
      audioInputsFromProject,
      discoverEngineProjects
    }
  });
  print(result);
  if (result.status === 'cancelled' || !result.result?.accepted) process.exitCode = 2;
} else if (command === 'compare-deliveries') {
  const dirA = file, dirB = args.find(x => !x.startsWith('--'));
  if (!dirA || !dirB) throw new Error('Usage: motion-studio compare-deliveries <deliveryDirA> <deliveryDirB>');
  const comparison = await compareDeliveryPackages(dirA, dirB);
  print(comparison);
  if (!comparison.reproducible) process.exitCode = 1;
} else if (command === 'report') {
  // P4.3 production failure tracking: aggregate repair rates, escalations and
  // acceptance across all project workspaces into one machine-readable report.
  const target = paths({ project: { id: 'report' } }, file || 'project.json');
  const stats = await aggregateProductionStats(path.resolve(process.cwd(), 'projects'));
  print(stats);
  if (option('--out', undefined)) {
    const outFile = path.resolve(option('--out', 'failure-report.json'));
    await writeFile(outFile, JSON.stringify(stats, null, 2) + '\n', 'utf8');
    console.error('Failure report written to ' + outFile);
  }
} else if (command === 'chat') {
  const promptParts = [];
  const chatOptVals = new Set(['--session', '--mode', '--permission', '--project', '--provider', '--model', '--base-url']);
  let skip = false;
  for (const tok of [file, ...args]) {
    if (!tok) continue;
    if (skip) { skip = false; continue; }
    if (tok.startsWith('--')) { if (chatOptVals.has(tok)) skip = true; continue; }
    promptParts.push(tok);
  }
  const userMsg = promptParts.join(' ').trim();
  if (!userMsg) throw new Error('Usage: motion-studio chat "<message>" [--session <id>] [--mode plan|build] [--permission ask|allow-workspace] [--project <id>] [--provider <name>] [--model <id>] [--base-url <url>]');
  const secretStore = createSecretStore();
  const llmSlot = await resolveProviderSlotRuntime('llm', { env: process.env, secretStore });
  const summary = await getProviderSummary({ env: process.env, secretStore });
  const sessionId = option('--session', null);
  const session = sessionId ? await loadSession(sessionId) : await createSession({ mode: option('--mode', 'build'), permissionMode: option('--permission', 'ask'), projectId: option('--project', null), provider: option('--provider', llmSlot.provider), model: option('--model', llmSlot.model) });
  if (option('--mode', null)) session.mode = option('--mode', 'build');
  if (option('--permission', null)) session.permissionMode = option('--permission', 'ask');
  const tools = createMotionStudioTools({ projectsRoot: path.resolve(process.cwd(), 'projects'), env: process.env, secretStore });
  const result = await runAgentTurn({
    session, userMessage: userMsg,
    llmConfig: { provider: option('--provider', llmSlot.provider), baseUrl: option('--base-url', llmSlot.baseUrl || undefined), model: option('--model', llmSlot.model || undefined), authMode: llmSlot.authMode, apiKey: llmSlot.apiKey, authToken: llmSlot.authToken },
    tools, configuredSlots: summary.slots.map(sl => ({ id: sl.id, provider: sl.provider, hasKey: Boolean(sl.hasApiKey || sl.hasAuthToken) }))
  });
  print({ sessionId: result.session.id, status: result.status, mode: result.session.mode, pendingApproval: result.pendingApproval, reply: result.assistantMessage?.content || '', steps: result.steps });
  if (result.status === 'awaiting-approval') process.exitCode = 3;
} else if (command === 'type-scale') {
  const width = Number(option('--width', '1920')), height = Number(option('--height', '1080'));
  print(calculateTypeScale({ width, height }));
} else if (command === 'doctor') {
  const { spawnSync } = await import('node:child_process');
  const { MOTION_RENDER_NAME, MOTION_RENDER_VERSION, resolveChromiumExecutable } = await import('../../../packages/render-manager/src/motion-render.mjs');
  const checks = [['Node.js', process.execPath, ['--version']], ['npm', 'npm', ['--version']], ['FFmpeg', 'ffmpeg', ['-version']], ['FFprobe', 'ffprobe', ['-version']], ['Tesseract OCR (optional)', 'tesseract', ['--version']], ['Blender', 'blender', ['--version']]];
  const results = checks.map(([name, executable, cmdArgs]) => {
    const result = spawnSync(executable, cmdArgs, { encoding: 'utf8', stdio: 'pipe', shell: false });
    return { name, available: result.status === 0, version: (result.stdout || result.stderr || '').trim().split(/\r?\n/)[0] || null };
  });
  const browser = await resolveChromiumExecutable();
  results.splice(5, 0, { name: MOTION_RENDER_NAME, available: Boolean(browser), version: browser ? `${MOTION_RENDER_NAME}@${MOTION_RENDER_VERSION} (${browser.source})` : null });
  print({ nodeMajor: Number(process.versions.node.split('.')[0]), minimumNodeMajor: 24, checks: results, craftMcpClient: '@motion-studio/craft-mcp-client', note: 'Run scripts/doctor.mjs for installed craft-tool (FilmCraft/EffectCraft) state.' });
  if (Number(process.versions.node.split('.')[0]) < 24) process.exitCode = 1;
} else {
  console.log('Motion Studio CLI 1.0.0-alpha.1\nCommands: chat "<message>" [--session <id>] [--mode plan|build] [--permission ask|allow-workspace] [--project <id>] [--provider <name>] [--model <id>] [--base-url <url>], produce <project.json>|--idea "<idea>" [--quality draft|standard|high] [--stems] [--no-repair] [--no-interchange] [--no-cache], plan "<video idea>" [--model openrouter/free] [--allow-web-search], narration-generate <project.json> [--speech-provider fish-audio|local] [--speech-transport api|mcp] [--speech-base-url <url>] [--speech-mcp-url <url>] [--speech-mcp-tool <name>] [--speech-auth-mode auto|api-key|bearer|none] [--speech-model <fish-audio-model-id>] [--speech-voice <id>] [--speech-speed <0.5-2>] [--locale en-US] [--pronunciation "Term=Phonetic"]…, render-threejs <project.json> <scene-id> [--project-root <directory>], render-effectcraft <project.json> <scene-id> [--project-root <directory>], assets scan|verify|probe|approve-rights|attach, media derive, editorial plan|validate, interchange export, interchange filmcraft <sequence.fcpxml> --project <out.fcproj>, compare-deliveries <deliveryDirA> <deliveryDirB>, report [--out failure-report.json], doctor, validate <project.json>, route <project.json>, qa <project.json>, graph <project.json>, preflight <project.json> --host-checks <host-checks.json>, compile <project.json>, render <project.json> [--quality draft|standard|high], render-mixed <project.json> [--quality draft] [--threads 2] [--project-root <dir>], repair <project.json> [--max-cycles N] [--no-targeted] [--quality draft] [--dry-run] [--project-root <dir>], deliver <project.json> <rendered.mp4> [--reflow] [--stems] [--quality draft|standard|high], qa-approve <project-with-qa.json> --actor <name>, type-scale --width 1920 --height 1080');
}
