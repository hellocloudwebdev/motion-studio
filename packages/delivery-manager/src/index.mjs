import { access, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { exportAudioStems, finalizeMedia, parseProbeOutput, renderCaptions, resolvePlatformPreset, runMediaCommand, validateCaptionTimeline, validateSubtitleLanguage } from '../../ffmpeg/src/index.mjs';
import { analyzeRenderedMedia } from '../../render-manager/src/media-analysis.mjs';
import { checkFontAvailability, detectTextScripts } from '../../core/src/typography.mjs';
import { verifyArtifactLineage, verifyEngineOutputMetadata } from '../../core/src/artifact-contract.mjs';

function hashFile(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function safeFilename(value) { return String(value || 'asset').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80) || 'asset'; }

// Roadmap M1.8: editor/engine project files are only packaged when the
// production actually created them. The caller lists them explicitly (or
// discovers candidates with discoverEngineProjects); buildDeliveryPackage
// verifies each one lives inside the project workspace before copying it in.
const ENGINE_IDS_BY_EXTENSION = new Map([
  ['.ecproj', 'effectcraft'],
  ['.fcproj', 'filmcraft'],
  ['.blend', 'blender']
]);

export async function discoverEngineProjects({ projectRoot, subdirs = ['engines', 'work'], maxDepth = 4 } = {}) {
  const root = path.resolve(String(projectRoot || ''));
  if (!root) throw new Error('discoverEngineProjects requires a projectRoot.');
  const found = [];
  async function walk(dir, depth) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'checkpoints' || entry.name === 'deliverables') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (depth < maxDepth) await walk(full, depth + 1); }
      else if (entry.isFile()) {
        const engineId = ENGINE_IDS_BY_EXTENSION.get(path.extname(entry.name).toLowerCase());
        if (engineId) found.push({ engine: engineId, path: full });
      }
    }
  }
  for (const subdir of subdirs) await walk(path.join(root, subdir), 1);
  return found;
}

// Roadmap P3.3 per-target aspect handling. 'contain' (the default) is encoded
// natively by finalizeMedia (scale-to-fit + black pad bars, no distortion).
// 'cover' and 'stretch' are pre-normalized in a video-only pass so the final
// variant still comes from finalizeMedia's single verified transcode path.
const DELIVERY_FITS = new Set(['contain', 'cover', 'stretch']);

function resolveDeliveryFit(target) {
  if (target.fit === undefined || target.fit === null || target.fit === 'contain') return 'contain';
  if (!DELIVERY_FITS.has(target.fit)) throw new Error('Delivery target ' + (target.id || '(unnamed)') + ' fit must be one of contain, cover or stretch.');
  return target.fit;
}

function buildFitPrepassPlan({ input, output, width, height, fit } = {}) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) throw new Error('Fit pre-pass requires positive integer target dimensions.');
  if (fit !== 'cover' && fit !== 'stretch') throw new Error('Fit pre-pass only applies to cover and stretch targets.');
  const source = String(input), target = String(output);
  if (!source || !target || source.includes('\0') || target.includes('\0')) throw new Error('Fit pre-pass paths must be non-empty strings without null bytes.');
  const filter = fit === 'stretch'
    ? 'scale=' + width + ':' + height
    : 'scale=' + width + ':' + height + ':force_original_aspect_ratio=increase,crop=' + width + ':' + height;
  // Video-only intermediate: finalizeMedia maps [0:v] from it and mixes audio
  // inputs itself, so no audio is carried through the pre-pass.
  return { executable: 'ffmpeg', args: ['-hide_banner', '-y', '-i', source, '-vf', filter, '-an', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', target], input: source, output: target, fit };
}
function assertInside(root, target) {
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Delivery path must be inside the project delivery folder.');
  return target;
}

function referencedAssetIds(project) {
  const ids = new Set();
  for (const scene of project.scenes || []) {
    for (const layer of scene.layers || []) if (typeof layer.assetId === 'string') ids.add(layer.assetId);
    for (const cue of scene.audioCues || []) if (typeof cue.assetId === 'string') ids.add(cue.assetId);
  }
  for (const track of project.audio?.tracks || []) if (typeof track.assetId === 'string') ids.add(track.assetId);
  if (typeof project.brand?.logoAssetId === 'string') ids.add(project.brand.logoAssetId);
  return ids;
}

function safeRelativeAssetUri(uri) {
  return typeof uri === 'string' && uri.length > 0 && !uri.includes('\\') && !uri.includes('\0') && !uri.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(uri) && !/^[a-z]:/i.test(uri) && !uri.split('/').includes('..');
}

function contained(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function assertNoSymlinkPath(root, target) {
  assertInside(root, target);
  const relative = path.relative(root, target);
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    try { if ((await lstat(current)).isSymbolicLink()) throw new Error('Delivery output path traverses a symbolic link: ' + current); }
    catch (error) { if (error.code === 'ENOENT') break; throw error; }
  }
  return target;
}

async function resolveAssetFile(sourceProjectDir, uri) {
  if (!safeRelativeAssetUri(uri)) throw new Error('Referenced asset URI must be a project-relative path without traversal or a remote scheme.');
  const realRoot = await realpath(sourceProjectDir);
  const candidate = path.resolve(realRoot, uri);
  if (!contained(realRoot, candidate)) throw new Error('Referenced asset path escapes the project directory.');
  const resolved = await realpath(candidate);
  if (!contained(realRoot, resolved)) throw new Error('Resolved asset symlink escapes the project directory.');
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error('Referenced asset must resolve to a regular file.');
  return resolved;
}

export async function buildDeliveryPackage({ project, projectFile, sourceVideo, projectRoot, outputRoot, renderManifest, editorialAssembly = null, editorialInterchangePath = null, derivatives = [], operationHistory = [], audioInputs = [], variantSources = {}, engineProjects = [], overlays = [], subtitleOptions = {}, exportStems, colorGrade = null, applyOverlaysOnReflow = true, requireCompleteLineage = false, signal } = {}) {
  if (!project?.project?.id || !project?.delivery?.targets?.length) throw new Error('A valid project and at least one output profile are required.');
  const source = path.resolve(sourceVideo), root = path.resolve(projectRoot);
  let packageRoot = path.resolve(outputRoot || path.join(root, 'deliverables'));
  await access(source); await mkdir(packageRoot, { recursive: true });
  packageRoot = await realpath(packageRoot);
  const primary = project.delivery.targets.find(x => x.id === project.delivery.primaryTargetId) || project.delivery.targets[0];
  // M1.3 captions: write SRT/VTT upfront so styled subtitle burn-in can reuse
  // the validated timeline and record script/font availability checks.
  const captions = project.captions || project.script?.captions || [];
  const captionFiles = [];
  const baseCaptionValidation = validateCaptionTimeline(captions, project.project.frameRate, project.project.totalDurationFrames);
  const mergedSubtitleOpts = { ...(project.delivery.subtitles || {}), ...(subtitleOptions || {}) };
  const subtitleLanguage = validateSubtitleLanguage(mergedSubtitleOpts.language);
  const burnSubtitles = mergedSubtitleOpts.burnSubtitles === true;
  const subtitleStyle = mergedSubtitleOpts.style || null;
  let captionScripts = [];
  let captionFontCheck = null;
  if (captions.length) {
    for (const format of ['srt', 'vtt']) {
      const file = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'captions.' + format));
      await writeFile(file, renderCaptions(captions, project.project.frameRate, format), 'utf8');
      captionFiles.push(file);
    }
    const sampleText = captions.map(cue => cue.text).join(' ');
    captionScripts = detectTextScripts(sampleText);
    if (subtitleStyle?.fontName || captionScripts.some(script => script !== 'latin')) {
      captionFontCheck = checkFontAvailability({ families: subtitleStyle?.fontName ? [subtitleStyle.fontName] : [], sampleText });
    }
  }
  const subtitleLimitations = (captionFontCheck?.issues || []).map(item => ({ kind: 'caption-font-review', code: item.code, reason: item.message }));
  const captionValidation = {
    ...baseCaptionValidation,
    language: subtitleLanguage,
    burnSubtitles,
    scripts: captionScripts,
    ...(captionFontCheck ? { fontCheck: captionFontCheck } : {})
  };
  // M1.3 overlays: a brand logo declared via brand.logoAssetId is burned into
  // every directly finalized variant as a governed watermark (the asset itself
  // still goes through the referenced-asset rights/hash pipeline below);
  // explicit overlays (timed end cards, lower-thirds) ride along on the same
  // single verified transcode path. Reflowed variants are rendered elsewhere
  // and cannot carry them — recorded honestly as a limitation.
  const sourceProjectDir = path.dirname(path.resolve(projectFile || path.join(root, 'project.json')));
  const deliveryOverlays = Array.isArray(overlays) ? [...overlays] : [];
  if (typeof project.brand?.logoAssetId === 'string') {
    const logoAsset = (project.assets || []).find(asset => asset.id === project.brand.logoAssetId);
    if (!logoAsset) throw new Error('brand.logoAssetId references an asset missing from the Canonical Video IR.');
    const resolvedLogo = await resolveAssetFile(sourceProjectDir, logoAsset.uri);
    deliveryOverlays.unshift({ path: resolvedLogo, kind: 'logo', position: project.brand.overlayPosition ?? 'bottom-right', ...(project.brand.overlayOpacity !== undefined ? { opacity: Number(project.brand.overlayOpacity) } : {}) });
  }
  const variants = [];
  for (const rawTarget of project.delivery.targets) {
    const target = rawTarget.preset ? { ...rawTarget, ...resolvePlatformPreset(rawTarget.preset, rawTarget) } : rawTarget;
    const fps = target.frameRate.numerator / target.frameRate.denominator;
    const format = String(target.format || target.container || '').toLowerCase();
    if (!['mp4', 'mov', 'prores', 'webm'].includes(format)) {
      throw new Error(`Unsupported video delivery format: ${format || 'missing'}. Set delivery target "format" to mp4, mov, prores, or webm.`);
    }
    const extension = format === 'mov' || format === 'prores' ? 'mov' : format === 'webm' ? 'webm' : 'mp4';
    const output = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, project.project.id + '-' + target.id + '.' + extension));
    const defaultVideoCodec = format === 'webm' ? 'libvpx-vp9' : format === 'prores' ? 'prores_ks' : 'libx264';
    const defaultAudioCodec = format === 'webm' ? 'libopus' : format === 'prores' ? 'pcm_s16le' : 'aac';
    const durationSeconds = project.project.totalDurationFrames * project.project.frameRate.denominator / project.project.frameRate.numerator;
    const fit = resolveDeliveryFit(target);
    // P3.3 true reflow: a per-target re-rendered variant supplied through
    // variantSources is delivered from its own layout (no pad bars, no
    // layout-reflow-pending limitation). The file is copied into the package,
    // probed and verified against the target dimensions before acceptance.
    const variantColorGrade = target.colorGrade ?? colorGrade ?? project.delivery.colorGrade ?? null;
    const variantSource = variantSources[target.id];
    if (variantSource?.file) {
      await access(variantSource.file);
      const shouldFinalizeReflow = (applyOverlaysOnReflow && deliveryOverlays.length > 0) || Boolean(variantColorGrade);
      let media;
      let reflowReceipt = null;
      if (shouldFinalizeReflow) {
        reflowReceipt = await finalizeMedia({
          input: variantSource.file, output, width: target.width, height: target.height, fps, durationSeconds,
          videoCodec: target.videoCodec || defaultVideoCodec,
          audioCodec: target.audioCodec || defaultAudioCodec,
          crf: target.crf ?? 18,
          ...(target.videoBitrate ? { videoBitrate: target.videoBitrate } : {}),
          ...(target.maxrate ? { maxrate: target.maxrate } : {}),
          ...(target.bufsize ? { bufsize: target.bufsize } : {}),
          ...(target.audioBitrate ? { audioBitrate: target.audioBitrate } : {}),
          ...(target.audioSampleRate ? { audioSampleRate: target.audioSampleRate } : {}),
          ...(target.pixelFormat ? { pixelFormat: target.pixelFormat } : {}),
          ...(variantColorGrade ? { colorGrade: variantColorGrade } : {}),
          audioInputs, audioRequired: Boolean(target.audioRequired),
          overlays: applyOverlaysOnReflow ? deliveryOverlays : [], signal
        });
        media = reflowReceipt.media;
      } else {
        await copyFile(variantSource.file, output);
        const probe = await runMediaCommand('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output], { signal });
        media = parseProbeOutput(probe.stdout);
      }
      if (Number(media.width) !== target.width || Number(media.height) !== target.height) throw new Error('Reflowed variant for target ' + target.id + ' is ' + media.width + 'x' + media.height + ' but the target requires ' + target.width + 'x' + target.height + '.');
      const mediaAnalysis = await analyzeRenderedMedia({ input: output, media, options: { ocr: false }, signal });
      const metadataVerification = verifyEngineOutputMetadata(media, {
        width: target.width, height: target.height, fps: target.frameRate, durationSeconds,
        durationToleranceSeconds: 1 / fps + 0.02, videoCodec: target.videoCodec || defaultVideoCodec,
        audioRequired: Boolean(target.audioRequired), audioCodec: target.audioCodec || defaultAudioCodec,
        ...(target.audioSampleRate ? { audioSampleRate: target.audioSampleRate } : {})
      });
      variants.push({ target, preset: target.preset || null, fit: 'reflow', output, bytes: (await stat(output)).size, verified: variantSource.manifest?.verified === true, media, mediaAnalysis, metadataVerification, reflowed: true, overlaysApplied: Boolean(applyOverlaysOnReflow && deliveryOverlays.length > 0), ...(reflowReceipt?.colorGrade ? { colorGrade: reflowReceipt.colorGrade } : {}), ...(variantSource.manifest?.projectIrSha256 ? { reflowedIrSha256: variantSource.manifest.projectIrSha256 } : {}) });
      continue;
    }
    const targetBurnsSubtitles = burnSubtitles && captionFiles.length > 0 && target.burnSubtitles !== false;
    const finalizeOptions = {
      output, width: target.width, height: target.height, fps, durationSeconds,
      videoCodec: target.videoCodec || defaultVideoCodec,
      audioCodec: target.audioCodec || defaultAudioCodec,
      crf: target.crf ?? 18,
      ...(target.videoBitrate ? { videoBitrate: target.videoBitrate } : {}),
      ...(target.maxrate ? { maxrate: target.maxrate } : {}),
      ...(target.bufsize ? { bufsize: target.bufsize } : {}),
      ...(target.audioBitrate ? { audioBitrate: target.audioBitrate } : {}),
      ...(target.audioSampleRate ? { audioSampleRate: target.audioSampleRate } : {}),
      ...(target.pixelFormat ? { pixelFormat: target.pixelFormat } : {}),
      ...(variantColorGrade ? { colorGrade: variantColorGrade } : {}),
      ...(targetBurnsSubtitles ? { subtitlePath: captionFiles[0], burnSubtitles: true, subtitleStyle } : {}),
      audioInputs, audioRequired: Boolean(target.audioRequired), overlays: deliveryOverlays, signal
    };
    let receipt;
    if (fit === 'contain') {
      receipt = await finalizeMedia({ input: source, ...finalizeOptions });
    } else {
      const prepassRoot = await mkdtemp(path.join(os.tmpdir(), 'motion-delivery-fit-'));
      try {
        const prepass = buildFitPrepassPlan({ input: source, output: path.join(prepassRoot, safeFilename(target.id) + '-fit.mp4'), width: target.width, height: target.height, fit });
        await runMediaCommand(prepass.executable, prepass.args, { signal });
        receipt = await finalizeMedia({ input: prepass.output, ...finalizeOptions });
      } finally { await rm(prepassRoot, { recursive: true, force: true }); }
    }
    const mediaAnalysis = await analyzeRenderedMedia({ input: output, media: receipt.media, options: { ocr: false }, signal });
    const metadataVerification = verifyEngineOutputMetadata(receipt.media, {
      width: target.width, height: target.height, fps: target.frameRate, durationSeconds,
      durationToleranceSeconds: 1 / fps + 0.02, videoCodec: finalizeOptions.videoCodec,
      audioRequired: finalizeOptions.audioRequired, audioCodec: finalizeOptions.audioCodec,
      ...(finalizeOptions.audioSampleRate ? { audioSampleRate: finalizeOptions.audioSampleRate } : {})
    });
    variants.push({ target, preset: target.preset || null, fit, ...receipt, mediaAnalysis, metadataVerification });
  }
  const primaryVideo = variants.find(variant => variant.target.id === primary.id)?.output || variants[0].output;
  const thumbnail = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'thumbnail.jpg'));
  await runMediaCommand('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '1', '-i', primaryVideo, '-frames:v', '1', '-q:v', '2', thumbnail], { signal });
  const thumbnailStat = await stat(thumbnail);
  if (thumbnailStat.size === 0) throw new Error('FFmpeg produced an empty delivery thumbnail.');
  // M1.3 audio stems / alternate mixdowns: exported conditionally when enabled.
  const stemConfig = exportStems !== undefined ? exportStems : project.delivery.exportStems;
  const stemsEnabled = stemConfig === true || (stemConfig && typeof stemConfig === 'object' && stemConfig.enabled === true);
  let exportedStems = [];
  if (stemsEnabled && audioInputs.length > 0) {
    const stemDurationSeconds = project.project.totalDurationFrames * project.project.frameRate.denominator / project.project.frameRate.numerator;
    const stemsDir = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'stems'));
    const stemResult = await exportAudioStems({
      audioInputs, outputDir: stemsDir, durationSeconds: stemDurationSeconds,
      ...(stemConfig && typeof stemConfig === 'object' && Array.isArray(stemConfig.kinds) ? { stemKinds: stemConfig.kinds } : {}),
      ...(stemConfig && typeof stemConfig === 'object' && stemConfig.audioCodec ? { audioCodec: stemConfig.audioCodec } : {}),
      ...(stemConfig && typeof stemConfig === 'object' && stemConfig.audioSampleRate ? { audioSampleRate: stemConfig.audioSampleRate } : {}),
      ...(stemConfig && typeof stemConfig === 'object' && stemConfig.audioBitrate ? { audioBitrate: stemConfig.audioBitrate } : {}),
      signal
    });
    exportedStems = stemResult.stems;
  }
  const assetRoot = assertInside(packageRoot, path.join(packageRoot, 'assets'));
  await mkdir(assetRoot, { recursive: true });
  await assertNoSymlinkPath(packageRoot, assetRoot);
  const assetManifest = [];
  const referencedIds = referencedAssetIds(project);
  const assetsById = new Map((project.assets || []).map(asset => [asset.id, asset]));
  const portableProject = structuredClone(project);
  for (const id of referencedIds) {
    const asset = assetsById.get(id);
    if (!asset) { assetManifest.push({ id, included: false, rightsStatus: 'unknown', unresolvedReason: 'Referenced asset record is missing from Canonical Video IR.' }); continue; }
    const entry = { id: asset.id, kind: asset.kind, sourceUri: asset.uri, rightsStatus: asset.rightsStatus || asset.metadata?.rightsStatus || 'unknown', included: false };
    if (asset.kind === 'generated' && !asset.uri) {
      entry.included = true; entry.generated = true;
    } else {
      try {
        const resolved = await resolveAssetFile(sourceProjectDir, asset.uri);
        const bytes = await readFile(resolved), actualSha256 = hashFile(bytes);
        if (asset.sha256 && asset.sha256.toLowerCase() !== actualSha256) throw new Error('Asset SHA-256 does not match the Canonical Video IR.');
        const extension = path.extname(resolved).slice(0, 12).replace(/[^.a-zA-Z0-9]/g, '');
        const targetAsset = await assertNoSymlinkPath(packageRoot, path.join(assetRoot, safeFilename(asset.id) + '-' + actualSha256.slice(0, 8) + extension));
        await writeFile(targetAsset, bytes, { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
        entry.included = true; entry.packagePath = path.relative(packageRoot, targetAsset).split(path.sep).join('/'); entry.sha256 = actualSha256; entry.byteSize = bytes.length;
        const portableAsset = portableProject.assets.find(item => item.id === id);
        if (portableAsset) { portableAsset.uri = entry.packagePath; portableAsset.sha256 = actualSha256; }
      } catch (error) { entry.unresolvedReason = error.message; }
    }
    assetManifest.push(entry);
  }
  const projectCopy = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'project-source.json'));
  const sourceProjectBytes = await readFile(projectFile || path.join(root, 'project.json'));
  await writeFile(projectCopy, sourceProjectBytes);
  const portableProjectPath = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'project-portable.json'));
  const portableProjectBytes = Buffer.from(JSON.stringify(portableProject, null, 2) + '\n');
  await writeFile(portableProjectPath, portableProjectBytes);
  // M1.8: the editorial manifest ships as a project artifact (not only QA
  // evidence), and engine projects created during production are packaged
  // conditionally — exactly the files the caller lists, each verified inside
  // the project workspace and hash-recorded before it enters the package.
  const projectBundleRoot = assertInside(packageRoot, path.join(packageRoot, 'project'));
  await mkdir(projectBundleRoot, { recursive: true });
  const editorialProjectPath = editorialAssembly ? await assertNoSymlinkPath(packageRoot, path.join(projectBundleRoot, 'editorial-assembly.json')) : null;
  if (editorialProjectPath) await writeFile(editorialProjectPath, Buffer.from(JSON.stringify(editorialAssembly, null, 2) + '\n'));
  // M1.8 structured package artifacts: optional FCPXML interchange, derivatives,
  // provenance/source-hashes.json, and evidence/export-verification.json.
  let packagedInterchangePath = null;
  if (editorialInterchangePath) {
    const resolvedInterchange = await realpath(path.resolve(editorialInterchangePath));
    const allowedInterchangeRoots = [await realpath(path.resolve(root)), await realpath(sourceProjectDir)];
    if (!allowedInterchangeRoots.some(allowed => contained(allowed, resolvedInterchange))) throw new Error('Editorial interchange path escapes the project workspace: ' + editorialInterchangePath);
    const xmlBytes = await readFile(resolvedInterchange);
    packagedInterchangePath = await assertNoSymlinkPath(packageRoot, path.join(projectBundleRoot, 'handoff.fcpxml'));
    await writeFile(packagedInterchangePath, xmlBytes);
  }
  const packagedDerivatives = [];
  if (Array.isArray(derivatives) && derivatives.length) {
    const derivRoot = await assertNoSymlinkPath(packageRoot, path.join(assetRoot, 'derivatives'));
    await mkdir(derivRoot, { recursive: true });
    const allowedDerivRoots = [await realpath(path.resolve(root)), await realpath(sourceProjectDir)];
    for (const entry of derivatives) {
      const srcPath = path.resolve(String(entry?.path || entry || ''));
      const realSrc = await realpath(srcPath);
      if (!allowedDerivRoots.some(allowed => contained(allowed, realSrc))) throw new Error('Derivative path escapes the project workspace: ' + srcPath);
      const dBytes = await readFile(realSrc);
      const dName = safeFilename(entry?.id || path.basename(realSrc, path.extname(realSrc))) + path.extname(realSrc).slice(0, 12).replace(/[^.a-zA-Z0-9]/g, '');
      const dDest = await assertNoSymlinkPath(packageRoot, path.join(derivRoot, dName));
      await writeFile(dDest, dBytes);
      packagedDerivatives.push({ path: path.relative(packageRoot, dDest).split(path.sep).join('/'), sha256: hashFile(dBytes), byteSize: dBytes.length });
    }
  }
  const engineProjectRoot = path.join(projectBundleRoot, 'engine-projects');
  const packagedEngineProjects = [];
  if (engineProjects.length) {
    await mkdir(engineProjectRoot, { recursive: true });
    await assertNoSymlinkPath(packageRoot, engineProjectRoot);
    const allowedRoots = [await realpath(path.resolve(root))];
    const usedNames = new Set();
    for (const entry of engineProjects) {
      const engineId = /^[a-z][a-z0-9-]*$/i.test(String(entry?.engine || '')) ? String(entry.engine).toLowerCase() : null;
      if (!engineId) throw new Error('Engine project reference requires a plain engine id such as effectcraft, filmcraft or blender.');
      const sourcePath = path.resolve(String(entry?.path || ''));
      let realSource;
      try { realSource = await realpath(sourcePath); }
      catch { throw new Error('Engine project reference not found: ' + sourcePath); }
      if (!allowedRoots.some(allowed => contained(allowed, realSource))) throw new Error('Engine project reference escapes the project workspace: ' + sourcePath);
      if (!(await stat(realSource)).isFile()) throw new Error('Engine project reference must be a regular file: ' + sourcePath);
      const bytes = await readFile(realSource);
      if (!bytes.length) throw new Error('Engine project reference is empty: ' + sourcePath);
      const extension = path.extname(realSource);
      const stem = engineId + '-' + path.basename(realSource).slice(0, path.basename(realSource).length - extension.length);
      let name = stem + extension, suffix = 2;
      while (usedNames.has(name)) name = stem + '-' + suffix++ + extension;
      usedNames.add(name);
      const target = await assertNoSymlinkPath(packageRoot, path.join(engineProjectRoot, name));
      await writeFile(target, bytes);
      packagedEngineProjects.push({ engine: engineId, sourcePath, packagePath: path.relative(packageRoot, target).split(path.sep).join('/'), sha256: hashFile(bytes), byteSize: bytes.length, ...(entry.sceneId ? { sceneId: String(entry.sceneId) } : {}) });
    }
  }
  const manifestPath = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'asset-manifest.json'));
  await writeFile(manifestPath, JSON.stringify({ projectId: project.project.id, assets: assetManifest }, null, 2) + '\n');
  const evidenceRoot = path.join(packageRoot, 'evidence');
  await mkdir(evidenceRoot, { recursive: true });
  await assertNoSymlinkPath(packageRoot, evidenceRoot);
  const evidenceFiles = [];
  async function saveEvidence(name, value) {
    if (value === null || value === undefined) return null;
    const file = await assertNoSymlinkPath(packageRoot, path.join(evidenceRoot, name));
    const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
    await writeFile(file, bytes);
    evidenceFiles.push(file);
    return file;
  }
  const renderEvidencePath = await saveEvidence('render-manifest.json', renderManifest);
  const qaEvidencePath = await saveEvidence('qa-report.json', renderManifest?.qa || project.qa || null);
  const editorialEvidencePath = await saveEvidence('editorial-assembly.json', editorialAssembly);
  const operationHistoryPath = await saveEvidence('operation-history.json', operationHistory);
  const frameEvidence = Array.isArray(renderManifest?.frameEvidence) ? renderManifest.frameEvidence : [];
  const qaFramesDirectory = path.join(evidenceRoot, 'qa-frames');
  if (frameEvidence.length) {
    await mkdir(qaFramesDirectory, { recursive: true });
    await assertNoSymlinkPath(packageRoot, qaFramesDirectory);
    // Realpath both sides before containment: Windows 8.3 short names
    // (RUNNER~1) and the macOS /var → /private/var symlink otherwise make
    // raw-path comparisons false-reject legitimate render outputs.
    const allowedRoots = [await realpath(path.resolve(root)), await realpath(path.resolve(path.dirname(source)))];
    for (const [index, frame] of frameEvidence.entries()) {
      if (typeof frame?.path !== 'string') continue;
      const sourceFrame = path.resolve(frame.path);
      const realFrame = await realpath(sourceFrame);
      if (!allowedRoots.some(allowed => contained(allowed, realFrame))) throw new Error('Resolved QA frame evidence escapes the render workspace.');
      const frameBytes = await readFile(realFrame);
      if (!frameBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('QA frame evidence is not a PNG: ' + sourceFrame);
      const frameFile = path.join(qaFramesDirectory, 'frame-' + String(index + 1).padStart(3, '0') + '.png');
      await writeFile(frameFile, frameBytes);
      evidenceFiles.push(frameFile);
    }
  }
  const softwareVersions = {
    node: process.version,
    hyperframes: renderManifest?.hyperframesVersion || null,
    ffmpeg: await runMediaCommand('ffmpeg', ['-version'], { signal }).then(result => result.stdout.split(/\r?\n/)[0]).catch(() => null),
    ffprobe: await runMediaCommand('ffprobe', ['-version'], { signal }).then(result => result.stdout.split(/\r?\n/)[0]).catch(() => null)
  };
  const softwareEvidencePath = await saveEvidence('software-versions.json', softwareVersions);
  const exportVerificationPath = await saveEvidence('export-verification.json', {
    schemaVersion: '1.0',
    projectId: project.project.id,
    variants: variants.map(v => ({
      targetId: v.target.id, preset: v.preset ?? null, fit: v.fit, reflowed: Boolean(v.reflowed),
      overlaysApplied: Boolean(v.overlaysApplied ?? (v.overlays?.length > 0)),
      metadataVerification: v.metadataVerification ?? null,
      mediaAnalysisPassed: v.mediaAnalysis?.passed === true
    })),
    stemsVerified: exportedStems.every(stem => stem.verified === true),
    verifiedAt: new Date().toISOString()
  });
  const provenanceDir = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'provenance'));
  await mkdir(provenanceDir, { recursive: true });
  const sourceHashesPath = await assertNoSymlinkPath(packageRoot, path.join(provenanceDir, 'source-hashes.json'));
  const sourceHashesPayload = {
    schemaVersion: '1.0',
    projectId: project.project.id,
    projectRevision: project.project.revision || 1,
    canonicalIrSha256: createHash('sha256').update(JSON.stringify(project)).digest('hex'),
    sourceProjectSha256: hashFile(sourceProjectBytes),
    portableProjectSha256: hashFile(portableProjectBytes),
    assets: Object.fromEntries(assetManifest.filter(a => a.included && a.sha256).map(a => [a.id, a.sha256])),
    engineProjects: Object.fromEntries(packagedEngineProjects.map(ep => [ep.packagePath, ep.sha256])),
    derivatives: Object.fromEntries(packagedDerivatives.map(d => [d.path, d.sha256]))
  };
  await writeFile(sourceHashesPath, JSON.stringify(sourceHashesPayload, null, 2) + '\n');
  // 'approved' is the asset-registry approve-rights vocabulary; a registry
  // approval flow must satisfy delivery acceptance the same as manual clearance.
  const rightsCleared = assetManifest.every(asset => ['cleared', 'user-owned', 'approved'].includes(asset.rightsStatus) || asset.kind === 'generated');
  const assetsPackaged = assetManifest.every(asset => asset.included);
  const projectRevision = project.project.revision || 1;
  const canonicalIrSha256 = createHash('sha256').update(JSON.stringify(project)).digest('hex');
  const renderSourceMatches = renderManifest?.projectIrSha256 === canonicalIrSha256;
  const revisionPresent = renderManifest?.projectRevision !== undefined;
  const revisionMatches = requireCompleteLineage
    ? renderManifest?.projectRevision === projectRevision
    : (!revisionPresent || renderManifest.projectRevision === projectRevision);
  const mediaAnalysisPassed = variants.every(variant => variant.mediaAnalysis?.passed === true);
  const stemsVerified = exportedStems.every(stem => stem.verified === true);
  const lineageCheck = renderManifest
    ? verifyArtifactLineage(renderManifest, {
        expectedProjectId: requireCompleteLineage || renderManifest.projectId !== undefined ? project.project.id : undefined,
        expectedRevision: requireCompleteLineage || revisionPresent ? projectRevision : undefined,
        expectedProjectIrSha256: canonicalIrSha256
      })
    : { passed: false, failures: [{ code: 'ARTIFACT_MISSING', message: 'No render manifest supplied.' }] };
  const metadataPassed = variants.every(variant => variant.metadataVerification?.passed === true);
  const productionAccepted = renderManifest?.productionReady === true && renderManifest?.verified === true && renderSourceMatches && revisionMatches && metadataPassed && rightsCleared && assetsPackaged && mediaAnalysisPassed && stemsVerified;
  const artifactLineage = {
    projectId: project.project.id,
    projectRevision,
    canonicalIrSha256,
    renderManifestProjectId: renderManifest?.projectId ?? null,
    renderManifestRevision: renderManifest?.projectRevision ?? null,
    renderManifestIrSha256: renderManifest?.projectIrSha256 ?? null,
    revisionMatches,
    irHashMatches: renderSourceMatches,
    metadataPassed,
    lineageCheck: (requireCompleteLineage || revisionPresent) ? lineageCheck : { passed: renderSourceMatches, failures: renderSourceMatches ? [] : lineageCheck.failures.filter(f => f.code.includes('IR_HASH')) },
    verified: renderSourceMatches && revisionMatches && metadataPassed
  };
  // Roadmap P3.3: aspect-mismatched targets delivered without a reflowed
  // variant source (renderDeliveryVariants + CLI --reflow) still scale the
  // master to fit with black pad bars; record that honestly per variant.
  const canvas = project.project.canvas && Number.isInteger(project.project.canvas.width) && Number.isInteger(project.project.canvas.height) ? project.project.canvas : null;
  const layoutLimitations = canvas ? variants
    .filter(variant => variant.fit === 'contain' && variant.target.width * canvas.height !== variant.target.height * canvas.width)
    .map(variant => ({ targetId: variant.target.id, kind: 'layout-reflow-pending', reason: 'Delivered by scaling the ' + canvas.width + 'x' + canvas.height + ' master to fit with black pad bars (contain); layout was not reflowed for this aspect ratio (roadmap P3.3).' }))
    : [];
  if (variants.some(variant => variant.reflowed && !variant.overlaysApplied) && deliveryOverlays.length) layoutLimitations.push({ targetId: '(reflowed)', kind: 'overlay-not-applied-on-reflow', reason: 'Reflowed variants were opted out of delivery-step brand logo/overlay compositing.' });
  const receipt = {
    schemaVersion: '1.0', projectId: project.project.id, projectRevision: project.project.revision || 1,
    createdAt: new Date().toISOString(),
    status: productionAccepted ? 'accepted' : 'packaged-awaiting-production-evidence',
    acceptance: { passed: productionAccepted, reason: productionAccepted ? null : !renderManifest?.productionReady ? 'A verified production-ready render manifest is required for acceptance.' : !renderSourceMatches ? 'Render evidence does not match the packaged Canonical Video IR.' : !revisionMatches ? 'Render manifest projectRevision does not match the packaged Canonical Video IR revision.' : !mediaAnalysisPassed ? 'A delivery variant failed final media analysis.' : !rightsCleared ? 'Asset rights must be cleared or user-owned before acceptance.' : !assetsPackaged ? 'Every project asset must be included in the package or generated locally.' : 'Render evidence is incomplete.' },
    variants, thumbnail, stems: exportedStems, artifactLineage,
    captions: captionFiles, captionValidation, sourceProject: { path: projectCopy, sha256: hashFile(sourceProjectBytes), canonicalIrSha256 },
    portableProject: { path: portableProjectPath, sha256: hashFile(portableProjectBytes) },
    projectBundle: { editorialAssembly: editorialProjectPath ? path.relative(packageRoot, editorialProjectPath).split(path.sep).join('/') : null, editorialInterchange: packagedInterchangePath ? path.relative(packageRoot, packagedInterchangePath).split(path.sep).join('/') : null, engineProjects: packagedEngineProjects, derivatives: packagedDerivatives },
    assetManifest: manifestPath, provenance: project.provenance || { sources: [], software: [], decisions: [] },
    provenanceHashes: sourceHashesPath,
    evidence: { renderManifest: renderEvidencePath, qaReport: qaEvidencePath, editorialAssembly: editorialEvidencePath, operationHistory: operationHistoryPath, softwareVersions: softwareEvidencePath, exportVerification: exportVerificationPath, qaFrames: frameEvidence.length ? path.relative(packageRoot, qaFramesDirectory).split(path.sep).join('/') : null },
    renderManifest: renderManifest || null, qaReport: renderManifest?.qa || project.qa || null,
    limitations: [...assetManifest.filter(asset => asset.included === false).map(asset => ({ assetId: asset.id, reason: asset.unresolvedReason || 'Referenced asset could not be packaged.' })), ...layoutLimitations, ...subtitleLimitations]
  };
  const humanReport = [
    '# Delivery report', '',
    `- Project: ${project.project.name} (${project.project.id}), revision ${project.project.revision || 1}`,
    `- Status: ${receipt.status}`,
    `- Acceptance: ${receipt.acceptance.passed ? 'passed' : 'pending'}`,
    `- Canonical IR SHA-256: ${canonicalIrSha256}`,
    `- Variants: ${variants.length}`,
    `- Audio stems: ${exportedStems.length ? exportedStems.map(stem => stem.kind + ':' + path.basename(stem.output)).join(', ') : 'none exported'}`,
    `- Referenced assets packaged: ${assetManifest.filter(asset => asset.included).length}/${assetManifest.length}`,
    `- Engine project references: ${packagedEngineProjects.length ? packagedEngineProjects.map(engineProject => engineProject.engine + ':' + engineProject.packagePath).join(', ') : 'none created'}`,
    `- Captions: ${captionFiles.length ? captionFiles.map(file => path.basename(file)).join(', ') : 'none'}`,
    `- Caption validation: passed (${captionValidation.cueCount} cues; frame bounds, UTF-8 and millisecond timing)`,
    '', 'See `delivery-receipt.json`, `integrity-manifest.json`, and the evidence files for detailed verification.'
  ].join('\n') + '\n';
  const reportPath = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'DELIVERY-REPORT.md'));
  await writeFile(reportPath, humanReport);
  const integrityFiles = [...variants.map(variant => variant.output), thumbnail, ...exportedStems.map(stem => stem.output), ...captionFiles, ...assetManifest.filter(asset => asset.included && asset.packagePath).map(asset => path.join(packageRoot, asset.packagePath)), ...packagedDerivatives.map(d => path.join(packageRoot, d.path)), projectCopy, portableProjectPath, manifestPath, sourceHashesPath, ...(editorialProjectPath ? [editorialProjectPath] : []), ...(packagedInterchangePath ? [packagedInterchangePath] : []), ...packagedEngineProjects.map(engineProject => path.join(packageRoot, engineProject.packagePath)), ...evidenceFiles, reportPath];
  const integrity = { schemaVersion: '1.0', projectId: project.project.id, files: [] };
  for (const file of integrityFiles) {
    const bytes = await readFile(file);
    integrity.files.push({ path: path.relative(packageRoot, file).split(path.sep).join('/'), sha256: hashFile(bytes), byteSize: bytes.length });
  }
  const integrityPath = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'integrity-manifest.json'));
  const integrityBytes = Buffer.from(JSON.stringify(integrity, null, 2) + '\n');
  await writeFile(integrityPath, integrityBytes);
  receipt.integrityManifest = { path: integrityPath, sha256: hashFile(integrityBytes), fileCount: integrity.files.length };
  receipt.packageIntegrityVerification = await verifyDeliveryPackage(packageRoot);
  if (!receipt.packageIntegrityVerification.passed) throw new Error('Delivery package failed integrity verification: ' + JSON.stringify(receipt.packageIntegrityVerification.failures));
  receipt.deliveryReport = reportPath;
  const receiptPath = await assertNoSymlinkPath(packageRoot, path.join(packageRoot, 'delivery-receipt.json'));
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
  return { ...receipt, receiptPath };
}

export async function verifyDeliveryPackage(packageRoot) {
  const root = await realpath(path.resolve(packageRoot));
  const manifestPath = path.join(root, 'integrity-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const failures = [];
  for (const file of manifest.files || []) {
    if (!safeRelativeAssetUri(file.path)) { failures.push({ path: file.path, reason: 'unsafe-path' }); continue; }
    try {
      const target = path.resolve(root, file.path);
      if (!contained(root, target)) throw new Error('path escapes package');
      const resolved = await realpath(target);
      if (!contained(root, resolved)) throw new Error('symlink escapes package');
      const bytes = await readFile(resolved), actual = hashFile(bytes);
      if (actual !== file.sha256 || bytes.length !== file.byteSize) failures.push({ path: file.path, reason: 'integrity-mismatch', expectedSha256: file.sha256, actualSha256: actual });
    } catch (error) { failures.push({ path: file.path, reason: error.message }); }
  }
  return { passed: failures.length === 0 && Array.isArray(manifest.files), checked: manifest.files?.length || 0, failures, manifestPath };
}

// Roadmap M1.8: formal reproducible rebuild comparison between two delivery
// packages. Both packages must pass SHA-256 integrity verification first; then
// deterministic artifacts (captions, portable/source IR, manifests, editorial
// assembly, operation history, engine projects) are compared byte-for-byte,
// while encoded media variants are compared by metadata (encoder thread
// scheduling can vary raw MP4 bytes).
const DETERMINISTIC_DELIVERY_ARTIFACTS = [
  'captions.srt',
  'captions.vtt',
  'project-source.json',
  'project-portable.json',
  'asset-manifest.json',
  'provenance/source-hashes.json',
  'project/editorial-assembly.json',
  'project/handoff.fcpxml',
  'evidence/editorial-assembly.json',
  'evidence/operation-history.json'
];

export async function compareDeliveryPackages(packageDirA, packageDirB) {
  const rootA = await realpath(path.resolve(packageDirA));
  const rootB = await realpath(path.resolve(packageDirB));
  const integrityA = await verifyDeliveryPackage(rootA);
  const integrityB = await verifyDeliveryPackage(rootB);
  const manifestA = JSON.parse(await readFile(path.join(rootA, 'integrity-manifest.json'), 'utf8'));
  const manifestB = JSON.parse(await readFile(path.join(rootB, 'integrity-manifest.json'), 'utf8'));
  const mapA = new Map((manifestA.files || []).map(entry => [entry.path, entry]));
  const mapB = new Map((manifestB.files || []).map(entry => [entry.path, entry]));
  const receiptA = JSON.parse(await readFile(path.join(rootA, 'delivery-receipt.json'), 'utf8'));
  const receiptB = JSON.parse(await readFile(path.join(rootB, 'delivery-receipt.json'), 'utf8'));

  const engineProjectPaths = [...new Set([...mapA.keys(), ...mapB.keys()].filter(p => p.startsWith('project/engine-projects/')))].sort();
  const candidates = [...DETERMINISTIC_DELIVERY_ARTIFACTS, ...engineProjectPaths];

  const deterministicMatches = [];
  const deterministicMismatches = [];
  const missingArtifacts = [];
  for (const relPath of candidates) {
    const a = mapA.get(relPath), b = mapB.get(relPath);
    if (!a && !b) continue;
    if (!a || !b) {
      missingArtifacts.push({ path: relPath, presentInA: Boolean(a), presentInB: Boolean(b) });
      continue;
    }
    if (a.sha256 === b.sha256 && a.byteSize === b.byteSize) deterministicMatches.push(relPath);
    else deterministicMismatches.push({ path: relPath, sha256A: a.sha256, sha256B: b.sha256, bytesA: a.byteSize, bytesB: b.byteSize });
  }

  const variantsA = new Map((receiptA.variants || []).map(v => [v.target?.id, v]));
  const variantsB = new Map((receiptB.variants || []).map(v => [v.target?.id, v]));
  const targetIds = [...new Set([...variantsA.keys(), ...variantsB.keys()])].sort();
  const variantMetadataMatches = [];
  const variantMetadataMismatches = [];
  const mediaByteVariance = [];
  for (const id of targetIds) {
    const a = variantsA.get(id), b = variantsB.get(id);
    if (!a || !b) {
      variantMetadataMismatches.push({ targetId: id, reason: 'target-missing', presentInA: Boolean(a), presentInB: Boolean(b) });
      continue;
    }
    const diffs = [];
    for (const [label, va, vb] of [
      ['width', a.media?.width, b.media?.width],
      ['height', a.media?.height, b.media?.height],
      ['frameRate', a.media?.frameRate, b.media?.frameRate],
      ['videoCodec', a.media?.videoCodec, b.media?.videoCodec],
      ['audioCodec', a.media?.audioCodec, b.media?.audioCodec],
      ['hasAudio', a.media?.hasAudio, b.media?.hasAudio],
      ['audioSampleRate', a.media?.audioSampleRate ?? null, b.media?.audioSampleRate ?? null],
      ['preset', a.preset ?? null, b.preset ?? null],
      ['fit', a.fit ?? null, b.fit ?? null]
    ]) {
      if (va !== vb) diffs.push({ field: label, a: va, b: vb });
    }
    const durA = Number(a.media?.durationSeconds), durB = Number(b.media?.durationSeconds);
    if (!Number.isFinite(durA) || !Number.isFinite(durB) || Math.abs(durA - durB) > 0.05) {
      diffs.push({ field: 'durationSeconds', a: durA, b: durB });
    }
    if (diffs.length) variantMetadataMismatches.push({ targetId: id, diffs });
    else variantMetadataMatches.push(id);
    if (a.bytes !== b.bytes) mediaByteVariance.push({ targetId: id, bytesA: a.bytes, bytesB: b.bytes, note: 'Encoder thread scheduling can vary container bytes without changing decoded metadata.' });
  }

  const reproducible = integrityA.passed && integrityB.passed &&
    deterministicMismatches.length === 0 &&
    missingArtifacts.length === 0 &&
    variantMetadataMismatches.length === 0;
  return {
    reproducible,
    deterministicMatches,
    deterministicMismatches,
    missingArtifacts,
    variantMetadataMatches,
    variantMetadataMismatches,
    mediaByteVariance,
    integrityA: { passed: integrityA.passed, checked: integrityA.checked },
    integrityB: { passed: integrityB.passed, checked: integrityB.checked }
  };
}

export { verifyAndBuildDeliveryReceipt } from './delivery-receipt.mjs';
