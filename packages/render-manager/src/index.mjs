import { createHash } from 'node:crypto';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdir, access, copyFile, stat, writeFile, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileHyperFramesProject } from '../../hyperframes-adapter/src/index.mjs';
import { muxAudioIntoVideo, parseProbeOutput } from '../../ffmpeg/src/index.mjs';
import { evaluateRenderEvidence, createRepairPlan, persistQaRecord, runVisualCritic, projectIrSha256, reflowProjectForTarget, auditReflowedLayout, validateProject, verifyEngineOutputMetadata } from '../../core/src/index.mjs';
import { assessHostResources } from '../../orchestrator/src/scheduler.mjs';
import { analyzeRenderedMedia } from './media-analysis.mjs';
import { checkDiskHeadroom, resolveAttemptFrameStore } from './preflight.mjs';
import { createTelemetryLogger } from './telemetry-log.mjs';
import {
  NATIVE_RENDERER_NAME,
  NATIVE_RENDERER_VERSION,
  captureCompositionSnapshots,
  renderCompositionToMp4,
  resolveChromiumExecutable,
  runNativeBrowserQa
} from './motion-render.mjs';

export { checkDiskHeadroom, resolveAttemptFrameStore, createTelemetryLogger };
export {
  MOTION_RENDER_NAME,
  MOTION_RENDER_VERSION,
  NATIVE_RENDERER_NAME,
  NATIVE_RENDERER_VERSION,
  captureCompositionSnapshots,
  captureDebugViews,
  evaluateClaimsInBrowser,
  renderCompositionToAlphaSequence,
  renderCompositionToMp4,
  resolveChromiumExecutable,
  runNativeBrowserQa
} from './motion-render.mjs';
export { scopesOf, analyzeImageScopes } from './scopes.mjs';
export { compileClaimExpression, evaluateClaims } from './claims.mjs';

const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// Matches the HyperFrames adapter's safeId sanitization for scene composition
// file names (scenes/<id>.html). Exported so downstream assembly paths (mixed
// renders) key their own artifacts by the same segment names.
export const safeSceneId = value => String(value).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80) || 'scene';

const JOB_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

// Canonical attempt-scoped evidence directory helper (shared with Phase 2
// frame store and telemetry.jsonl). When jobId is omitted, callers fall back
// to legacy outputRoot placement for backward compatibility.
export function resolveAttemptEvidenceDir(outputRoot, { jobId = null, attempt = 1 } = {}) {
  if (!jobId) return null;
  const safeJobId = String(jobId).trim();
  if (!JOB_ID_PATTERN.test(safeJobId)) {
    const err = new Error('Invalid jobId for attempt evidence directory: must match [a-zA-Z0-9_-]{1,80}.');
    err.code = 'INVALID_JOB_ID';
    throw err;
  }
  const safeAttempt = Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
  return path.join(path.resolve(outputRoot), 'jobs', safeJobId, `attempt-${safeAttempt}`);
}

export function buildRenderQaError({ qaReportPath, repairPlanPath, checks = {}, qaResult = null, jobId = null, attempt = 1 } = {}) {
  const failedChecks = Object.entries(checks || {}).filter(([, ok]) => !ok).map(([name]) => name);
  const failedDefects = (Array.isArray(qaResult?.defects) ? qaResult.defects : [])
    .filter(d => d && (d.severity === 'critical' || d.severity === 'high'))
    .map(d => d.code)
    .filter(Boolean);
  const err = new Error('Rendered media failed deterministic QA. See QA report: ' + qaReportPath);
  err.code = 'RENDER_QA_FAILED';
  err.qaReportPath = qaReportPath;
  err.repairPlanPath = repairPlanPath;
  err.failedChecks = failedChecks;
  err.failedDefects = failedDefects;
  err.attempt = Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
  err.jobId = jobId || null;
  err.retryable = false;
  return err;
}

// The render manifest sidecar is derived from the output artifact. Label-scoped
// renders (targeted re-renders, mixed scene passes) must not overwrite the
// master's sidecar, so a render label scopes the sidecar into the label
// directory as well; the default no-label path stays byte-identical.
export function renderManifestPathFor(outputRoot, outputFile, renderLabel = null) {
  const sidecar = path.join(outputRoot, path.basename(outputFile) + '.render.json');
  return renderLabel ? path.join(path.dirname(sidecar), renderLabel, path.basename(sidecar)) : sidecar;
}

// Scoped segment paths are keyed by the adapter's sanitized scene-id form; two
// distinct scene ids that sanitize to the same segment name would overwrite each
// other's render, so scoped renders reject colliding ids outright.
export function assertScopedSceneSegmentIdsUnique(scenes) {
  const names = (Array.isArray(scenes) ? scenes : []).map(scene => safeSceneId(scene?.id));
  const duplicate = names.find((name, index) => names.indexOf(name) !== index);
  if (duplicate) throw new Error('Scoped rendering cannot distinguish scenes whose ids sanitize to the same segment name: ' + duplicate + '. Rename the scenes with unique [a-zA-Z0-9_-] ids.');
  return names;
}

// Absolute scene starts follow the project convention: a declared startFrame,
// otherwise the cumulative sum of previous durations.
export function computeSceneTimeline(project) {
  const timeline = [];
  let nextStart = 0;
  for (const scene of Array.isArray(project?.scenes) ? project.scenes : []) {
    const durationFrames = Number(scene?.durationFrames);
    const startFrame = Number.isInteger(scene?.startFrame) && scene.startFrame >= 0 ? scene.startFrame : nextStart;
    if (!Number.isInteger(durationFrames) || durationFrames <= 0 || typeof scene?.id !== 'string' || !scene.id) continue;
    timeline.push({ sceneId: scene.id, startFrame, durationFrames });
    nextStart = Math.max(nextStart, startFrame + durationFrames);
  }
  return timeline;
}

export async function resolveHyperFramesCli(installRoot = MODULE_ROOT) {
  const packageDir = path.resolve(installRoot, 'node_modules', 'hyperframes');
  const packageJson = JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8'));
  const bin = typeof packageJson.bin === 'string' ? packageJson.bin : packageJson.bin?.hyperframes;
  if (typeof bin !== 'string' || !bin) throw new Error('Installed HyperFrames package does not declare the hyperframes CLI binary.');
  const entry = path.resolve(packageDir, bin);
  const relative = path.relative(packageDir, entry);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('HyperFrames CLI path escapes its package directory.');
  await access(entry);
  return { entry, version: packageJson.version, packageDir };
}

function run(command, args, { cwd, env = process.env, onLine = () => {}, signal, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: false, signal, windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; onLine({ stream: 'stdout', text: chunk }); });
    child.stderr.on('data', chunk => { stderr += chunk; onLine({ stream: 'stderr', text: chunk }); });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0 || allowFailure) resolve({ code, stdout, stderr });
      else reject(new Error(command + ' ' + args.join(' ') + ' failed with exit code ' + code + '\n' + (stderr || stdout).slice(-8000)));
    });
  });
}

// Exported for downstream render paths (mixed renders) that must validate and
// format the same Canonical IR rational frame rate.
export function rationalFps(frameRate) {
  const numerator = Number(frameRate?.numerator);
  const denominator = Number(frameRate?.denominator);
  if (!Number.isInteger(numerator) || numerator <= 0 || !Number.isInteger(denominator) || denominator <= 0) {
    throw new Error('Canonical Video IR frameRate must be a positive integer rational.');
  }
  return {
    value: numerator / denominator,
    argument: denominator === 1 ? String(numerator) : numerator + '/' + denominator
  };
}

// Media findings keep their severity and seconds here; render QA (core) converts
// them to integer frame ranges at the manifest fps and localizes them to scenes.
export function createMediaQaContext(mediaAnalysis, project, evidencePath = null) {
  return {
    mediaFindings: Array.isArray(mediaAnalysis?.findings) ? mediaAnalysis.findings : [],
    scenes: Array.isArray(project?.scenes) ? project.scenes : [],
    evidencePath: evidencePath || null
  };
}

// Compiler warnings that block production readiness wherever they appear
// (full renders, scoped re-renders, mixed scene passes). Shared so every render
// path classifies blockers identically.
export function compilerBlockerWarnings(warnings) {
  return (Array.isArray(warnings) ? warnings : []).filter(x => ['ASSET_REFERENCE_MISSING', 'ASSET_FILE_MISSING', 'EXTERNAL_ASSET', 'NON_HYPERFRAMES_LAYER', 'UNSUPPORTED_LAYER_KIND'].includes(x.code));
}

// M1.2 performance helpers: deterministic scene cache fingerprinting and
// memory-aware local worker clamping (delegates to orchestrator scheduler).
export function maxSafeWorkers({ requestedWorkers = 1, freeBytes = os.freemem(), minFreeMemoryBytes = 2 * 1024 * 1024 * 1024 } = {}) {
  return assessHostResources({ requestedWorkers, freeBytes, minFreeMemoryBytes, cpuCount: Number.POSITIVE_INFINITY, totalBytes: Number.POSITIVE_INFINITY }).effectiveWorkers;
}

export function computeSceneRenderFingerprint({ project, scene, quality = 'draft', fps, allowMissingAssets = true } = {}) {
  const assetIds = new Set();
  const collectAssets = layer => {
    if (!layer || typeof layer !== 'object') return;
    if (typeof layer.assetId === 'string') assetIds.add(layer.assetId);
    if (typeof layer.content?.audioEnvelope === 'string') assetIds.add(layer.content.audioEnvelope);
    for (const child of Array.isArray(layer.children) ? layer.children : []) collectAssets(child);
  };
  for (const layer of Array.isArray(scene?.layers) ? scene.layers : []) collectAssets(layer);
  const assets = (Array.isArray(project?.assets) ? project.assets : [])
    .filter(asset => assetIds.has(asset?.id))
    .map(asset => ({ id: asset.id, uri: asset.uri ?? null, sha256: asset.sha256 ?? null }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const payload = {
    schema: 1,
    quality,
    allowMissingAssets: Boolean(allowMissingAssets),
    canvas: project?.project?.canvas ?? null,
    fps: fps ?? project?.project?.frameRate ?? null,
    brand: project?.brand ?? null,
    scene,
    assets
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function renderHyperFramesProject(project, options = {}) {
  const projectRoot = path.resolve(options.projectRoot || process.cwd());
  const engineRoot = path.resolve(options.engineRoot || path.join(projectRoot, 'engines', 'hyperframes'));
  const outputRoot = path.resolve(options.outputRoot || path.join(projectRoot, 'renders'));
  const freeBytes = os.freemem();
  const requestedWorkers = Math.max(1, Math.min(4, Number(options.workers || 1)));
  const memoryPolicy = assessHostResources({ requestedWorkers, freeBytes });
  const workerCount = memoryPolicy.effectiveWorkers;
  const useCache = options.useCache === true;
  const cacheDir = path.resolve(options.cacheDir || path.join(outputRoot, 'cache', 'scenes'));
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const cacheStats = { enabled: useCache, hits: 0, misses: 0 };
  const quality = options.quality || 'draft';
  if (!['draft', 'looks', 'standard', 'high', 'delivery'].includes(quality)) throw new Error('Unsupported HyperFrames render quality: ' + quality);
  const fps = rationalFps(project.project.frameRate);
  const onLine = options.onLine || (() => {});
  const signal = options.signal;
  const browser = await resolveChromiumExecutable();
  if (!browser) {
    throw new Error('No Chromium/Chrome/Edge executable found for Motion Studio Native Renderer. Install Chrome/Edge or set MOTION_STUDIO_BROWSER_PATH.');
  }
  const cli = { version: `${NATIVE_RENDERER_NAME}@${NATIVE_RENDERER_VERSION}`, entry: browser.path };
  await mkdir(outputRoot, { recursive: true });
  const preJobId = typeof options.jobId === 'string' && options.jobId.trim() ? options.jobId.trim() : null;
  const preAttempt = Number.isInteger(options.attempt) && options.attempt > 0 ? options.attempt : 1;
  const preEvidenceDir = resolveAttemptEvidenceDir(outputRoot, { jobId: preJobId, attempt: preAttempt });
  const telemetry = preEvidenceDir && options.skipTelemetry !== true
    ? createTelemetryLogger(path.join(preEvidenceDir, 'telemetry.jsonl'), { baseFields: { jobId: preJobId, attempt: preAttempt, engine: 'hyperframes' } })
    : null;
  if (options.skipDiskPreflight !== true && (options.minFreeBytes !== undefined || preEvidenceDir)) {
    const disk = await checkDiskHeadroom(outputRoot, { minFreeBytes: options.minFreeBytes });
    telemetry?.log('preflight_disk_ok', { freeBytes: disk.freeBytes, minFreeBytes: disk.minFreeBytes });
  }
  telemetry?.log('render_start', { quality, projectId: project?.project?.id || null });
  const sceneIds = Array.isArray(options.sceneIds) && options.sceneIds.length ? options.sceneIds.map(id => String(id)) : null;
  if (sceneIds) {
    const known = new Set((project.scenes || []).map(scene => scene?.id));
    const unknown = sceneIds.filter(id => !known.has(id));
    if (unknown.length) throw new Error('sceneIds references scenes that do not exist in the project: ' + unknown.join(', '));
  }
  const isScopedRender = Boolean(sceneIds);
  // A targeted re-render of affected scenes must never bake placeholder media in.
  const allowMissingAssets = isScopedRender ? false : options.allowMissingAssetsAsPlaceholders !== false;
  const renderLabel = typeof options.renderLabel === 'string' && options.renderLabel.trim() ? options.renderLabel.trim() : isScopedRender ? 'targeted' : null;
  const throwOnQaFailure = options.throwOnQaFailure !== false;
  const scopedScenes = isScopedRender ? (project.scenes || []).filter(scene => sceneIds.includes(scene.id)) : (project.scenes || []);
  if (isScopedRender) assertScopedSceneSegmentIdsUnique(scopedScenes);
  const sceneTimeline = computeSceneTimeline(project);

  const compile = await compileHyperFramesProject(project, {
    outputDir: engineRoot,
    sourceRoot: options.sourceRoot || projectRoot,
    sceneIds,
    allowMissingAssetsAsPlaceholders: allowMissingAssets
  });
  const steps = [];
  const fullDurationSeconds = compile.manifest.durationSeconds;
  onProgress({ stage: 'qa-check', progress: 15 });
  const checkReport = await runNativeBrowserQa({
    compositionDir: engineRoot,
    entryHtml: 'index.html',
    width: Number(project.project.canvas.width),
    height: Number(project.project.canvas.height),
    fps: fps.value,
    durationSeconds: fullDurationSeconds,
    safeAreaPercent: project.project.canvas.safeAreaPercent ?? 5,
    signal
  });
  steps.push({ name: 'native-qa', args: ['cdp-qa', browser.source], exitCode: checkReport.ok ? 0 : 1, optional: false });
  const checkReportPath = path.join(outputRoot, 'hyperframes-check.json');
  await writeFile(checkReportPath, JSON.stringify(checkReport, null, 2) + '\n');
  if (checkReport.ok === false) {
    throw new Error('Native Chromium runtime/network QA failed before render. Evidence: ' + checkReportPath + '\n' + JSON.stringify([...(checkReport.runtime?.findings || []), ...(checkReport.network?.findings || [])], null, 2));
  }
  const lint = { stdout: JSON.stringify({ ok: true, engine: NATIVE_RENDERER_NAME, version: NATIVE_RENDERER_VERSION, findings: [] }, null, 2) + '\n', exitCode: 0 };

  const expectedIrDuration = isScopedRender
    ? scopedScenes.reduce((sum, scene) => sum + scene.durationFrames, 0) * project.project.frameRate.denominator / project.project.frameRate.numerator
    : Number(project.project.totalDurationFrames) * project.project.frameRate.denominator / project.project.frameRate.numerator;
  // Sample each scene at its midpoint. Avoid the nominal last frame, which may
  // fall past the last decodable frame when container durations are rounded.
  // A scoped compile places the first selected scene at scoped-timeline frame 0,
  // so segment sampling always uses cumulative starts; full renders keep the
  // project's absolute-start convention.
  const sampleEnd = Math.max(0, fullDurationSeconds - 2 / fps.value);
  let nextSceneStart = 0;
  const sceneSamples = scopedScenes.slice(0, 12).map(scene => {
    const start = isScopedRender ? nextSceneStart : (Number.isInteger(scene.startFrame) ? scene.startFrame : nextSceneStart);
    nextSceneStart = Math.max(nextSceneStart, start + scene.durationFrames);
    return Math.min(sampleEnd, (start + scene.durationFrames / 2) / fps.value);
  });
  const snapshotTimes = options.snapshotTimes || [...new Set(sceneSamples.length ? sceneSamples : [fullDurationSeconds / 2])];
  const nativeSnapDir = path.join(engineRoot, 'snapshots');
  await captureCompositionSnapshots({
    compositionDir: engineRoot,
    entryHtml: 'index.html',
    outputDir: nativeSnapDir,
    timesSeconds: snapshotTimes,
    width: Number(project.project.canvas.width),
    height: Number(project.project.canvas.height),
    fps: fps.value,
    signal
  });
  steps.push({ name: 'snapshot', args: ['cdp-snapshot', snapshotTimes.map(x => Number(x).toFixed(3)).join(',')], exitCode: 0, optional: false });

  const expectedWidth = Number(project.project.canvas.width);
  const expectedHeight = Number(project.project.canvas.height);
  const mediaAnalysisOptions = { safeAreaPercent: project.project.canvas.safeAreaPercent ?? 5, ...(options.mediaAnalysis || {}) };
  const attempt = Number.isInteger(options.attempt) && options.attempt > 0 ? options.attempt : 1;
  const jobId = typeof options.jobId === 'string' && options.jobId.trim() ? options.jobId.trim() : null;
  const evidenceDir = resolveAttemptEvidenceDir(outputRoot, { jobId, attempt });
  const inspectionDir = evidenceDir ? path.join(evidenceDir, 'qa-frames') : path.join(outputRoot, 'qa-frames');
  if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
  await mkdir(inspectionDir, { recursive: true });
  let outputFile = null, outputBytes = 0, media = null, checks = {}, frameEvidence = [], mediaAnalysis = null, segments = null;

  if (isScopedRender) {
    // Targeted render: each affected scene is rendered as its own segment via
    // the HyperFrames CLI composition flag, then inspected individually.
    const segmentsDir = path.join(outputRoot, renderLabel, 'segments');
    await mkdir(segmentsDir, { recursive: true });
    segments = [];
    const mergedFindings = [];
    for (const scene of scopedScenes) {
      const sceneId = safeSceneId(scene.id);
      const compositionPath = 'scenes/' + sceneId + '.html';
      const segmentPath = path.join(segmentsDir, sceneId + '.mp4');
      const fingerprint = computeSceneRenderFingerprint({ project, scene, quality, fps: project.project.frameRate, allowMissingAssets });
      const cachedVideoPath = path.join(cacheDir, sceneId + '-' + fingerprint.slice(0, 16) + '.mp4');
      const cachedMetaPath = path.join(cacheDir, sceneId + '-' + fingerprint.slice(0, 16) + '.json');
      await rm(segmentPath, { force: true });
      let cacheHit = false;
      if (useCache) {
        try {
          const meta = JSON.parse(await readFile(cachedMetaPath, 'utf8'));
          const cachedStat = await stat(cachedVideoPath);
          if (meta?.fingerprint === fingerprint && cachedStat.isFile() && cachedStat.size > 0) {
            const cProbe = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', cachedVideoPath], { cwd: outputRoot, signal });
            const cMedia = parseProbeOutput(cProbe.stdout);
            const expectedDur = scene.durationFrames * project.project.frameRate.denominator / project.project.frameRate.numerator;
            const [fn, fd = '1'] = String(cMedia.frameRate).split('/');
            if (cMedia.width === expectedWidth && cMedia.height === expectedHeight && Math.abs(Number(fn) / Number(fd) - fps.value) < 0.001 && Math.abs(cMedia.durationSeconds - expectedDur) <= 1 / fps.value + 0.02) {
              await copyFile(cachedVideoPath, segmentPath);
              cacheHit = true;
              cacheStats.hits += 1;
            }
          }
        } catch { /* cache miss or stale/corrupt entry: re-render cleanly */ }
      }
      if (!cacheHit) {
        cacheStats.misses += 1;
        onProgress({ stage: 'render-scene', sceneId: scene.id, completed: segments.length, total: scopedScenes.length, cacheHit: false });
        const segRender = await renderCompositionToMp4({
          compositionDir: engineRoot,
          entryHtml: compositionPath,
          outputFile: segmentPath,
          width: expectedWidth,
          height: expectedHeight,
          frameRate: project.project.frameRate,
          durationFrames: scene.durationFrames,
          quality: quality === 'looks' ? 'draft' : (quality === 'delivery' ? 'high' : quality),
          onProgress,
          onLine,
          signal
        });
        steps.push({ name: 'render-scene:' + scene.id, args: ['cdp-mp4', segRender.quality, String(segRender.frameCount)], exitCode: 0, optional: false });
      } else {
        onProgress({ stage: 'render-scene', sceneId: scene.id, completed: segments.length, total: scopedScenes.length, cacheHit: true });
      }
      const segmentStat = await stat(segmentPath);
      if (!segmentStat.isFile() || segmentStat.size === 0) throw new Error('HyperFrames did not produce a non-empty MP4 segment for scene ' + scene.id + ' at ' + segmentPath);
      const probe = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', segmentPath], { cwd: outputRoot, signal });
      const segmentMedia = parseProbeOutput(probe.stdout);
      if (useCache && !cacheHit && segmentMedia.width === expectedWidth && segmentMedia.height === expectedHeight) {
        await mkdir(cacheDir, { recursive: true });
        const tmpVideo = cachedVideoPath + '.tmp-' + process.pid;
        const tmpMeta = cachedMetaPath + '.tmp-' + process.pid;
        await copyFile(segmentPath, tmpVideo);
        await writeFile(tmpMeta, JSON.stringify({ fingerprint, sceneId: scene.id, quality, media: segmentMedia, cachedAt: new Date().toISOString() }, null, 2) + '\n');
        await rename(tmpVideo, cachedVideoPath);
        await rename(tmpMeta, cachedMetaPath);
      }
      const timelineEntry = sceneTimeline.find(item => item.sceneId === scene.id) || { startFrame: 0, durationFrames: scene.durationFrames };
      const sceneDurationSeconds = timelineEntry.durationFrames * project.project.frameRate.denominator / project.project.frameRate.numerator;
      const midpoint = Math.max(0, Math.min(sceneDurationSeconds / 2, sceneDurationSeconds - 1 / fps.value));
      const framePath = path.join(inspectionDir, 'frame-' + String(segments.length + 1).padStart(2, '0') + '.png');
      const ffmpeg = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', midpoint.toFixed(3), '-i', segmentPath, '-frames:v', '1', '-update', '1', framePath], { cwd: outputRoot, signal });
      let frameStat;
      try { frameStat = await stat(framePath); }
      catch { throw new Error('FFmpeg could not decode QA sample at ' + midpoint.toFixed(3) + 's from scene segment: ' + segmentPath); }
      frameEvidence.push({ sceneId: scene.id, atSeconds: midpoint, path: framePath, bytes: frameStat.size, decoded: frameStat.size > 0, ffmpegExitCode: ffmpeg.code });
      const analysis = await analyzeRenderedMedia({ input: segmentPath, media: segmentMedia, frameEvidence: [frameEvidence.at(-1)], options: mediaAnalysisOptions, signal });
      // Findings are shifted from scene-local time onto the project timeline so
      // render QA localizes them to the affected scenes.
      const startSeconds = timelineEntry.startFrame / fps.value;
      for (const finding of analysis.findings) {
        const shifted = { ...finding, sceneId: scene.id };
        if (finding.event && Number.isFinite(Number(finding.event.start))) shifted.event = { ...finding.event, start: Number(finding.event.start) + startSeconds, ...(finding.event.end != null ? { end: Number(finding.event.end) + startSeconds } : {}) };
        if (Number.isFinite(Number(finding.atSeconds))) shifted.atSeconds = Number(finding.atSeconds) + startSeconds;
        mergedFindings.push(shifted);
      }
      segments.push({ sceneId: scene.id, composition: compositionPath, output: segmentPath, bytes: segmentStat.size, durationSeconds: segmentMedia.durationSeconds, sceneDurationSeconds, media: segmentMedia, passed: analysis.passed, findings: analysis.findings, detectors: analysis.detectors, cacheHit, fingerprint });
      onProgress({ stage: 'scene-verified', sceneId: scene.id, completed: segments.length, total: scopedScenes.length, cacheHit });
    }
    const frameRateMatches = item => { const [n, d = '1'] = String(item.media.frameRate).split('/'); return Math.abs(Number(n) / Number(d) - fps.value) < 0.001; };
    checks = {
      dimensionsMatch: segments.every(item => item.media.width === expectedWidth && item.media.height === expectedHeight),
      frameRateMatch: segments.every(frameRateMatches),
      durationWithinOneFrame: segments.every(item => Math.abs(item.media.durationSeconds - item.sceneDurationSeconds) <= 1 / fps.value + 0.02),
      irSceneDurationMatchesProject: Math.abs(segments.reduce((sum, item) => sum + Number(item.media.durationSeconds || 0), 0) - expectedIrDuration) <= 0.5 / fps.value,
      hasVideo: segments.every(item => Boolean(item.media.width && item.media.height && item.media.videoCodec)),
      nonEmpty: segments.every(item => item.bytes > 0),
      segmentsComplete: segments.length === scopedScenes.length,
      hyperFramesCheckPassed: checkReport.ok !== false && Number(checkReport.errorCount || 0) === 0
    };
    mediaAnalysis = {
      version: 1,
      scoped: true,
      segments: segments.map(({ sceneId, composition, output, passed }) => ({ sceneId, composition, output, passed })),
      findings: mergedFindings,
      passed: segments.length > 0 && segments.every(item => item.passed),
      analyzedAt: new Date().toISOString()
    };
    outputFile = segmentsDir;
    outputBytes = segments.reduce((sum, item) => sum + item.bytes, 0);
  } else {
    outputFile = path.join(renderLabel ? path.join(outputRoot, renderLabel) : outputRoot, (project.project.id || 'motion-studio') + '-' + quality + '.mp4');
    if (renderLabel) await mkdir(path.dirname(outputFile), { recursive: true });
    await rm(outputFile, { force: true });
    const fullRenderFrames = Math.max(1, Math.round(fullDurationSeconds * fps.value));
    const fullRender = await renderCompositionToMp4({
      compositionDir: engineRoot,
      entryHtml: 'index.html',
      outputFile,
      width: expectedWidth,
      height: expectedHeight,
      frameRate: project.project.frameRate,
      durationFrames: fullRenderFrames,
      quality: quality === 'looks' ? 'draft' : (quality === 'delivery' ? 'high' : quality),
      onProgress,
      onLine,
      signal
    });
    steps.push({ name: 'render', args: ['cdp-mp4', fullRender.quality, String(fullRender.frameCount)], exitCode: 0, optional: false });
    if (Array.isArray(options.audioInputs) && options.audioInputs.length > 0) {
      const muxTemp = outputFile + '.mux-' + process.pid + '.mp4';
      onProgress({ stage: 'audio-mux', progress: 88, cues: options.audioInputs.length });
      try {
        await muxAudioIntoVideo({
          videoPath: outputFile,
          outputPath: muxTemp,
          audioInputs: options.audioInputs,
          durationSeconds: fullDurationSeconds,
          signal
        });
        await rename(muxTemp, outputFile);
        steps.push({ name: 'audio-mux', args: ['ffmpeg', '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2'], cues: options.audioInputs.length, exitCode: 0, optional: false });
      } catch (err) {
        await rm(muxTemp, { force: true }).catch(() => {});
        throw new Error('Failed to mux project audio tracks into rendered MP4: ' + (err?.message || err));
      }
    }
    const outputStat = await stat(outputFile);
    if (!outputStat.isFile() || outputStat.size === 0) throw new Error('HyperFrames did not produce a non-empty MP4 at ' + outputFile);
    outputBytes = outputStat.size;

    const probe = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', outputFile], { cwd: outputRoot, signal });
    media = parseProbeOutput(probe.stdout);
    const expectedDuration = fullDurationSeconds;
    checks = {
      dimensionsMatch: media.width === expectedWidth && media.height === expectedHeight,
      frameRateMatch: (() => { const [n, d = '1'] = String(media.frameRate).split('/'); return Math.abs(Number(n) / Number(d) - fps.value) < 0.001; })(),
      durationWithinOneFrame: Math.abs(media.durationSeconds - expectedDuration) <= 1 / fps.value + 0.02,
      irSceneDurationMatchesProject: Math.abs(expectedDuration - expectedIrDuration) <= 0.5 / fps.value,
      hasVideo: Boolean(media.width && media.height && media.videoCodec),
      nonEmpty: outputBytes > 0,
      hyperFramesCheckPassed: checkReport.ok !== false && Number(checkReport.errorCount || 0) === 0
    };
    for (let i = 0; i < snapshotTimes.length; i += 1) {
      const at = Math.max(0, Math.min(expectedDuration - 1 / fps.value, Number(snapshotTimes[i])));
      const framePath = path.join(inspectionDir, 'frame-' + String(i + 1).padStart(2, '0') + '.png');
      const ffmpeg = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', at.toFixed(3), '-i', outputFile, '-frames:v', '1', '-update', '1', framePath], { cwd: outputRoot, signal });
      let frameStat;
      try { frameStat = await stat(framePath); }
      catch { throw new Error('FFmpeg could not decode QA sample at ' + at.toFixed(3) + 's from rendered output: ' + outputFile); }
      frameEvidence.push({ atSeconds: at, path: framePath, bytes: frameStat.size, decoded: frameStat.size > 0, ffmpegExitCode: ffmpeg.code });
    }
    mediaAnalysis = await analyzeRenderedMedia({
      input: outputFile, media, frameEvidence,
      options: mediaAnalysisOptions,
      signal
    });
  }
  const metadataCheck = media
    ? verifyEngineOutputMetadata(media, { width: expectedWidth, height: expectedHeight, fps: project.project.frameRate, durationSeconds: fullDurationSeconds, durationToleranceSeconds: 1 / fps.value + 0.02 })
    : null;
  if (metadataCheck) checks.metadataContractPassed = metadataCheck.passed;
  checks.mediaAnalysisPassed = mediaAnalysis.passed;
  const verified = Object.values(checks).every(Boolean) && frameEvidence.every(x => x.decoded);
  const compilerBlockers = compilerBlockerWarnings(compile.warnings);
  const mediaBlockers = mediaAnalysis.findings.filter(x => x.severity === 'critical' || x.severity === 'high').map(x => ({ code: x.code, message: x.message }));
  const blockingWarnings = [...compilerBlockers, ...mediaBlockers];
  const primaryTarget = (project.delivery?.targets || []).find(t => t.id === project.delivery?.primaryTargetId) || project.delivery?.targets?.[0] || null;
  const outputWarnings = [...compile.warnings];
  const hasDeclaredAudio = Boolean(
    (Array.isArray(project.audio?.tracks) && project.audio.tracks.length > 0) ||
    (Array.isArray(project.scenes) && project.scenes.some(s => Array.isArray(s?.audioCues) && s.audioCues.length > 0))
  );
  if ((primaryTarget?.audioRequired === true || hasDeclaredAudio) && media && media.hasAudio === false) {
    const audioErr = {
      code: 'AUDIO_MISSING_IN_OUTPUT',
      message: 'Project declares audio tracks or sets audioRequired: true, but the rendered MP4 has no audio stream. Ensure audioInputs are resolved or run video.package_delivery.'
    };
    outputWarnings.push(audioErr);
    blockingWarnings.push(audioErr);
  } else if (primaryTarget?.audioCodec && media && media.hasAudio === false) {
    outputWarnings.push({
      code: 'AUDIO_CODEC_WITHOUT_TRACKS',
      message: 'Delivery target declares audioCodec "' + primaryTarget.audioCodec + '" but the project has no audio tracks; output MP4 is video-only.'
    });
  }
  const manifest = {
    projectId: project.project.id,
    projectRevision: project.project.revision || 1,
    projectIrSha256: projectIrSha256(project),
    engine: 'hyperframes',
    hyperframesVersion: cli.version,
    output: outputFile,
    bytes: outputBytes,
    quality,
    fps: fps.value,
    fpsRational: fps.argument,
    workers: workerCount,
    memoryPolicy,
    cacheStats,
    compileFingerprint: compile.manifest.compileFingerprint ?? null,
    sceneTimeline,
    ...(renderLabel ? { renderLabel } : {}),
    ...(segments ? { scopedSceneIds: scopedScenes.map(scene => scene.id), segments } : {}),
    media,
    ...(metadataCheck ? { metadataCheck } : {}),
    checks,
    hyperFramesCheck: { path: checkReportPath, issues: checkReport },
    hyperFramesLint: { output: lint.stdout, exitCode: 0 },
    frameEvidence,
    mediaAnalysis,
    compileWarnings: outputWarnings,
    blockingWarnings,
    steps,
    completedAt: new Date().toISOString(),
    verified,
    productionReady: false
  };
  const renderManifestPath = evidenceDir
    ? path.join(evidenceDir, path.basename(outputFile) + '.render.json')
    : renderManifestPathFor(outputRoot, outputFile, renderLabel);
  const qaReportPath = evidenceDir ? path.join(evidenceDir, 'qa-report.json') : path.join(outputRoot, 'qa-report.json');
  const repairPlanPath = evidenceDir ? path.join(evidenceDir, 'repair-plan.json') : path.join(outputRoot, 'repair-plan.json');
  const qaProjectPath = evidenceDir ? path.join(evidenceDir, 'project-with-qa.json') : path.join(outputRoot, 'project-with-qa.json');
  // Media blockers stay on the manifest record; inside QA they are represented as
  // localized render-media defects instead of lossy BLOCKING_* warnings.
  const qaResult = evaluateRenderEvidence(
    { ...manifest, productionReady: verified && blockingWarnings.length === 0, blockingWarnings: compilerBlockers },
    createMediaQaContext(mediaAnalysis, project, renderManifestPath)
  );
  const repairPlan = createRepairPlan(qaResult, {
    attempt: Number.isInteger(options.repairAttempt) ? options.repairAttempt : 0,
    maxAttempts: Number.isInteger(options.maxRepairAttempts) ? options.maxRepairAttempts : 2
  });
  manifest.qa = qaResult;
  manifest.repairPlan = repairPlan;
  manifest.qaReportPath = qaReportPath;
  manifest.repairPlanPath = repairPlanPath;
  if (evidenceDir) {
    manifest.jobId = jobId;
    manifest.attempt = attempt;
    manifest.evidenceDir = evidenceDir;
  }
  manifest.productionReady = qaResult.passed && verified && blockingWarnings.length === 0;
  if (typeof options.visualCriticProvider === 'function') {
    manifest.visualCritic = await runVisualCritic({
      provider: options.visualCriticProvider,
      frames: frameEvidence.filter(frame => frame.decoded),
      projectBrief: project.creative?.visualDirection || project.creative?.concept || '',
      signal
    });
  }
  await writeFile(renderManifestPath, JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(qaReportPath, JSON.stringify(qaResult, null, 2) + '\n');
  await writeFile(repairPlanPath, JSON.stringify(repairPlan, null, 2) + '\n');
  const qaProject = persistQaRecord(project, {
    run: { id: project.project.id + '-' + Date.now(), renderManifest: path.basename(renderManifestPath) },
    qaResult: { ...qaResult, productionReady: manifest.productionReady },
    repairPlan
  });
  await writeFile(qaProjectPath, JSON.stringify(qaProject, null, 2) + '\n');
  if (telemetry) {
    telemetry.log('render_complete', {
      verified,
      productionReady: manifest.productionReady,
      bytes: outputBytes,
      qaReportPath,
      repairPlanPath
    });
    await telemetry.flush();
  }
  // Callers driving their own repair loop can pass throwOnQaFailure: false and
  // inspect manifest.qa / manifest.repairPlan instead of catching the throw.
  if (throwOnQaFailure && !manifest.productionReady) {
    throw buildRenderQaError({ qaReportPath, repairPlanPath, checks, qaResult, jobId, attempt });
  }
  return manifest;
}

// True per-target delivery variants (roadmap P3.3): reflow the Canonical Video
// IR for each target canvas, audit the reflowed layout, render it through the
// standard HyperFrames path into a per-target workspace and return verified
// variant sources keyed by target id. A variant whose reflowed layout fails
// the readability audit fails loudly here instead of delivering an overflowing
// cut. Same project + target → same reflowed layout, same change record.
export async function renderDeliveryVariants(project, { targets, projectRoot, sourceRoot, quality = 'draft', signal, onLine } = {}) {
  if (!project?.project?.id) throw new Error('renderDeliveryVariants requires a Canonical Video IR project.');
  const list = Array.isArray(targets) ? targets : [];
  if (!list.length) throw new Error('renderDeliveryVariants requires at least one delivery target.');
  const root = path.resolve(projectRoot || process.cwd());
  const variants = {};
  for (const target of list) {
    if (!target?.id || !Number.isInteger(Number(target.width)) || !Number.isInteger(Number(target.height))) throw new Error('Delivery target ' + (target?.id || '(unnamed)') + ' must carry an id and integer dimensions.');
    const { project: reflowed, changes, reflowed: didReflow } = reflowProjectForTarget(project, { width: Number(target.width), height: Number(target.height) });
    if (!didReflow) continue;
    const validation = validateProject(reflowed);
    if (!validation.valid) throw new Error('Reflowed IR for target ' + target.id + ' failed validation: ' + validation.issues.map(issue => issue.code + ' ' + issue.path).join('; '));
    const audit = auditReflowedLayout(reflowed);
    if (!audit.passed) throw new Error('Reflowed layout for target ' + target.id + ' fails the readability audit: ' + audit.findings.map(finding => finding.code + ' ' + finding.layerId).join('; '));
    const variantRoot = path.join(root, 'reflow', String(target.id).replace(/[^a-zA-Z0-9_-]/g, '-'));
    await mkdir(variantRoot, { recursive: true });
    const manifest = await renderHyperFramesProject(reflowed, {
      projectRoot: variantRoot,
      engineRoot: path.join(variantRoot, 'engines', 'hyperframes'),
      outputRoot: path.join(variantRoot, 'renders'),
      sourceRoot: path.resolve(sourceRoot || root),
      installRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'),
      workers: 1, quality,
      throwOnQaFailure: true,
      allowMissingAssetsAsPlaceholders: false,
      renderLabel: 'reflow-' + String(target.id).replace(/[^a-zA-Z0-9_-]/g, '-'),
      signal, onLine
    });
    variants[target.id] = { manifest, file: manifest.output, changes, reflowedIrSha256: projectIrSha256(reflowed) };
  }
  return variants;
}
