import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildDeliveryPackage, compareDeliveryPackages, discoverEngineProjects, verifyDeliveryPackage } from './index.mjs';
import { runMediaCommand } from '../../ffmpeg/src/index.mjs';

async function makeVideo(file, durationSeconds = 2) {
  await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=' + durationSeconds, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
}

function project(assets = []) {
  return {
    schemaVersion: '1.0.0',
    project: { id: 'delivery-test', name: 'Delivery test', objective: 'Verify package integrity.', frameRate: { numerator: 30, denominator: 1 }, canvas: { width: 320, height: 180 }, totalDurationFrames: 60, revision: 3 },
    creative: { concept: 'A test', audience: 'Test', message: 'Integrity.' }, assets,
    scenes: [{ id: 'scene-1', name: 'Scene', intent: 'Test', durationFrames: 60, layers: [{ id: 'plate', kind: 'shape' }, ...(assets.length ? [{ id: 'photo', kind: 'image', assetId: assets[0].id }] : [])] }],
    captions: [{ startFrame: 0, endFrame: 30, text: 'Hello package' }],
    delivery: { primaryTargetId: 'master', targets: [{ id: 'master', format: 'mp4', width: 320, height: 180, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false }] }
  };
}

test('packages only referenced assets, rewrites a portable IR and verifies package hashes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-'));
  try {
    const projectDir = path.join(root, 'project');
    const packageRoot = path.join(root, 'delivery');
    await mkdir(projectDir);
    const assetBytes = Buffer.from('approved still');
    await writeFile(path.join(projectDir, 'still.png'), assetBytes);
    const assets = [
      { id: 'still', kind: 'image', uri: 'still.png', sha256: createHash('sha256').update(assetBytes).digest('hex'), rightsStatus: 'user-owned' },
      { id: 'unused', kind: 'image', uri: 'missing.png', rightsStatus: 'unknown' }
    ];
    const input = project(assets), projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4'), qaFrame = path.join(root, 'qa.png');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourceVideo, '-frames:v', '1', '-update', '1', qaFrame]);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const assembly = { assemblyVersion: '1.0.0', project: input.project, sequence: { durationFrames: 60 }, scenes: [], clips: [] };
    const result = await buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: packageRoot, renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha, frameEvidence: [{ path: qaFrame, decoded: true, bytes: 1, atSeconds: 0.5 }], qa: { passed: true, defects: [] } }, editorialAssembly: assembly, operationHistory: [{ stage: 'render', status: 'passed' }] });
    assert.equal(result.acceptance.passed, true);
    assert.equal(result.variants[0].mediaAnalysis.passed, true);
    assert.equal(result.variants[0].mediaAnalysis.detectors.silence.skipped, true);
    assert.equal(result.assetManifest ? JSON.parse(await readFile(result.assetManifest, 'utf8')).assets.length : 0, 1);
    const portable = JSON.parse(await readFile(result.portableProject.path, 'utf8'));
    assert.match(portable.assets[0].uri, /^assets\/still-/);
    assert.equal(JSON.parse(await readFile(result.evidence.editorialAssembly, 'utf8')).assemblyVersion, '1.0.0');
    assert.equal(JSON.parse(await readFile(result.evidence.operationHistory, 'utf8'))[0].status, 'passed');
    assert.ok(JSON.parse(await readFile(result.evidence.softwareVersions, 'utf8')).node);
    assert.ok(result.evidence.qaFrames);
    assert.equal((await verifyDeliveryPackage(packageRoot)).passed, true);
    await writeFile(path.join(packageRoot, 'assets', path.basename(portable.assets[0].uri)), 'tampered');
    const tampered = await verifyDeliveryPackage(packageRoot);
    assert.equal(tampered.passed, false);
    assert.ok(tampered.failures.some(item => item.reason === 'integrity-mismatch'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('delivery refuses to package a referenced asset that escapes the project root', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-escape-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project([{ id: 'escape', kind: 'image', uri: '../outside.png', rightsStatus: 'user-owned' }]);
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input));
    await makeVideo(sourceVideo);
    const result = await buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'), renderManifest: { productionReady: true, verified: true, projectIrSha256: createHash('sha256').update(JSON.stringify(input)).digest('hex') } });
    assert.equal(result.acceptance.passed, false);
    assert.match(result.limitations[0].reason, /project-relative path|escapes the project directory/);
    assert.equal((await verifyDeliveryPackage(path.join(root, 'delivery'))).passed, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('registry-approved rights vocabulary satisfies delivery acceptance', async () => {
  // asset-registry approveRights stamps metadata.rightsStatus='approved'; the
  // delivery gate must treat that flow as cleared, not just manual 'cleared'/'user-owned'.
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-approved-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const assetBytes = Buffer.from('registry approved still');
    await writeFile(path.join(projectDir, 'still.png'), assetBytes);
    const input = project([
      { id: 'still', kind: 'image', uri: 'still.png', sha256: createHash('sha256').update(assetBytes).digest('hex'), metadata: { rightsStatus: 'approved' } }
    ]);
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    const result = await buildDeliveryPackage({
      project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'),
      renderManifest: { productionReady: true, verified: true, projectIrSha256: createHash('sha256').update(JSON.stringify(input)).digest('hex') }
    });
    assert.equal(result.acceptance.passed, true);
    assert.equal(JSON.parse(await readFile(result.assetManifest, 'utf8')).assets[0].rightsStatus, 'approved');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('delivery records silence findings from the final audio-mixed variant', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-audio-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    input.project.totalDurationFrames = 180;
    input.scenes[0].durationFrames = 180;
    input.delivery.targets[0].audioRequired = true;
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4'), narration = path.join(root, 'narration.wav');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo, 6);
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'pcm_s16le', narration]);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const result = await buildDeliveryPackage({
      project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'),
      renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha },
      audioInputs: [{ path: narration, kind: 'narration' }]
    });
    const mediaAnalysis = result.variants[0].mediaAnalysis;
    assert.equal(mediaAnalysis.passed, true);
    assert.ok(mediaAnalysis.detectors.silence.events.some(event => event.duration >= 2.5));
    assert.equal(result.variants[0].media.hasAudio, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// Roadmap P3.3: one verified variant per declared target, with distinct
// canvas dimensions produced from the same canonical master (contain = the
// finalizeMedia-native scale-to-fit + black pad bars).
test('packages one verified variant per delivery target with distinct dimensions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-multitarget-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    input.delivery.targets = [
      { id: 'master', format: 'mp4', width: 320, height: 180, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false },
      { id: 'vertical-9x16', format: 'mp4', width: 160, height: 284, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false },
      { id: 'square-1x1', format: 'mp4', width: 320, height: 320, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false }
    ];
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const result = await buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'), renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha } });
    assert.equal(result.status, 'accepted');
    assert.deepEqual(result.variants.map(variant => variant.target.id), ['master', 'vertical-9x16', 'square-1x1']);
    assert.deepEqual(result.variants.map(variant => [variant.media.width, variant.media.height]), [[320, 180], [160, 284], [320, 320]]);
    assert.ok(result.variants.every(variant => variant.fit === 'contain' && variant.mediaAnalysis.passed === true));
    assert.deepEqual(result.limitations.filter(item => item.kind === 'layout-reflow-pending').map(item => item.targetId).sort(), ['square-1x1', 'vertical-9x16']);
    assert.equal((await verifyDeliveryPackage(path.join(root, 'delivery'))).passed, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('delivery honors per-target fit modes (stretch and cover) with exact dimensions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-fit-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    input.delivery.primaryTargetId = 'stretch';
    input.delivery.targets = [
      { id: 'stretch', format: 'mp4', width: 200, height: 180, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false, fit: 'stretch' },
      { id: 'cover', format: 'mp4', width: 240, height: 180, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false, fit: 'cover' }
    ];
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const result = await buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'), renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha } });
    assert.equal(result.status, 'accepted');
    assert.deepEqual(result.variants.map(variant => variant.fit), ['stretch', 'cover']);
    assert.deepEqual(result.variants.map(variant => [variant.media.width, variant.media.height]), [[200, 180], [240, 180]]);
    assert.ok(result.variants.every(variant => variant.mediaAnalysis.passed === true));
    assert.equal((await verifyDeliveryPackage(path.join(root, 'delivery'))).passed, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('delivery rejects an unknown per-target fit mode', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-badfit-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    input.delivery.targets[0].fit = 'crop';
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input));
    await makeVideo(sourceVideo);
    await assert.rejects(
      buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'), renderManifest: { productionReady: true, verified: true, projectIrSha256: createHash('sha256').update(JSON.stringify(input)).digest('hex') } }),
      /fit must be one of contain, cover or stretch/
    );
  } finally { await rm(root, { recursive: true, force: true }); }
});

// P3.3 true reflow: per-target re-rendered variants delivered from their own
// layout instead of pad-barring the master.

async function makeVerticalVideo(file, width = 160, height = 284, durationSeconds = 2) {
  await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=' + width + 'x' + height + ':rate=30:duration=' + durationSeconds, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
}

test('a reflowed variant source delivers from its own layout with no pad-bar limitation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-reflow-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    input.delivery.targets = [
      { id: 'master', format: 'mp4', width: 320, height: 180, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false },
      { id: 'vertical-9x16', format: 'mp4', width: 160, height: 284, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false },
      { id: 'square-1x1', format: 'mp4', width: 320, height: 320, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false }
    ];
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4'), reflowedFile = path.join(root, 'reflow', 'vertical-9x16', 'variant.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    await mkdir(path.dirname(reflowedFile), { recursive: true });
    await makeVerticalVideo(reflowedFile);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const result = await buildDeliveryPackage({
      project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'),
      renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha },
      variantSources: { 'vertical-9x16': { file: reflowedFile, manifest: { verified: true, projectIrSha256: 'reflowed-ir-sha' } } }
    });
    assert.equal(result.status, 'accepted');
    const reflowed = result.variants.find(variant => variant.target.id === 'vertical-9x16');
    assert.equal(reflowed.fit, 'reflow');
    assert.equal(reflowed.reflowed, true);
    assert.equal(reflowed.verified, true);
    assert.deepEqual([reflowed.media.width, reflowed.media.height], [160, 284]);
    assert.equal(reflowed.mediaAnalysis.passed, true);
    assert.equal(result.variants.find(variant => variant.target.id === 'master').fit, 'contain');
    // The pad-bar limitation now covers only the aspect-mismatched target that
    // was NOT reflowed.
    assert.deepEqual(result.limitations.filter(item => item.kind === 'layout-reflow-pending').map(item => item.targetId), ['square-1x1']);
    assert.equal((await verifyDeliveryPackage(path.join(root, 'delivery'))).passed, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a reflowed variant source with mismatching dimensions fails closed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-reflow-dims-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    input.delivery.targets = [
      { id: 'master', format: 'mp4', width: 320, height: 180, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false },
      { id: 'vertical-9x16', format: 'mp4', width: 160, height: 284, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: false }
    ];
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4'), reflowedFile = path.join(root, 'wrong-dims.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    await makeVerticalVideo(reflowedFile, 200, 300);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    await assert.rejects(() => buildDeliveryPackage({
      project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'),
      renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha },
      variantSources: { 'vertical-9x16': { file: reflowedFile, manifest: { verified: true } } }
    }), /but the target requires/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// Full acceptance bundle (roadmap delivery status): narrated production audio,
// editorial manifest evidence, and packaging reproducibility — the same inputs
// must produce byte-identical deterministic package artifacts across runs.

test('full acceptance bundle: narrated audio, editorial evidence and reproducible packaging', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-acceptance-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    input.delivery.targets = [
      { id: 'master', format: 'mp4', width: 320, height: 180, frameRate: { numerator: 30, denominator: 1 }, videoCodec: 'libx264', audioCodec: 'aac', audioRequired: true }
    ];
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    // Narrated production: a real generated narration wav packaged as a
    // user-owned audio asset and mixed into the master variant.
    const narration = path.join(projectDir, 'narration.wav');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-c:a', 'pcm_s16le', narration]);
    input.assets = [{ id: 'narration-1', kind: 'audio', uri: 'narration.wav', rightsStatus: 'user-owned' }];
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const editorialAssembly = { assemblyVersion: '1.0.0', project: input.project, sequence: { durationFrames: 60 }, scenes: [{ sceneId: 'scene-01', startFrame: 0, durationFrames: 60 }], clips: [{ id: 'clip-1', sceneId: 'scene-01', track: 'V1', startFrame: 0, durationFrames: 60 }] };
    const audioInputs = [{ path: narration, offsetSeconds: 0, volume: 1, kind: 'narration' }];
    const buildOptions = { project: input, projectFile, sourceVideo, projectRoot: root, renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha, qa: { passed: true, defects: [] } }, editorialAssembly, operationHistory: [{ stage: 'render', status: 'passed' }], audioInputs };
    const first = await buildDeliveryPackage({ ...buildOptions, outputRoot: path.join(root, 'delivery-a') });
    const second = await buildDeliveryPackage({ ...buildOptions, outputRoot: path.join(root, 'delivery-b') });
    for (const result of [first, second]) {
      assert.equal(result.acceptance.passed, true, 'narrated bundle accepted: ' + JSON.stringify(result.acceptance));
      assert.equal(result.variants[0].media.hasAudio, true, 'the master variant carries the mixed narration');
      assert.equal(result.variants[0].mediaAnalysis.passed, true);
      const editorial = JSON.parse(await readFile(result.evidence.editorialAssembly, 'utf8'));
      assert.equal(editorial.assemblyVersion, '1.0.0');
      assert.deepEqual(editorial.clips, editorialAssembly.clips, 'the editorial manifest is packaged as evidence');
    }
    // Reproducibility: every deterministic package artifact is byte-identical
    // across runs (variant MP4 bytes depend on encoder thread scheduling and
    // are intentionally not compared).
    for (const artifact of ['captions.srt', 'captions.vtt', 'project-portable.json', 'asset-manifest.json', 'evidence/editorial-assembly.json', 'evidence/operation-history.json']) {
      const a = await readFile(path.join(root, 'delivery-a', artifact));
      const b = await readFile(path.join(root, 'delivery-b', artifact));
      assert.deepEqual(a, b, artifact + ' is byte-identical across independent deliveries');
    }
    assert.equal((await verifyDeliveryPackage(path.join(root, 'delivery-a'))).passed, true);
    assert.equal((await verifyDeliveryPackage(path.join(root, 'delivery-b'))).passed, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M1.8: editorial manifest and engine projects ship as project artifacts, conditionally', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-m18-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const assembly = { assemblyVersion: '1.0.0', project: input.project, sequence: { durationFrames: 60 }, scenes: [], clips: [] };
    // The production created an EffectCraft composition and a FilmCraft
    // handoff under the workspace work/ tree; discovery must find both and
    // skip the checkpoint copies.
    await mkdir(path.join(root, 'work', 'engine', 'checkpoints'), { recursive: true });
    await mkdir(path.join(root, 'engines'), { recursive: true });
    const ecprojBytes = Buffer.from('ecproj-scene-content'), fcprojBytes = Buffer.from('fcproj-handoff-content');
    const ecproj = path.join(root, 'work', 'engine', 'Main.ecproj');
    await writeFile(ecproj, ecprojBytes);
    await writeFile(path.join(root, 'work', 'engine', 'checkpoints', 'Main.ecproj'), Buffer.from('stale-checkpoint'));
    const fcproj = path.join(root, 'engines', 'handoff.fcproj');
    await writeFile(fcproj, fcprojBytes);
    const discovered = await discoverEngineProjects({ projectRoot: root });
    assert.deepEqual(discovered.map(item => item.engine).sort(), ['effectcraft', 'filmcraft'], 'discovery finds exactly the two live engine projects');
    const result = await buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'), renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha, qa: { passed: true, defects: [] } }, editorialAssembly: assembly, operationHistory: [], engineProjects: discovered });
    assert.equal(result.acceptance.passed, true);
    assert.deepEqual(JSON.parse(await readFile(path.join(root, 'delivery', 'project', 'editorial-assembly.json'), 'utf8')), assembly, 'the editorial manifest ships as a project artifact');
    assert.equal(result.projectBundle.editorialAssembly, 'project/editorial-assembly.json');
    assert.equal(result.projectBundle.engineProjects.length, 2);
    const packagedEcproj = result.projectBundle.engineProjects.find(item => item.engine === 'effectcraft');
    assert.equal(packagedEcproj.packagePath, 'project/engine-projects/effectcraft-Main.ecproj');
    assert.equal(packagedEcproj.sha256, createHash('sha256').update(ecprojBytes).digest('hex'));
    assert.equal((await readFile(path.join(root, 'delivery', packagedEcproj.packagePath))).equals(ecprojBytes), true, 'the engine project bytes are packaged unmodified');
    assert.equal((await readFile(path.join(root, 'delivery', 'project', 'engine-projects', 'filmcraft-handoff.fcproj'), 'utf8')), 'fcproj-handoff-content');
    assert.match(await readFile(path.join(root, 'delivery', 'DELIVERY-REPORT.md'), 'utf8'), /Engine project references: (effectcraft|filmcraft):project\/engine-projects\/(effectcraft|filmcraft)-/);
    assert.equal((await verifyDeliveryPackage(path.join(root, 'delivery'))).passed, true, 'the integrity manifest covers the new project artifacts');
    // Without created engine projects the package carries no references.
    const bare = await buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery-bare'), renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha, qa: { passed: true, defects: [] } }, editorialAssembly: assembly, operationHistory: [] });
    assert.deepEqual(bare.projectBundle.engineProjects, []);
    assert.equal(bare.projectBundle.editorialAssembly, 'project/editorial-assembly.json');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M1.8: engine project references must live inside the project workspace', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-m18-escape-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input));
    await makeVideo(sourceVideo);
    const outside = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-outside-'));
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    try {
      await writeFile(path.join(outside, 'escape.ecproj'), Buffer.from('outside'));
      await assert.rejects(
        () => buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'), renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha, qa: { passed: true, defects: [] } }, editorialAssembly: null, operationHistory: [], engineProjects: [{ engine: 'effectcraft', path: path.join(outside, 'escape.ecproj') }] }),
        /escapes the project workspace/
      );
      await assert.rejects(
        () => buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'), renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha, qa: { passed: true, defects: [] } }, editorialAssembly: null, operationHistory: [], engineProjects: [{ engine: 'not an engine id!', path: path.join(root, 'source.mp4') }] }),
        /plain engine id/
      );
    } finally { await rm(outside, { recursive: true, force: true }); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M1.3: the brand logo asset is burned into finalized variants as a watermark', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-logo-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const logoPath = path.join(projectDir, 'logo.png');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:size=64x32:d=1', '-frames:v', '1', '-update', '1', logoPath]);
    const logoFile = await readFile(logoPath);
    const input = project([{ id: 'logo', kind: 'image', uri: 'logo.png', sha256: createHash('sha256').update(logoFile).digest('hex'), rightsStatus: 'user-owned' }]);
    input.brand = { colors: { background: '#10243a' }, logoAssetId: 'logo', overlayPosition: 'top-right', overlayOpacity: 0.9 };
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const result = await buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'), renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha, qa: { passed: true, defects: [] } }, editorialAssembly: null, operationHistory: [] });
    assert.equal(result.acceptance.passed, true);
    assert.equal(result.variants[0].overlays.length, 1, 'the finalized variant records its overlay');
    assert.equal(result.variants[0].overlays[0].kind, 'logo');
    assert.equal(result.variants[0].overlays[0].opacity, 0.9);
    // top-right preset on the 320x180 master: default 18% box, 8px margin.
    assert.deepEqual(result.variants[0].overlays[0].box, { x: 254, y: 8, width: 58, height: 32 });
    // The logo asset still flows through the referenced-asset pipeline.
    assert.equal(JSON.parse(await readFile(result.assetManifest, 'utf8')).assets[0].included, true);
    // A declared logo that is missing from the IR fails closed.
    const broken = structuredClone(input);
    broken.brand.logoAssetId = 'missing-logo';
    await assert.rejects(
      () => buildDeliveryPackage({ project: broken, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery-broken'), renderManifest: { productionReady: true, verified: true, projectIrSha256: canonicalSha, qa: { passed: true, defects: [] } }, editorialAssembly: null, operationHistory: [] }),
      /brand\.logoAssetId references an asset missing/
    );
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M1.3/M1.0: platform presets, audio stems, caption script/font checks and revision enforcement', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-m13-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const narration = path.join(projectDir, 'narration.wav');
    const music = path.join(projectDir, 'music.wav');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'pcm_s16le', narration]);
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=110:duration=2', '-c:a', 'pcm_s16le', music]);
    const input = project([
      { id: 'narr', kind: 'audio', uri: 'narration.wav', rightsStatus: 'user-owned' },
      { id: 'mus', kind: 'audio', uri: 'music.wav', rightsStatus: 'user-owned' }
    ]);
    input.captions = [{ startFrame: 0, endFrame: 30, text: 'Hello नमस्ते' }];
    input.delivery.subtitles = { language: 'hi-IN', burnSubtitles: false, style: { fontName: 'DefinitelyMissingFontXYZ' } };
    input.delivery.exportStems = true;
    input.delivery.targets = [
      { id: 'master', preset: 'reels-9x16', format: 'mp4', width: 180, height: 320, frameRate: { numerator: 30, denominator: 1 }, audioRequired: true }
    ];
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');

    const ok = await buildDeliveryPackage({
      project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery-ok'),
      renderManifest: { projectId: input.project.id, projectRevision: 3, productionReady: true, verified: true, projectIrSha256: canonicalSha },
      audioInputs: [
        { path: narration, kind: 'narration', durationSeconds: 2 },
        { path: music, kind: 'music', durationSeconds: 2, duckAgainstNarration: true }
      ],
      requireCompleteLineage: true
    });
    assert.equal(ok.acceptance.passed, true);
    assert.equal(ok.artifactLineage.verified, true);
    assert.equal(ok.variants[0].preset, 'reels-9x16');
    assert.equal(ok.variants[0].media.audioSampleRate, 48000);
    assert.deepEqual(ok.stems.map(stem => stem.kind), ['narration', 'music', 'music-and-sfx', 'mix']);
    assert.equal(ok.captionValidation.language, 'hi-IN');
    assert.ok(ok.captionValidation.scripts.includes('devanagari'));
    assert.ok(ok.limitations.some(item => item.code === 'FONT_UNAVAILABLE'));
    assert.ok(ok.limitations.some(item => item.code === 'GLYPH_COVERAGE_REVIEW'));
    assert.match(await readFile(path.join(root, 'delivery-ok', 'DELIVERY-REPORT.md'), 'utf8'), /Audio stems: narration:narration\.wav, music:music\.wav, music-and-sfx:music-and-sfx\.wav, mix:mix\.wav/);
    assert.equal((await verifyDeliveryPackage(path.join(root, 'delivery-ok'))).passed, true);

    const badRev = await buildDeliveryPackage({
      project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery-badrev'),
      renderManifest: { projectId: input.project.id, projectRevision: 2, productionReady: true, verified: true, projectIrSha256: canonicalSha },
      audioInputs: [{ path: narration, kind: 'narration', durationSeconds: 2 }],
      requireCompleteLineage: true
    });
    assert.equal(badRev.acceptance.passed, false);
    assert.equal(badRev.artifactLineage.revisionMatches, false);
    assert.match(badRev.acceptance.reason, /projectRevision does not match/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M1.8: compareDeliveryPackages confirms reproducible rebuilds and detects deterministic drift', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-repro-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    const input = project();
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const manifest = { projectId: input.project.id, projectRevision: 3, productionReady: true, verified: true, projectIrSha256: canonicalSha };
    const dirA = path.join(root, 'del-a'), dirB = path.join(root, 'del-b'), dirC = path.join(root, 'del-c');
    await buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: dirA, renderManifest: manifest });
    await buildDeliveryPackage({ project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: dirB, renderManifest: manifest });
    const match = await compareDeliveryPackages(dirA, dirB);
    assert.equal(match.reproducible, true);
    assert.deepEqual(match.deterministicMismatches, []);
    assert.deepEqual(match.variantMetadataMismatches, []);
    assert.ok(match.deterministicMatches.includes('captions.srt'));
    assert.ok(match.deterministicMatches.includes('project-portable.json'));

    const altered = structuredClone(input);
    altered.captions = [{ startFrame: 0, endFrame: 30, text: 'Changed caption text' }];
    await buildDeliveryPackage({ project: altered, projectFile, sourceVideo, projectRoot: root, outputRoot: dirC, renderManifest: manifest });
    const drift = await compareDeliveryPackages(dirA, dirC);
    assert.equal(drift.reproducible, false);
    assert.ok(drift.deterministicMismatches.some(item => item.path === 'captions.srt'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('M1.8/M1.3: delivery bundles provenance hashes, export-verification, interchange, derivatives and applies brand overlays to reflowed variants', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-struct-'));
  try {
    const projectDir = path.join(root, 'project');
    await mkdir(projectDir, { recursive: true });
    const logoPath = path.join(projectDir, 'logo.png');
    await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:size=48x24:d=1', '-frames:v', '1', '-update', '1', logoPath]);
    const logoBytes = await readFile(logoPath);
    const fcpxmlPath = path.join(projectDir, 'handoff.fcpxml');
    await writeFile(fcpxmlPath, '<?xml version="1.0"?><fcpxml version="1.10"/>\n', 'utf8');
    const proxyPath = path.join(projectDir, 'proxy.mp4');
    await makeVideo(proxyPath, 1);
    const input = project([{ id: 'logo', kind: 'image', uri: 'logo.png', sha256: createHash('sha256').update(logoBytes).digest('hex'), rightsStatus: 'user-owned' }]);
    input.brand = { colors: { background: '#10243a' }, logoAssetId: 'logo', overlayPosition: 'top-right' };
    input.delivery.targets = [
      { id: 'master', format: 'mp4', width: 320, height: 180, frameRate: { numerator: 30, denominator: 1 }, audioRequired: false },
      { id: 'vertical-9x16', format: 'mp4', width: 160, height: 284, frameRate: { numerator: 30, denominator: 1 }, audioRequired: false }
    ];
    const projectFile = path.join(projectDir, 'project.json'), sourceVideo = path.join(root, 'source.mp4'), reflowedFile = path.join(root, 'vertical.mp4');
    await writeFile(projectFile, JSON.stringify(input, null, 2) + '\n');
    await makeVideo(sourceVideo);
    await makeVerticalVideo(reflowedFile);
    const canonicalSha = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const result = await buildDeliveryPackage({
      project: input, projectFile, sourceVideo, projectRoot: root, outputRoot: path.join(root, 'delivery'),
      renderManifest: { projectId: input.project.id, projectRevision: 3, productionReady: true, verified: true, projectIrSha256: canonicalSha },
      editorialInterchangePath: fcpxmlPath,
      derivatives: [{ id: 'proxy-1', path: proxyPath }],
      variantSources: { 'vertical-9x16': { file: reflowedFile, manifest: { verified: true, projectIrSha256: 'reflow-sha' } } }
    });
    assert.equal(result.acceptance.passed, true);
    const reflowVariant = result.variants.find(v => v.target.id === 'vertical-9x16');
    assert.equal(reflowVariant.overlaysApplied, true);
    assert.equal(result.limitations.some(l => l.kind === 'overlay-not-applied-on-reflow'), false);
    assert.equal(result.projectBundle.editorialInterchange, 'project/handoff.fcpxml');
    assert.equal(result.projectBundle.derivatives.length, 1);
    const hashes = JSON.parse(await readFile(result.provenanceHashes, 'utf8'));
    assert.equal(hashes.canonicalIrSha256, canonicalSha);
    assert.ok(hashes.assets.logo);
    const exportVer = JSON.parse(await readFile(result.evidence.exportVerification, 'utf8'));
    assert.equal(exportVer.variants.length, 2);
    assert.equal((await verifyDeliveryPackage(path.join(root, 'delivery'))).passed, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
