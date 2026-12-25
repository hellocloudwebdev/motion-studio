import { access, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renderHyperFramesProject, rationalFps, safeSceneId, compilerBlockerWarnings, createMediaQaContext } from './index.mjs';
import { analyzeRenderedMedia } from './media-analysis.mjs';
import { renderBlenderScene } from '../../blender-adapter/src/index.mjs';
import { renderThreeJsScene } from '../../threejs-adapter/src/index.mjs';
import { renderEffectCraftScene } from '../../effectcraft-adapter/src/index.mjs';
import { routeScenes, projectIrSha256, evaluateRenderEvidence, createRepairPlan, persistQaRecord } from '../../core/src/index.mjs';
import { assembleScenes, compositeEngineLayers, countVideoFrames, normalizeAssemblyAudioInputs, probeMedia, renderSolidBase, runMediaCommand } from '../../ffmpeg/src/index.mjs';

// Mixed-path capability boundary (mirrors the receipt `limitations` entries):
// single-engine scenes render directly; multi-engine scenes composite alpha-
// capable foreground layers (Blender/Three.js RGBA PNG sequences) onto the
// base engine segment via FFmpeg `overlay`. Scenes may declare an explicit
// editorial origin (gap-free by default; explicit gaps fill with solid slates
// when `allowGaps: true`). Overlaps always fail closed.
const MIXED_SUPPORTED_ENGINES = new Set(['hyperframes', 'blender', 'threejs', 'effectcraft']);
const ALPHA_OVERLAY_ENGINES = new Set(['blender', 'threejs']);
const MIXED_LIMITATIONS = [
  { code: 'SINGLE_SCENE_MULTI_ENGINE_UNSUPPORTED', reason: 'v1 renders every scene on exactly one engine; scenes mixing HyperFrames and Blender layers are rejected before rendering instead of being silently split.' },
  { code: 'ASSEMBLY_IS_VIDEO_ONLY', reason: 'Scene assembly concatenates video segments without audio; audio mixing happens at delivery through finalizeMedia.' }
];

// P3.3 / Phase 2: limitations reflect what this run actually exercised.
export function mixedRenderLimitations(audioEnabled, { compositeEnabled = false, gapsFilled = false } = {}) {
  const result = MIXED_LIMITATIONS.filter(item => {
    if (audioEnabled && item.code === 'ASSEMBLY_IS_VIDEO_ONLY') return false;
    if (compositeEnabled && item.code === 'SINGLE_SCENE_MULTI_ENGINE_UNSUPPORTED') return false;
    return true;
  });
  if (audioEnabled) {
    result.push({ code: 'AUDIO_MIXED_AT_ASSEMBLY', reason: 'Caller-supplied audioInputs were mixed into the assembled master at assembly time (aac); assembly without audioInputs remains video-only and delivery-time finalizeMedia mixing is unchanged.' });
  }
  if (compositeEnabled) {
    result.push({ code: 'MULTI_ENGINE_COMPOSITING_ACTIVE', reason: 'Multi-engine scene(s) composited alpha-capable foreground engine PNG sequences (Blender/Three.js) over their base engine segment via FFmpeg overlay.' });
  }
  if (gapsFilled) {
    result.push({ code: 'GAP_SLATES_INSERTED', reason: 'Explicit startFrame gap(s) between scenes were filled with deterministic solid-background slate segments matching the project canvas and fps.' });
  }
  return result;
}

// Classify routeScenes plans into whole-scene engine buckets (or multi-engine
// composite plans when allowMultiEngine is enabled and every overlay engine
// supports RGBA PNG sequence output).
export function classifyMixedScenes(plans, { allowMultiEngine = false } = {}) {
  const classification = { hyperframes: [], blender: [], threejs: [], effectcraft: [], composite: [], unsupported: [] };
  for (const plan of Array.isArray(plans) ? plans : []) {
    const engines = [...new Set((plan.tasks || []).map(task => task.engine))];
    if (!engines.length) classification.unsupported.push({ sceneId: plan.sceneId, reason: 'no-engine-tasks', engines });
    else if (engines.some(engine => !MIXED_SUPPORTED_ENGINES.has(engine))) classification.unsupported.push({ sceneId: plan.sceneId, reason: 'engine-unsupported-in-v1', engines });
    else if (engines.length > 1) {
      if (!allowMultiEngine) {
        classification.unsupported.push({ sceneId: plan.sceneId, reason: 'multi-engine-scene', engines });
      } else {
        const baseEngine = engines.includes('hyperframes') ? 'hyperframes' : engines[0];
        const overlayEngines = engines.filter(engine => engine !== baseEngine);
        if (overlayEngines.some(engine => !ALPHA_OVERLAY_ENGINES.has(engine))) {
          classification.unsupported.push({ sceneId: plan.sceneId, reason: 'overlay-engine-lacks-alpha', engines });
        } else {
          classification.composite.push({ sceneId: plan.sceneId, baseEngine, overlayEngines, engines, tasks: plan.tasks || [] });
        }
      }
    } else classification[engines[0]].push(plan.sceneId);
  }
  return classification;
}

// Mixed assembly tiles scenes overlap-free. Scenes may declare an explicit
// editorial origin (O >= 0). By default gaps fail closed; when allowGaps is
// true, explicit gaps become deterministic solid-background slate entries.
export function validateContiguousSceneTimeline(scenes, { allowGaps = false } = {}) {
  const timeline = [];
  let expectedStart = null;
  for (const scene of Array.isArray(scenes) ? scenes : []) {
    if (!scene || typeof scene.id !== 'string' || !scene.id) throw new Error('Mixed assembly requires every scene to have a non-empty id.');
    if (!Number.isInteger(scene.durationFrames) || scene.durationFrames <= 0) throw new Error('Scene ' + scene.id + ' must declare a positive integer durationFrames for assembly.');
    if (expectedStart === null) {
      expectedStart = scene.startFrame === undefined || scene.startFrame === null ? 0 : scene.startFrame;
      if (!Number.isInteger(expectedStart) || expectedStart < 0) throw new Error('Scene ' + scene.id + ' declares startFrame ' + scene.startFrame + '; the editorial origin must be a non-negative integer.');
    } else if (scene.startFrame !== undefined && scene.startFrame !== expectedStart) {
      if (scene.startFrame > expectedStart && allowGaps) {
        timeline.push({ kind: 'gap', sceneId: '__gap-' + expectedStart + '-' + scene.startFrame, startFrame: expectedStart, durationFrames: scene.startFrame - expectedStart });
        expectedStart = scene.startFrame;
      } else {
        const kind = scene.startFrame > expectedStart ? 'gap' : 'overlap';
        throw new Error('Scene ' + scene.id + ' declares startFrame ' + scene.startFrame + ' but mixed assembly requires gap-free tiling from editorial origin ' + timeline[0].startFrame + ': expected ' + expectedStart + '. ' + kind.charAt(0).toUpperCase() + kind.slice(1) + 's are rejected; fix durationFrames or startFrame in the Canonical Video IR.');
      }
    }
    timeline.push({ sceneId: scene.id, startFrame: expectedStart, durationFrames: scene.durationFrames });
    expectedStart += scene.durationFrames;
  }
  if (!timeline.length) throw new Error('Mixed assembly requires at least one renderable scene.');
  return timeline;
}

// Blender returns a verified PNG frame sequence; this deterministic encode
// turns one scene's sequence into an MP4 segment matching the HyperFrames
// segment contract (exact rational fps, IR frame count, yuv420p, faststart).
export function buildBlenderSegmentPlan({ framesDirectory, frameCount, output, fps } = {}) {
  if (typeof framesDirectory !== 'string' || !framesDirectory.trim() || framesDirectory.includes('\0')) throw new Error('framesDirectory must be a non-empty path.');
  if (!Number.isInteger(frameCount) || frameCount <= 0) throw new Error('frameCount must be a positive integer.');
  if (typeof output !== 'string' || !output.trim() || output.includes('\0')) throw new Error('output must be a non-empty path.');
  const rate = rationalFps(fps);
  const pattern = path.join(path.resolve(framesDirectory), 'frame_%04d.png');
  const args = ['-hide_banner', '-y', '-framerate', rate.argument, '-i', pattern, '-frames:v', String(frameCount), '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', rate.argument, '-movflags', '+faststart', path.resolve(output)];
  return { executable: 'ffmpeg', args, output: path.resolve(output), frameCount, fps: rate };
}

function frameRateMatches(media, fpsValue) {
  const [n, d = '1'] = String(media.frameRate).split('/');
  return Number.isFinite(Number(n) / Number(d)) && Math.abs(Number(n) / Number(d) - fpsValue) < 0.001;
}

function shiftFindingToTimeline(finding, startFrame, fpsValue) {
  const shifted = { ...finding };
  if (finding.event && Number.isFinite(Number(finding.event.start))) shifted.event = { ...finding.event, start: Number(finding.event.start) + startFrame / fpsValue, ...(finding.event.end != null ? { end: Number(finding.event.end) + startFrame / fpsValue } : {}) };
  if (Number.isFinite(Number(finding.atSeconds))) shifted.atSeconds = Number(finding.atSeconds) + startFrame / fpsValue;
  return shifted;
}

async function extractQaFrame(segmentPath, atSeconds, framePath, signal) {
  await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', atSeconds.toFixed(3), '-i', segmentPath, '-frames:v', '1', '-update', '1', framePath], { signal });
  const info = await stat(framePath);
  if (!info.isFile() || info.size === 0) throw new Error('FFmpeg could not decode a QA sample at ' + atSeconds.toFixed(3) + 's from scene segment: ' + segmentPath);
  return info;
}

export async function renderMixedProject(project, options = {}) {
  if (!project?.project || typeof project.project.id !== 'string' || !project.project.id) throw new Error('A Canonical Video IR project with project.id is required.');
  const projectRoot = path.resolve(options.projectRoot || process.cwd());
  const outputRoot = path.resolve(options.outputRoot || path.join(projectRoot, 'renders'));
  const quality = options.quality || 'draft';
  if (!['draft', 'looks', 'standard', 'high', 'delivery'].includes(quality)) throw new Error('Unsupported mixed render quality: ' + quality);
  const threads = options.threads === undefined ? 2 : Number(options.threads);
  if (!Number.isInteger(threads) || threads < 1 || threads > 64) throw new Error('threads must be a positive integer between 1 and 64.');
  const fps = rationalFps(project.project.frameRate);
  const canvas = project.project.canvas;
  if (!Number.isInteger(canvas?.width) || canvas.width <= 0 || !Number.isInteger(canvas?.height) || canvas.height <= 0) throw new Error('Project canvas needs positive integer dimensions.');
  const onLine = options.onLine || (() => {});
  const signal = options.signal;
  // AGENTS.md: render concurrency stays at one; scene renders are sequential.
  const workers = 1;
  const renderLabel = typeof options.renderLabel === 'string' && options.renderLabel.trim() ? options.renderLabel.trim() : 'mixed';
  const throwOnQaFailure = options.throwOnQaFailure !== false;

  // P3.3 optional assembly-time audio: cues are mixed into the assembled
  // master at assembly time. Relative cue paths resolve against the project
  // root; shape validation and existence checks fail closed here — before any
  // scene renders — so a bad cue can never waste a full render pass.
  const providedAudioInputs = options.audioInputs ?? [];
  if (!Array.isArray(providedAudioInputs)) throw new Error('audioInputs must be an array of { path, offsetSeconds, durationSeconds, volume, fadeInSeconds, fadeOutSeconds, duckAgainst } audio cues.');
  for (const [index, input] of providedAudioInputs.entries()) {
    if (!input || typeof input !== 'object' || typeof input.path !== 'string' || !input.path.trim()) throw new Error('audioInputs[' + index + '] must be an object with a non-empty path.');
  }
  const audioInputs = normalizeAssemblyAudioInputs(providedAudioInputs.map(input => ({
    ...input,
    path: path.resolve(projectRoot, input.path),
    ...(input.duckAgainst === undefined ? {} : { duckAgainst: path.resolve(projectRoot, input.duckAgainst) })
  })));
  for (const cue of audioInputs) {
    try { await access(cue.path); }
    catch { throw new Error('Audio input file is missing: ' + cue.path); }
  }
  const audioEnabled = audioInputs.length > 0;

  // IR is the only source of truth: route scenes, then fail closed on anything
  // outside the supported single-engine or alpha-overlay composite paths.
  const allowMultiEngine = options.allowMultiEngine !== false;
  const allowGaps = options.allowGaps === true;
  const resumeBlender = options.resume === true;
  const backgroundColor = project.brand?.colors?.background || '#101010';
  const routing = routeScenes(project, { availableEngines: [...MIXED_SUPPORTED_ENGINES] });
  const classification = classifyMixedScenes(routing.plans, { allowMultiEngine });
  if (classification.unsupported.length) {
    throw new Error('Mixed render supports whole-scene HyperFrames/Blender/Three.js/EffectCraft renders and multi-engine scenes with alpha-capable overlays (Blender/Three.js). Unsupported scenes: '
      + classification.unsupported.map(item => item.sceneId + ' [' + item.reason + ': ' + item.engines.join(', ') + ']').join('; ') + '.');
  }
  const timeline = validateContiguousSceneTimeline(project.scenes, { allowGaps });
  const timelineById = new Map(timeline.filter(entry => entry.kind !== 'gap').map(entry => [entry.sceneId, entry]));
  const gapEntries = timeline.filter(entry => entry.kind === 'gap');
  const sceneCount = (project.scenes || []).length;
  if (timelineById.size !== sceneCount) throw new Error('Mixed assembly requires every project scene to be renderable; ' + (sceneCount - timelineById.size) + ' scene(s) lack a valid id or durationFrames.');

  await mkdir(outputRoot, { recursive: true });
  const segmentsDir = path.join(outputRoot, renderLabel, 'segments');
  await mkdir(segmentsDir, { recursive: true });
  const segmentByScene = new Map();
  const sceneReceipts = [];
  const findings = [];
  const compileWarnings = [];
  const startedAt = new Date().toISOString();

  // 1. HyperFrames-only scenes: one scoped composition render each, reusing the
  //    proven `render --composition scenes/<id>.html` path with the mixed label.
  for (const sceneId of classification.hyperframes) {
    const manifest = await renderHyperFramesProject(project, {
      projectRoot, outputRoot, quality, workers, sceneIds: [sceneId], renderLabel,
      throwOnQaFailure: false, signal, onLine,
      ...(options.sourceRoot !== undefined ? { sourceRoot: options.sourceRoot } : {}),
      ...(options.installRoot !== undefined ? { installRoot: options.installRoot } : {}),
      ...(options.mediaAnalysis !== undefined ? { mediaAnalysis: options.mediaAnalysis } : {}),
      ...(options.visualCriticProvider ? { visualCriticProvider: options.visualCriticProvider } : {}),
      repairAttempt: options.repairAttempt,
      maxRepairAttempts: options.maxRepairAttempts
    });
    const segment = (manifest.segments || [])[0];
    if (!segment) throw new Error('Scoped HyperFrames render did not return a segment for scene ' + sceneId + '.');
    const timelineEntry = timelineById.get(sceneId);
    segmentByScene.set(sceneId, segment.output);
    sceneReceipts.push({
      sceneId, engine: 'hyperframes', output: segment.output, bytes: segment.bytes,
      durationFrames: timelineEntry.durationFrames, media: segment.media,
      verified: manifest.verified === true, passed: segment.passed === true,
      findings: segment.findings || [], qa: manifest.qa || null, hyperframesVersion: manifest.hyperframesVersion || null
    });
    findings.push(...(manifest.mediaAnalysis?.findings || []));
    compileWarnings.push(...(manifest.compileWarnings || []));
  }

  // 2. Blender scenes: verified PNG frame sequence, then a deterministic MP4
  //    segment encode verified against the IR scene duration.
  const mediaAnalysisOptions = { safeAreaPercent: canvas.safeAreaPercent ?? 5, ...(options.mediaAnalysis || {}) };
  for (const sceneId of classification.blender) {
    const scene = (project.scenes || []).find(item => item.id === sceneId);
    if (!scene) throw new Error('Blender scene ' + sceneId + ' is missing from the Canonical Video IR.');
    const timelineEntry = timelineById.get(sceneId);
    const blenderReceipt = await renderBlenderScene(project, scene, { projectRoot, threads, signal, onLine, resume: resumeBlender });
    const segmentPath = path.join(segmentsDir, safeSceneId(sceneId) + '.mp4');
    await rm(segmentPath, { force: true });
    const encodePlan = buildBlenderSegmentPlan({ framesDirectory: blenderReceipt.framesDirectory, frameCount: blenderReceipt.frameCount, output: segmentPath, fps: project.project.frameRate });
    await runMediaCommand(encodePlan.executable, encodePlan.args, { signal });
    const segmentStat = await stat(segmentPath);
    if (!segmentStat.isFile() || segmentStat.size === 0) throw new Error('FFmpeg did not produce a non-empty MP4 segment for Blender scene ' + sceneId + ' at ' + segmentPath);
    const media = await probeMedia(segmentPath, { signal });
    const frameCount = await countVideoFrames(segmentPath, { signal });
    const expectedSeconds = timelineEntry.durationFrames / fps.value;
    const checks = {
      dimensionsMatch: media.width === canvas.width && media.height === canvas.height,
      frameRateMatch: frameRateMatches(media, fps.value),
      frameCountMatchesIr: frameCount === timelineEntry.durationFrames,
      durationWithinOneFrame: Math.abs(media.durationSeconds - expectedSeconds) <= 1 / fps.value + 0.02,
      nonEmpty: segmentStat.size > 0
    };
    if (!Object.values(checks).every(Boolean)) throw new Error('Blender scene segment failed verification for scene ' + sceneId + ': ' + JSON.stringify({ checks, media }));
    const midpoint = Math.max(0, expectedSeconds / 2 - 1 / fps.value);
    const framePath = path.join(outputRoot, 'qa-frames', 'mixed-' + safeSceneId(sceneId) + '.png');
    const frameInfo = await extractQaFrame(segmentPath, midpoint, framePath, signal);
    const frameEvidence = [{ sceneId, atSeconds: midpoint, path: framePath, bytes: frameInfo.size, decoded: frameInfo.size > 0 }];
    const analysis = await analyzeRenderedMedia({ input: segmentPath, media, frameEvidence, options: mediaAnalysisOptions, signal });
    const startSeconds = timelineEntry.startFrame / fps.value;
    const shiftedFindings = analysis.findings.map(finding => ({ ...shiftFindingToTimeline(finding, timelineEntry.startFrame, fps.value), sceneId }));
    segmentByScene.set(sceneId, segmentPath);
    sceneReceipts.push({
      sceneId, engine: 'blender', output: segmentPath, bytes: segmentStat.size,
      durationFrames: timelineEntry.durationFrames, media, frameCount,
      verified: true, passed: analysis.passed === true, findings: shiftedFindings,
      qa: null, blender: { renderer: blenderReceipt.renderer, blenderVersion: blenderReceipt.blenderVersion, threads: blenderReceipt.threads, framesDirectory: blenderReceipt.framesDirectory, frameCount: blenderReceipt.frameCount, retriedFrames: blenderReceipt.retriedFrames, frameEvidenceDigest: blenderReceipt.frameEvidenceDigest }
    });
    findings.push(...shiftedFindings);
  }

  // 2c. Three.js scenes: WebGL scenes render through the threejs adapter and
  //     enter assembly as independently verified MP4 segments. Alpha
  //     (PNG-sequence) scenes composite deterministically over the project
  //     background color so they enter assembly with exact dimensions/fps.
  for (const sceneId of classification.threejs) {
    const scene = (project.scenes || []).find(item => item.id === sceneId);
    if (!scene) throw new Error('Three.js scene ' + sceneId + ' is missing from the Canonical Video IR.');
    const timelineEntry = timelineById.get(sceneId);
    const adapterQuality = quality === 'delivery' || quality === 'looks' ? 'high' : quality;
    const receipt = await renderThreeJsScene(project, sceneId, {
      projectRoot,
      outputRoot: path.join(outputRoot, renderLabel, 'threejs', safeSceneId(sceneId)),
      quality: adapterQuality,
      sourceRoot: options.sourceRoot ?? projectRoot,
      ...(options.installRoot !== undefined ? { installRoot: options.installRoot } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      signal, ...(options.onLine ? { onLine } : {})
    });
    let segmentPath = receipt.artifact.path;
    let segmentBytes = receipt.artifact.byteSize;
    let compositedAlpha = false;
    if (scene?.production?.alpha === true) {
      const solidPath = path.join(segmentsDir, safeSceneId(sceneId) + '-base.mp4');
      await renderSolidBase({
        output: solidPath, width: canvas.width, height: canvas.height,
        fps: project.project.frameRate, durationFrames: timelineEntry.durationFrames,
        color: backgroundColor, signal, onLine
      });
      segmentPath = path.join(segmentsDir, safeSceneId(sceneId) + '.mp4');
      const compositeReceipt = await compositeEngineLayers({
        baseVideo: solidPath,
        overlays: [{ framesDirectory: receipt.artifact.framesDirectory, framePattern: 'frame-%04d.png', startNumber: 0 }],
        output: segmentPath, width: canvas.width, height: canvas.height,
        fps: project.project.frameRate, durationFrames: timelineEntry.durationFrames,
        signal, onLine
      });
      segmentBytes = compositeReceipt.bytes;
      compositedAlpha = true;
    }
    const media = await probeMedia(segmentPath, { signal });
    const frameCount = await countVideoFrames(segmentPath, { signal });
    const expectedSeconds = timelineEntry.durationFrames / fps.value;
    const checks = {
      dimensionsMatch: media.width === canvas.width && media.height === canvas.height,
      frameRateMatch: frameRateMatches(media, fps.value),
      frameCountMatchesIr: frameCount === timelineEntry.durationFrames,
      durationWithinOneFrame: Math.abs(media.durationSeconds - expectedSeconds) <= 1 / fps.value + 0.02,
      nonEmpty: segmentBytes > 0
    };
    if (!Object.values(checks).every(Boolean)) throw new Error('Three.js scene segment failed verification for scene ' + sceneId + ': ' + JSON.stringify({ checks, media }));
    const midpoint = Math.max(0, expectedSeconds / 2 - 1 / fps.value);
    const framePath = path.join(outputRoot, 'qa-frames', 'mixed-' + safeSceneId(sceneId) + '.png');
    const frameInfo = await extractQaFrame(segmentPath, midpoint, framePath, signal);
    const analysis = await analyzeRenderedMedia({ input: segmentPath, media, frameEvidence: [{ sceneId, atSeconds: midpoint, path: framePath, bytes: frameInfo.size, decoded: frameInfo.size > 0 }], options: mediaAnalysisOptions, signal });
    const shiftedFindings = analysis.findings.map(finding => ({ ...shiftFindingToTimeline(finding, timelineEntry.startFrame, fps.value), sceneId }));
    segmentByScene.set(sceneId, segmentPath);
    sceneReceipts.push({
      sceneId, engine: 'threejs', output: segmentPath, bytes: segmentBytes,
      durationFrames: timelineEntry.durationFrames, media, frameCount,
      verified: receipt.verified === true, passed: analysis.passed === true, findings: shiftedFindings,
      qa: null, threejs: { artifact: receipt.artifact, compositedAlpha, hyperframesVersion: receipt.hyperframesVersion || null }
    });
    findings.push(...shiftedFindings);
  }

  // 2d. EffectCraft scenes: the free specialist engine renders IR shape/text
  //     comps through its engine commands and enters assembly as an
  //     independently verified MP4 segment.
  for (const sceneId of classification.effectcraft) {
    const timelineEntry = timelineById.get(sceneId);
    if (!timelineEntry) throw new Error('EffectCraft scene ' + sceneId + ' has no assembly timeline entry.');
    const receipt = await renderEffectCraftScene(project, sceneId, {
      projectRoot,
      outputRoot: path.join(outputRoot, renderLabel, 'effectcraft', safeSceneId(sceneId)),
      engineRoot: path.join(projectRoot, 'engines', 'effectcraft', safeSceneId(sceneId)),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      signal, ...(options.onLine ? { onLine } : {})
    });
    const segmentPath = receipt.artifact.path;
    const media = await probeMedia(segmentPath, { signal });
    const frameCount = await countVideoFrames(segmentPath, { signal });
    const expectedSeconds = timelineEntry.durationFrames / fps.value;
    const checks = {
      dimensionsMatch: media.width === canvas.width && media.height === canvas.height,
      frameRateMatch: frameRateMatches(media, fps.value),
      frameCountMatchesIr: frameCount === timelineEntry.durationFrames,
      durationWithinOneFrame: Math.abs(media.durationSeconds - expectedSeconds) <= 1 / fps.value + 0.02,
      nonEmpty: receipt.artifact.byteSize > 0
    };
    if (!Object.values(checks).every(Boolean)) throw new Error('EffectCraft scene segment failed verification for scene ' + sceneId + ': ' + JSON.stringify({ checks, media }));
    const midpoint = Math.max(0, expectedSeconds / 2 - 1 / fps.value);
    const framePath = path.join(outputRoot, 'qa-frames', 'mixed-' + safeSceneId(sceneId) + '.png');
    const frameInfo = await extractQaFrame(segmentPath, midpoint, framePath, signal);
    const analysis = await analyzeRenderedMedia({ input: segmentPath, media, frameEvidence: [{ sceneId, atSeconds: midpoint, path: framePath, bytes: frameInfo.size, decoded: frameInfo.size > 0 }], options: mediaAnalysisOptions, signal });
    const shiftedFindings = analysis.findings.map(finding => ({ ...shiftFindingToTimeline(finding, timelineEntry.startFrame, fps.value), sceneId }));
    segmentByScene.set(sceneId, segmentPath);
    sceneReceipts.push({
      sceneId, engine: 'effectcraft', output: segmentPath, bytes: receipt.artifact.byteSize,
      durationFrames: timelineEntry.durationFrames, media, frameCount,
      verified: receipt.verified === true, passed: analysis.passed === true, findings: shiftedFindings,
      qa: null, effectcraft: { artifact: receipt.artifact, skippedLayers: receipt.skippedLayers }
    });
    findings.push(...shiftedFindings);
  }

  // 2e. Composite (single-scene multi-engine) scenes: render the base engine
  //     segment opaque, render each foreground engine (Blender/Three.js) as an
  //     RGBA PNG sequence, then composite in layer order via FFmpeg overlay.
  for (const compositePlan of classification.composite) {
    const { sceneId, baseEngine, overlayEngines, tasks } = compositePlan;
    const scene = (project.scenes || []).find(item => item.id === sceneId);
    if (!scene) throw new Error('Composite scene ' + sceneId + ' is missing from the Canonical Video IR.');
    const timelineEntry = timelineById.get(sceneId);
    const taskLayerIds = engine => new Set(tasks.filter(task => task.engine === engine).flatMap(task => task.layerIds || []));
    const subsetProjectFor = (engine, sceneOverrides = {}) => {
      const ids = taskLayerIds(engine);
      const subsetLayers = (scene.layers || []).filter(layer => ids.has(layer.id));
      const subsetScene = { ...scene, layers: subsetLayers, ...sceneOverrides };
      return {
        project: {
          ...project,
          project: { ...project.project, totalDurationFrames: scene.durationFrames },
          scenes: [subsetScene]
        },
        scene: subsetScene
      };
    };
    let baseSegmentPath;
    const baseSub = subsetProjectFor(baseEngine);
    if (baseEngine === 'hyperframes') {
      const baseManifest = await renderHyperFramesProject(baseSub.project, {
        projectRoot, outputRoot, quality, workers, sceneIds: [sceneId], renderLabel: renderLabel + '-' + safeSceneId(sceneId) + '-base',
        throwOnQaFailure: false, signal, onLine,
        ...(options.sourceRoot !== undefined ? { sourceRoot: options.sourceRoot } : {}),
        ...(options.installRoot !== undefined ? { installRoot: options.installRoot } : {}),
        ...(options.mediaAnalysis !== undefined ? { mediaAnalysis: options.mediaAnalysis } : {})
      });
      baseSegmentPath = (baseManifest.segments || [])[0]?.output;
      if (!baseSegmentPath) throw new Error('Composite base HyperFrames render returned no segment for scene ' + sceneId + '.');
      compileWarnings.push(...(baseManifest.compileWarnings || []));
    } else if (baseEngine === 'blender') {
      const blenderBase = await renderBlenderScene(baseSub.project, baseSub.scene, { projectRoot, threads, signal, onLine, resume: resumeBlender });
      baseSegmentPath = path.join(segmentsDir, safeSceneId(sceneId) + '-base.mp4');
      const encodePlan = buildBlenderSegmentPlan({ framesDirectory: blenderBase.framesDirectory, frameCount: blenderBase.frameCount, output: baseSegmentPath, fps: project.project.frameRate });
      await runMediaCommand(encodePlan.executable, encodePlan.args, { signal });
    } else if (baseEngine === 'threejs') {
      const adapterQuality = quality === 'delivery' || quality === 'looks' ? 'high' : quality;
      const threeBase = await renderThreeJsScene(baseSub.project, sceneId, {
        projectRoot, outputRoot: path.join(outputRoot, renderLabel, 'threejs-base', safeSceneId(sceneId)),
        quality: adapterQuality, sourceRoot: options.sourceRoot ?? projectRoot,
        ...(options.installRoot !== undefined ? { installRoot: options.installRoot } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}), signal, onLine
      });
      baseSegmentPath = threeBase.artifact.path;
    } else {
      const ecBase = await renderEffectCraftScene(baseSub.project, sceneId, {
        projectRoot, outputRoot: path.join(outputRoot, renderLabel, 'effectcraft-base', safeSceneId(sceneId)),
        engineRoot: path.join(projectRoot, 'engines', 'effectcraft', safeSceneId(sceneId)),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}), signal, onLine
      });
      baseSegmentPath = ecBase.artifact.path;
    }

    const overlays = [];
    for (const overlayEngine of overlayEngines) {
      if (overlayEngine === 'blender') {
        const overSub = subsetProjectFor('blender', { outputContract: { ...(scene.outputContract || {}), alpha: true } });
        const overReceipt = await renderBlenderScene(overSub.project, overSub.scene, { projectRoot, threads, signal, onLine, resume: resumeBlender });
        overlays.push({ engine: 'blender', framesDirectory: overReceipt.framesDirectory, framePattern: 'frame_%04d.png', startNumber: 0, frameCount: overReceipt.frameCount });
      } else if (overlayEngine === 'threejs') {
        const overSub = subsetProjectFor('threejs', { production: { ...(scene.production || {}), alpha: true } });
        const adapterQuality = quality === 'delivery' || quality === 'looks' ? 'high' : quality;
        const overReceipt = await renderThreeJsScene(overSub.project, sceneId, {
          projectRoot, outputRoot: path.join(outputRoot, renderLabel, 'threejs-overlay', safeSceneId(sceneId)),
          quality: adapterQuality, sourceRoot: options.sourceRoot ?? projectRoot,
          ...(options.installRoot !== undefined ? { installRoot: options.installRoot } : {}),
          ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}), signal, onLine
        });
        overlays.push({ engine: 'threejs', framesDirectory: overReceipt.artifact.framesDirectory, framePattern: 'frame-%04d.png', startNumber: 0, frameCount: overReceipt.artifact.frameCount });
      }
    }

    const compositeOutput = path.join(segmentsDir, safeSceneId(sceneId) + '.mp4');
    const compositeReceipt = await compositeEngineLayers({
      baseVideo: baseSegmentPath,
      overlays: overlays.map(({ framesDirectory, framePattern, startNumber }) => ({ framesDirectory, framePattern, startNumber })),
      output: compositeOutput, width: canvas.width, height: canvas.height,
      fps: project.project.frameRate, durationFrames: timelineEntry.durationFrames,
      signal, onLine
    });
    const media = compositeReceipt.media;
    const frameCount = compositeReceipt.frameCount;
    const midpoint = Math.max(0, timelineEntry.durationFrames / 2 / fps.value - 1 / fps.value);
    const framePath = path.join(outputRoot, 'qa-frames', 'mixed-' + safeSceneId(sceneId) + '.png');
    const frameInfo = await extractQaFrame(compositeOutput, midpoint, framePath, signal);
    const analysis = await analyzeRenderedMedia({ input: compositeOutput, media, frameEvidence: [{ sceneId, atSeconds: midpoint, path: framePath, bytes: frameInfo.size, decoded: frameInfo.size > 0 }], options: mediaAnalysisOptions, signal });
    const shiftedFindings = analysis.findings.map(finding => ({ ...shiftFindingToTimeline(finding, timelineEntry.startFrame, fps.value), sceneId }));
    segmentByScene.set(sceneId, compositeOutput);
    sceneReceipts.push({
      sceneId, engine: 'composite', output: compositeOutput, bytes: compositeReceipt.bytes,
      durationFrames: timelineEntry.durationFrames, media, frameCount,
      verified: compositeReceipt.verified === true, passed: analysis.passed === true, findings: shiftedFindings,
      qa: null, composite: { baseEngine, overlays }
    });
    findings.push(...shiftedFindings);
  }

  // 2f. Explicit gap slates (only when allowGaps: true): deterministic solid
  //     background MP4 matching the canvas and rational frame rate.
  for (const gap of gapEntries) {
    const gapPath = path.join(segmentsDir, safeSceneId(gap.sceneId) + '.mp4');
    await renderSolidBase({
      output: gapPath, width: canvas.width, height: canvas.height,
      fps: project.project.frameRate, durationFrames: gap.durationFrames,
      color: backgroundColor, signal, onLine
    });
    segmentByScene.set(gap.sceneId, gapPath);
  }

  // 3. QA frame evidence: one decoded sample per scene segment, in IR order.
  const inspectionDir = path.join(outputRoot, 'qa-frames');
  await mkdir(inspectionDir, { recursive: true });
  const frameEvidence = [];
  for (const [index, entry] of timeline.entries()) {
    if (entry.kind === 'gap') continue;
    const segmentPath = segmentByScene.get(entry.sceneId);
    if (!segmentPath) throw new Error('No rendered segment for scene ' + entry.sceneId + '; mixed assembly requires every scene to render exactly one segment.');
    const atSeconds = Math.max(0, entry.durationFrames / 2 / fps.value);
    const framePath = path.join(inspectionDir, 'mixed-' + String(index + 1).padStart(2, '0') + '-' + safeSceneId(entry.sceneId) + '.png');
    const frameInfo = await extractQaFrame(segmentPath, atSeconds, framePath, signal);
    frameEvidence.push({ sceneId: entry.sceneId, atSeconds: (entry.startFrame + entry.durationFrames / 2) / fps.value, path: framePath, bytes: frameInfo.size, decoded: frameInfo.size > 0 });
  }

  // 4. Assemble the master in exact IR scene order (contiguity validated above).
  const totalDurationFrames = timeline.reduce((sum, entry) => sum + entry.durationFrames, 0);
  const master = path.join(outputRoot, (project.project.id || 'motion-studio') + '-mixed-' + quality + '.mp4');
  const assembly = await assembleScenes({
    sceneFiles: timeline.map(entry => ({ path: segmentByScene.get(entry.sceneId), durationFrames: entry.durationFrames })),
    fps: project.project.frameRate, output: master,
    width: canvas.width, height: canvas.height,
    videoCodec: options.videoCodec === undefined ? 'libx264' : options.videoCodec,
    audioInputs,
    signal, timeoutMs: options.timeoutMs, onLine
  });

  const mediaAnalysis = {
    version: 1, scoped: true,
    segments: sceneReceipts.map(receipt => ({ sceneId: receipt.sceneId, engine: receipt.engine, output: receipt.output, passed: receipt.passed })),
    findings, passed: sceneReceipts.length > 0 && findings.every(finding => finding.severity !== 'critical' && finding.severity !== 'high'),
    analyzedAt: new Date().toISOString()
  };
  const checks = {
    dimensionsMatch: assembly.media.width === canvas.width && assembly.media.height === canvas.height,
    frameRateMatch: frameRateMatches(assembly.media, fps.value),
    frameCountMatchesTimeline: assembly.frameCount === totalDurationFrames,
    irSceneDurationMatchesProject: !Number.isInteger(project.project.totalDurationFrames) || totalDurationFrames === project.project.totalDurationFrames,
    scenesComplete: sceneReceipts.length === sceneCount,
    assemblyVerified: assembly.verified === true,
    scenesVerified: sceneReceipts.every(receipt => receipt.verified),
    masterAudioMixed: !audioEnabled || assembly.media.hasAudio === true,
    mediaAnalysisPassed: mediaAnalysis.passed,
    nonEmpty: assembly.bytes > 0
  };
  const verified = Object.values(checks).every(Boolean);
  const compilerBlockers = compilerBlockerWarnings(compileWarnings);
  const usedEngines = [...new Set(sceneReceipts.map(receipt => receipt.engine).filter(Boolean))].sort();
  const manifest = {
    projectId: project.project.id,
    projectRevision: project.project.revision || 1,
    projectIrSha256: projectIrSha256(project),
    engine: usedEngines.length ? 'mixed-' + usedEngines.join('-') : 'mixed',
    output: master,
    bytes: assembly.bytes,
    quality,
    fps: fps.value,
    fpsRational: fps.argument,
    workers,
    threads,
    sceneTimeline: timeline,
    sceneReceipts,
    assembly,
    limitations: mixedRenderLimitations(audioEnabled, { compositeEnabled: classification.composite.length > 0, gapsFilled: gapEntries.length > 0 }),
    ...(audioEnabled ? { audio: { enabled: true, codec: assembly.media.audioCodec, inputs: audioInputs } } : {}),
    media: assembly.media,
    checks,
    frameEvidence,
    mediaAnalysis,
    compileWarnings,
    blockingWarnings: compilerBlockers,
    routingIssues: routing.issues,
    startedAt,
    completedAt: new Date().toISOString(),
    verified,
    productionReady: false
  };
  const renderManifestPath = path.join(outputRoot, path.basename(master) + '.render.json');
  const qaResult = evaluateRenderEvidence(
    { ...manifest, productionReady: verified && compilerBlockers.length === 0, blockingWarnings: compilerBlockers },
    createMediaQaContext(mediaAnalysis, project, renderManifestPath)
  );
  const repairPlan = createRepairPlan(qaResult, {
    attempt: Number.isInteger(options.repairAttempt) ? options.repairAttempt : 0,
    maxAttempts: Number.isInteger(options.maxRepairAttempts) ? options.maxRepairAttempts : 2
  });
  manifest.qa = qaResult;
  manifest.repairPlan = repairPlan;
  manifest.productionReady = qaResult.passed && verified && compilerBlockers.length === 0;
  await writeFile(renderManifestPath, JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(path.join(outputRoot, 'qa-report.json'), JSON.stringify(qaResult, null, 2) + '\n');
  await writeFile(path.join(outputRoot, 'repair-plan.json'), JSON.stringify(repairPlan, null, 2) + '\n');
  const qaProject = persistQaRecord(project, {
    run: { id: project.project.id + '-mixed-' + Date.now(), renderManifest: path.basename(renderManifestPath) },
    qaResult: { ...qaResult, productionReady: manifest.productionReady },
    repairPlan
  });
  await writeFile(path.join(outputRoot, 'project-with-qa.json'), JSON.stringify(qaProject, null, 2) + '\n');
  // Callers driving their own repair loop can pass throwOnQaFailure: false and
  // inspect manifest.qa / manifest.repairPlan instead of catching the throw.
  if (throwOnQaFailure && !manifest.productionReady) throw new Error('Mixed render failed deterministic QA. See QA report: ' + path.join(outputRoot, 'qa-report.json'));
  return manifest;
}
