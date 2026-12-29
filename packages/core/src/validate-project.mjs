import { validateExtensionNamespace } from './contracts.mjs';

const ENGINE_HINTS = new Set(['effectcraft', 'hyperframes', 'blender', 'threejs', 'ffmpeg', 'pixijs', 'lottie', 'rive', 'remotion', 'auto']);
// Roadmap P3.3: how each delivery target derives its canvas from the render
// master. 'contain' fits with black pad bars, 'cover' fills and crops the
// overflow, 'stretch' fills exactly (may distort).
const DELIVERY_FITS = new Set(['contain', 'cover', 'stretch']);
const LAYER_KINDS = new Set(['text', 'shape', 'image', 'video', 'svg', 'lottie', 'rive', '3d', 'camera', 'light', 'effect', 'audio', 'chart', 'particle', 'composite', 'other']);
const CAMERA_MOVEMENTS = new Set(['static', 'push-in', 'pull-out', 'pan-left', 'pan-right', 'zoom', 'orbit']);
const STEM_KINDS = new Set(['narration', 'music', 'sfx', 'ambience', 'music-and-sfx', 'mix']);
const AUDIO_CODECS = new Set(['aac', 'libmp3lame', 'libopus', 'pcm_s16le']);
const TRACK_KINDS = new Set(['video', 'audio', 'graphics', 'text', 'effect', 'camera', '3d']);
const HEX_COLOR = /^#[0-9a-f]{3,8}$/i;
// project.id and scene.id name filesystem workspaces and render artifacts, so
// they are held to the same charset the adapters' safeId sanitization keeps
// (1-80 characters of [a-zA-Z0-9_-]); anything else could traverse paths.
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const issue = (code, path, message, severity = 'error') => ({ code, path, message, severity });

export function validateProject(project) {
  const issues = [];
  if (!project || typeof project !== 'object' || Array.isArray(project)) return { valid: false, issues: [issue('PROJECT_NOT_OBJECT', '$', 'Project must be a JSON object.')] };
  if (project.schemaVersion !== '1.0.0') issues.push(issue('UNSUPPORTED_SCHEMA_VERSION', '$.schemaVersion', `Expected schemaVersion 1.0.0; received ${String(project.schemaVersion)}.`));
  const p = project.project;
  if (!p || typeof p !== 'object') issues.push(issue('PROJECT_METADATA_MISSING', '$.project', 'Project metadata is required.'));
  else {
    for (const key of ['id', 'name', 'objective']) if (typeof p[key] !== 'string' || !p[key].trim()) issues.push(issue('REQUIRED_FIELD', `$.project.${key}`, `${key} must be a non-empty string.`));
    if (typeof p.id === 'string' && p.id.trim() && !ID_PATTERN.test(p.id)) issues.push(issue('INVALID_PROJECT_ID', '$.project.id', 'project.id must be 1-80 characters of [a-zA-Z0-9_-] so it can safely name project workspaces and render artifacts.'));
    const fr = p.frameRate;
    if (!fr || !Number.isInteger(fr.numerator) || fr.numerator <= 0 || !Number.isInteger(fr.denominator) || fr.denominator <= 0) issues.push(issue('INVALID_FRAME_RATE', '$.project.frameRate', 'Frame rate must use positive integer numerator and denominator values.'));
    const canvas = p.canvas;
    if (!canvas || !Number.isInteger(canvas.width) || canvas.width <= 0 || !Number.isInteger(canvas.height) || canvas.height <= 0) issues.push(issue('INVALID_CANVAS', '$.project.canvas', 'Canvas width and height must be positive integers.'));
    if (!Number.isInteger(p.totalDurationFrames) || p.totalDurationFrames <= 0) issues.push(issue('INVALID_TOTAL_DURATION', '$.project.totalDurationFrames', 'totalDurationFrames must be a positive integer.'));
    if (project.markers !== undefined) validateMarkers(project.markers, '$.markers', p.totalDurationFrames, issues);
  }
  if (project.extensions !== undefined) validateExtensionsMap(project.extensions, '$.extensions', issues);
  if (project.assets !== undefined && !Array.isArray(project.assets)) issues.push(issue('ASSETS_NOT_ARRAY', '$.assets', 'assets must be an array when provided.'));
  else if (Array.isArray(project.assets)) {
    const assetIds = new Set();
    project.assets.forEach((asset, index) => {
      const ap = '$.assets[' + index + ']';
      if (!asset || typeof asset !== 'object' || typeof asset.id !== 'string' || !asset.id.trim()) issues.push(issue('ASSET_ID_REQUIRED', ap + '.id', 'Each asset needs a non-empty id.'));
      else if (assetIds.has(asset.id)) issues.push(issue('DUPLICATE_ASSET_ID', ap + '.id', 'Duplicate asset id: ' + asset.id + '.'));
      else assetIds.add(asset.id);
      if (asset && asset.sha256 !== undefined && !/^[a-f0-9]{64}$/i.test(asset.sha256)) issues.push(issue('INVALID_ASSET_CHECKSUM', ap + '.sha256', 'Asset SHA-256 must contain 64 hexadecimal characters.'));
    });
    const scenesForAssets = Array.isArray(project.scenes) ? project.scenes : [];
    for (const [sceneIndex, scene] of scenesForAssets.entries()) {
      const layers = Array.isArray(scene?.layers) ? scene.layers : [];
      for (const [layerIndex, layer] of layers.entries()) {
        if (layer?.assetId && !assetIds.has(layer.assetId)) issues.push(issue('ASSET_REFERENCE_UNRESOLVED', '$.scenes[' + sceneIndex + '].layers[' + layerIndex + '].assetId', 'Layer references an asset that is not attached to this project: ' + layer.assetId + '.', 'warning'));
      }
    }
  }
  const c = project.creative;
  if (!c || typeof c !== 'object') issues.push(issue('CREATIVE_BRIEF_MISSING', '$.creative', 'Creative brief is required.'));
  else for (const key of ['concept', 'audience', 'message']) if (typeof c[key] !== 'string' || !c[key].trim()) issues.push(issue('REQUIRED_FIELD', `$.creative.${key}`, `${key} must be a non-empty string.`));
  if (!Array.isArray(project.scenes) || project.scenes.length === 0) issues.push(issue('SCENES_REQUIRED', '$.scenes', 'At least one scene is required.'));
  else {
    const sceneIds = new Set(), layerIds = new Set(); let knownSceneFrames = 0, implicitSceneStart = 0;
    project.scenes.forEach((scene, si) => {
      const sp = `$.scenes[${si}]`;
      if (!scene || typeof scene !== 'object') { issues.push(issue('INVALID_SCENE', sp, 'Scene must be an object.')); return; }
      for (const key of ['id', 'name', 'intent']) if (typeof scene[key] !== 'string' || !scene[key].trim()) issues.push(issue('REQUIRED_FIELD', `${sp}.${key}`, `${key} must be a non-empty string.`));
      if (typeof scene.id === 'string' && scene.id.trim() && !ID_PATTERN.test(scene.id)) issues.push(issue('INVALID_SCENE_ID', `${sp}.id`, 'scene.id must be 1-80 characters of [a-zA-Z0-9_-] so it can safely name compositions and render artifacts.'));
      if (scene.id) { if (sceneIds.has(scene.id)) issues.push(issue('DUPLICATE_SCENE_ID', `${sp}.id`, `Duplicate scene id: ${scene.id}.`)); sceneIds.add(scene.id); }
      if (!Number.isInteger(scene.durationFrames) || scene.durationFrames <= 0) issues.push(issue('INVALID_SCENE_DURATION', `${sp}.durationFrames`, 'Scene durationFrames must be a positive integer.'));
      else knownSceneFrames += scene.durationFrames;
      const sceneStart = scene.startFrame === undefined ? implicitSceneStart : scene.startFrame;
      if (!Number.isInteger(sceneStart) || sceneStart < 0) issues.push(issue('INVALID_SCENE_START', `${sp}.startFrame`, 'startFrame must be a non-negative integer.'));
      else if (Number.isInteger(scene.durationFrames) && Number.isInteger(p?.totalDurationFrames) && sceneStart + scene.durationFrames > p.totalDurationFrames) issues.push(issue('SCENE_EXCEEDS_PROJECT_DURATION', sp, 'Scene end frame exceeds totalDurationFrames.'));
      if (Number.isInteger(scene.durationFrames)) implicitSceneStart = Math.max(implicitSceneStart, sceneStart + scene.durationFrames);
      if (scene.camera !== undefined) {
        if (!scene.camera || typeof scene.camera !== 'object' || Array.isArray(scene.camera)) issues.push(issue('INVALID_SCENE_CAMERA', `${sp}.camera`, 'scene.camera must be an object when provided.'));
        else if (scene.camera.movement !== undefined && !CAMERA_MOVEMENTS.has(scene.camera.movement)) issues.push(issue('INVALID_CAMERA_MOVEMENT', `${sp}.camera.movement`, `Unsupported camera movement: ${String(scene.camera.movement)}.`));
      }
      if (scene.markers !== undefined) validateMarkers(scene.markers, `${sp}.markers`, scene.durationFrames, issues);
      if (scene.tracks !== undefined) validateTracks(scene.tracks, `${sp}.tracks`, issues);
      if (scene.transition !== undefined) validateTransition(scene.transition, `${sp}.transition`, scene.durationFrames, issues);
      if (scene.extensions !== undefined) validateExtensionsMap(scene.extensions, `${sp}.extensions`, issues);
      if (!Array.isArray(scene.layers)) issues.push(issue('LAYERS_REQUIRED', `${sp}.layers`, 'Scene layers must be an array.'));
      else scene.layers.forEach((layer, li) => validateLayer(layer, `${sp}.layers[${li}]`, scene.durationFrames, layerIds, issues));
      if (scene.audioCues !== undefined && !Array.isArray(scene.audioCues)) issues.push(issue('INVALID_AUDIO_CUES', `${sp}.audioCues`, 'audioCues must be an array.'));
      else for (const [ai, cue] of (scene.audioCues || []).entries()) validateAudioCue(cue, `${sp}.audioCues[${ai}]`, issues, scene.durationFrames, project.assets || []);
    });
    if (p && Number.isInteger(p.totalDurationFrames) && knownSceneFrames > p.totalDurationFrames) issues.push(issue('SCENES_EXCEED_PROJECT_DURATION', '$.scenes', `Sum of scene durations (${knownSceneFrames}) exceeds totalDurationFrames (${p.totalDurationFrames}).`));
  }
  if (project.audio?.tracks !== undefined && !Array.isArray(project.audio.tracks)) issues.push(issue('INVALID_AUDIO_TRACKS', '$.audio.tracks', 'audio.tracks must be an array.'));
  else for (const [ai, cue] of (project.audio?.tracks || []).entries()) validateAudioCue(cue, `$.audio.tracks[${ai}]`, issues, p?.totalDurationFrames, project.assets || []);
  if (!project.delivery || !Array.isArray(project.delivery.targets) || project.delivery.targets.length === 0) issues.push(issue('DELIVERY_TARGET_REQUIRED', '$.delivery.targets', 'At least one delivery target is required.'));
  else {
    const targetIds = new Set();
    project.delivery.targets.forEach((target, i) => {
      const tp = `$.delivery.targets[${i}]`;
      if (!target || !Number.isInteger(target.width) || target.width <= 0 || !Number.isInteger(target.height) || target.height <= 0) issues.push(issue('INVALID_DELIVERY_DIMENSIONS', tp, 'Delivery target needs positive integer width and height.'));
      const rate = target?.frameRate;
      if (!rate || !Number.isInteger(rate.numerator) || rate.numerator <= 0 || !Number.isInteger(rate.denominator) || rate.denominator <= 0) issues.push(issue('INVALID_DELIVERY_FRAME_RATE', `${tp}.frameRate`, 'Delivery frameRate must use positive integer numerator and denominator values.'));
      // Multi-target packages (roadmap P3.3) write one artifact per target as
      // <projectId>-<targetId>.<ext>, so ids are only required once a project
      // declares more than one target — single-target IRs keep validating as
      // before. Held to the same charset as project.id/scene.id and unique.
      if (project.delivery.targets.length > 1) {
        if (!target || typeof target.id !== 'string' || !target.id.trim()) issues.push(issue('DELIVERY_TARGET_ID_REQUIRED', `${tp}.id`, 'Each delivery target of a multi-target project needs a non-empty id used to name its delivery artifact.'));
        else if (!ID_PATTERN.test(target.id)) issues.push(issue('INVALID_DELIVERY_TARGET_ID', `${tp}.id`, 'delivery target id must be 1-80 characters of [a-zA-Z0-9_-] so it can safely name delivery artifacts.'));
        else if (targetIds.has(target.id)) issues.push(issue('DUPLICATE_DELIVERY_TARGET_ID', `${tp}.id`, 'Duplicate delivery target id: ' + target.id + '.'));
        else targetIds.add(target.id);
      } else if (target && typeof target.id === 'string' && target.id.trim()) targetIds.add(target.id);
      if (target?.fit !== undefined && !DELIVERY_FITS.has(target.fit)) issues.push(issue('INVALID_DELIVERY_FIT', `${tp}.fit`, 'Delivery fit must be one of contain, cover or stretch when provided.'));
      if (target?.preset !== undefined && (typeof target.preset !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(target.preset))) issues.push(issue('INVALID_DELIVERY_PRESET', `${tp}.preset`, 'Delivery preset must be a lowercase kebab-case identifier.'));
      for (const rateField of ['videoBitrate', 'maxrate', 'bufsize', 'audioBitrate']) {
        if (target?.[rateField] !== undefined && (typeof target[rateField] !== 'string' || !/^\d{1,6}[kKmM]$/.test(target[rateField]))) issues.push(issue('INVALID_DELIVERY_BITRATE', `${tp}.${rateField}`, `${rateField} must match <digits>k or <digits>M.`));
      }
      if (target?.audioSampleRate !== undefined && ![44100, 48000, 96000].includes(target.audioSampleRate)) issues.push(issue('INVALID_AUDIO_SAMPLE_RATE', `${tp}.audioSampleRate`, 'audioSampleRate must be 44100, 48000, or 96000.'));
    });
    if (project.delivery.primaryTargetId !== undefined && !targetIds.has(project.delivery.primaryTargetId)) issues.push(issue('INVALID_PRIMARY_TARGET_ID', '$.delivery.primaryTargetId', 'primaryTargetId must reference a declared delivery target id.'));
    if (project.delivery.subtitles !== undefined) {
      const sub = project.delivery.subtitles;
      if (!sub || typeof sub !== 'object' || Array.isArray(sub)) issues.push(issue('INVALID_DELIVERY_SUBTITLES', '$.delivery.subtitles', 'delivery.subtitles must be an object when provided.'));
      else {
        if (sub.language !== undefined && sub.language !== null && (typeof sub.language !== 'string' || !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(sub.language))) issues.push(issue('INVALID_SUBTITLE_LANGUAGE', '$.delivery.subtitles.language', 'subtitles.language must be a valid BCP-47 tag.'));
        if (sub.burnSubtitles !== undefined && typeof sub.burnSubtitles !== 'boolean') issues.push(issue('INVALID_SUBTITLE_BURN', '$.delivery.subtitles.burnSubtitles', 'subtitles.burnSubtitles must be boolean.'));
        if (sub.style !== undefined && sub.style !== null && (typeof sub.style !== 'object' || Array.isArray(sub.style))) issues.push(issue('INVALID_SUBTITLE_STYLE', '$.delivery.subtitles.style', 'subtitles.style must be an object.'));
      }
    }
    if (project.delivery.exportStems !== undefined) {
      const stems = project.delivery.exportStems;
      if (typeof stems !== 'boolean' && (!stems || typeof stems !== 'object' || Array.isArray(stems))) issues.push(issue('INVALID_EXPORT_STEMS', '$.delivery.exportStems', 'delivery.exportStems must be boolean or an options object.'));
      else if (stems && typeof stems === 'object') {
        if (stems.enabled !== undefined && typeof stems.enabled !== 'boolean') issues.push(issue('INVALID_EXPORT_STEMS', '$.delivery.exportStems.enabled', 'exportStems.enabled must be boolean.'));
        if (stems.kinds !== undefined && (!Array.isArray(stems.kinds) || stems.kinds.some(k => !STEM_KINDS.has(k)))) issues.push(issue('INVALID_STEM_KIND', '$.delivery.exportStems.kinds', 'exportStems.kinds must contain supported stem names only.'));
        if (stems.audioCodec !== undefined && !AUDIO_CODECS.has(stems.audioCodec)) issues.push(issue('INVALID_STEM_CODEC', '$.delivery.exportStems.audioCodec', 'exportStems.audioCodec is not in the allowlist.'));
        if (stems.audioSampleRate !== undefined && ![44100, 48000, 96000].includes(stems.audioSampleRate)) issues.push(issue('INVALID_AUDIO_SAMPLE_RATE', '$.delivery.exportStems.audioSampleRate', 'audioSampleRate must be 44100, 48000, or 96000.'));
      }
    }
  }
  const errors = issues.filter(x => x.severity === 'error');
  return { valid: errors.length === 0, issues, summary: { errors: errors.length, warnings: issues.length - errors.length } };
}

function validateLayer(layer, lp, parentDurationFrames, layerIds, issues) {
  if (!layer || typeof layer !== 'object' || Array.isArray(layer)) { issues.push(issue('INVALID_LAYER', lp, 'Layer must be an object.')); return; }
  if (typeof layer.id !== 'string' || !layer.id.trim()) issues.push(issue('REQUIRED_FIELD', `${lp}.id`, 'Layer id must be a non-empty string.'));
  else { if (layerIds.has(layer.id)) issues.push(issue('DUPLICATE_LAYER_ID', `${lp}.id`, `Duplicate layer id: ${layer.id}.`)); layerIds.add(layer.id); }
  if (!LAYER_KINDS.has(layer.kind)) issues.push(issue('UNKNOWN_LAYER_KIND', `${lp}.kind`, `Unsupported layer kind: ${String(layer.kind)}.`));
  if (layer.engineHint && !ENGINE_HINTS.has(layer.engineHint)) issues.push(issue('UNKNOWN_ENGINE_HINT', `${lp}.engineHint`, `Unsupported engine hint: ${layer.engineHint}.`));
  if (layer.startFrame !== undefined && (!Number.isInteger(layer.startFrame) || layer.startFrame < 0)) issues.push(issue('INVALID_LAYER_START', `${lp}.startFrame`, 'startFrame must be a non-negative integer.'));
  if (layer.durationFrames !== undefined && (!Number.isInteger(layer.durationFrames) || layer.durationFrames <= 0)) issues.push(issue('INVALID_LAYER_DURATION', `${lp}.durationFrames`, 'durationFrames must be a positive integer.'));
  const layerStart = layer.startFrame ?? 0, layerDuration = layer.durationFrames ?? parentDurationFrames;
  if (Number.isInteger(layerStart) && layerStart >= 0 && Number.isInteger(layerDuration) && Number.isInteger(parentDurationFrames) && layerStart + layerDuration > parentDurationFrames) issues.push(issue('LAYER_EXCEEDS_SCENE_DURATION', lp, 'Layer end frame exceeds its containing duration.'));
  if (layer.kind === 'text' && (!layer.typography || typeof layer.typography.family !== 'string' || !layer.typography.family.trim() || !(Number(layer.typography.sizePx) > 0))) issues.push(issue('TEXT_TYPOGRAPHY_INCOMPLETE', `${lp}.typography`, 'Text layers need a font family and positive sizePx.', 'warning'));
  if (layer.motion?.keyframes !== undefined) {
    if (!Array.isArray(layer.motion.keyframes)) issues.push(issue('INVALID_MOTION_KEYFRAMES', `${lp}.motion.keyframes`, 'motion.keyframes must be an array.'));
    else layer.motion.keyframes.forEach((kf, ki) => {
      const kp = `${lp}.motion.keyframes[${ki}]`;
      if (!kf || typeof kf !== 'object' || Array.isArray(kf) || !Number.isInteger(kf.frame) || kf.frame < 0) issues.push(issue('INVALID_KEYFRAME_FRAME', kp, 'Keyframe requires a non-negative integer frame.'));
      else if (Number.isInteger(layerDuration) && kf.frame > layerDuration) issues.push(issue('KEYFRAME_OUT_OF_RANGE', `${kp}.frame`, `Keyframe frame ${kf.frame} exceeds layer duration (${layerDuration}).`));
      for (const prop of ['x', 'y', 'scale', 'rotation', 'opacity']) {
        if (kf?.[prop] !== undefined && !Number.isFinite(Number(kf[prop]))) issues.push(issue('INVALID_KEYFRAME_VALUE', `${kp}.${prop}`, `Keyframe ${prop} must be numeric.`));
      }
    });
  }
  if (layer.kind === 'composite' && layer.children !== undefined) {
    if (!Array.isArray(layer.children)) issues.push(issue('INVALID_COMPOSITE_CHILDREN', `${lp}.children`, 'composite layer children must be an array.'));
    else layer.children.forEach((child, ci) => validateLayer(child, `${lp}.children[${ci}]`, Number.isInteger(layerDuration) ? layerDuration : parentDurationFrames, layerIds, issues));
  }
  if (layer.visible !== undefined && typeof layer.visible !== 'boolean') issues.push(issue('INVALID_LAYER_VISIBLE', `${lp}.visible`, 'layer.visible must be boolean when provided.'));
  if (layer.locked !== undefined && typeof layer.locked !== 'boolean') issues.push(issue('INVALID_LAYER_LOCKED', `${lp}.locked`, 'layer.locked must be boolean when provided.'));
  if (layer.trackId !== undefined && (typeof layer.trackId !== 'string' || !layer.trackId.trim())) issues.push(issue('INVALID_TRACK_ID', `${lp}.trackId`, 'layer.trackId must be a non-empty string when provided.'));
  if (layer.effects !== undefined) {
    if (!Array.isArray(layer.effects)) issues.push(issue('INVALID_LAYER_EFFECTS', `${lp}.effects`, 'layer.effects must be an array when provided.'));
    else layer.effects.forEach((fx, fi) => {
      const fp = `${lp}.effects[${fi}]`;
      if (!fx || typeof fx !== 'object' || Array.isArray(fx)) issues.push(issue('INVALID_EFFECT', fp, 'Each effect must be an object.'));
      else if ((typeof fx.name !== 'string' || !fx.name.trim()) && (typeof fx.id !== 'string' || !fx.id.trim())) issues.push(issue('EFFECT_NAME_REQUIRED', fp, 'Each effect requires a non-empty name or id.'));
      else if (fx.enabled !== undefined && typeof fx.enabled !== 'boolean') issues.push(issue('INVALID_EFFECT_ENABLED', `${fp}.enabled`, 'effect.enabled must be boolean when provided.'));
    });
  }
  if (layer.extensions !== undefined) validateExtensionsMap(layer.extensions, `${lp}.extensions`, issues);
}

function validateMarkers(markers, basePath, maxFrames, issues) {
  if (!Array.isArray(markers)) { issues.push(issue('INVALID_MARKERS', basePath, 'markers must be an array.')); return; }
  const seen = new Set();
  markers.forEach((m, i) => {
    const mp = `${basePath}[${i}]`;
    if (!m || typeof m !== 'object' || Array.isArray(m)) { issues.push(issue('INVALID_MARKER', mp, 'Marker must be an object.')); return; }
    if (typeof m.id !== 'string' || !m.id.trim()) issues.push(issue('MARKER_ID_REQUIRED', `${mp}.id`, 'Marker id must be a non-empty string.'));
    else if (seen.has(m.id)) issues.push(issue('DUPLICATE_MARKER_ID', `${mp}.id`, `Duplicate marker id: ${m.id}.`));
    else seen.add(m.id);
    if (!Number.isInteger(m.frame) || m.frame < 0) issues.push(issue('INVALID_MARKER_FRAME', `${mp}.frame`, 'Marker frame must be a non-negative integer.'));
    else if (Number.isInteger(maxFrames) && m.frame > maxFrames) issues.push(issue('MARKER_OUT_OF_RANGE', `${mp}.frame`, `Marker frame ${m.frame} exceeds duration (${maxFrames}).`));
    if (typeof m.label !== 'string' || !m.label.trim()) issues.push(issue('MARKER_LABEL_REQUIRED', `${mp}.label`, 'Marker label must be a non-empty string.'));
    if (m.color !== undefined && (typeof m.color !== 'string' || !HEX_COLOR.test(m.color))) issues.push(issue('INVALID_MARKER_COLOR', `${mp}.color`, 'Marker color must be a hex color string.'));
  });
}

function validateTracks(tracks, basePath, issues) {
  if (!Array.isArray(tracks)) { issues.push(issue('INVALID_TRACKS', basePath, 'tracks must be an array.')); return; }
  const seen = new Set();
  tracks.forEach((t, i) => {
    const tp = `${basePath}[${i}]`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) { issues.push(issue('INVALID_TRACK', tp, 'Track must be an object.')); return; }
    if (typeof t.id !== 'string' || !t.id.trim()) issues.push(issue('TRACK_ID_REQUIRED', `${tp}.id`, 'Track id must be a non-empty string.'));
    else if (seen.has(t.id)) issues.push(issue('DUPLICATE_TRACK_ID', `${tp}.id`, `Duplicate track id: ${t.id}.`));
    else seen.add(t.id);
    if (t.kind !== undefined && !TRACK_KINDS.has(t.kind)) issues.push(issue('INVALID_TRACK_KIND', `${tp}.kind`, `Unsupported track kind: ${String(t.kind)}.`));
    for (const flag of ['muted', 'locked', 'visible']) {
      if (t[flag] !== undefined && typeof t[flag] !== 'boolean') issues.push(issue('INVALID_TRACK_FLAG', `${tp}.${flag}`, `track.${flag} must be boolean.`));
    }
  });
}

function validateTransition(transition, basePath, sceneDurationFrames, issues) {
  if (!transition || typeof transition !== 'object' || Array.isArray(transition)) {
    issues.push(issue('INVALID_TRANSITION', basePath, 'transition must be an object.'));
    return;
  }
  for (const edge of ['in', 'out']) {
    if (transition[edge] === undefined) continue;
    const item = transition[edge];
    const ep = `${basePath}.${edge}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) { issues.push(issue('INVALID_TRANSITION_EDGE', ep, `transition.${edge} must be an object.`)); continue; }
    if (typeof item.type !== 'string' || !item.type.trim()) issues.push(issue('TRANSITION_TYPE_REQUIRED', `${ep}.type`, `transition.${edge}.type must be a non-empty string.`));
    if (!Number.isInteger(item.durationFrames) || item.durationFrames <= 0) issues.push(issue('INVALID_TRANSITION_DURATION', `${ep}.durationFrames`, `transition.${edge}.durationFrames must be a positive integer.`));
    else if (Number.isInteger(sceneDurationFrames) && item.durationFrames > sceneDurationFrames) issues.push(issue('TRANSITION_EXCEEDS_SCENE', `${ep}.durationFrames`, `transition.${edge}.durationFrames exceeds scene duration (${sceneDurationFrames}).`));
  }
}

function validateExtensionsMap(extensions, basePath, issues) {
  if (!extensions || typeof extensions !== 'object' || Array.isArray(extensions)) {
    issues.push(issue('INVALID_EXTENSIONS', basePath, 'extensions must be a plain object keyed by adapter namespace.'));
    return;
  }
  for (const [namespace, payload] of Object.entries(extensions)) {
    const res = validateExtensionNamespace(namespace, payload);
    if (!res.valid) {
      for (const item of res.issues) {
        issues.push(issue(item.code, `${basePath}.${namespace}`, item.message, item.severity));
      }
    }
  }
}

function validateAudioCue(cue, at, issues, durationFrames, assets) {
  if (!cue || typeof cue !== 'object' || typeof cue.assetId !== 'string' || !cue.assetId.trim()) { issues.push(issue('AUDIO_ASSET_REQUIRED', at, 'Audio cue needs an assetId.')); return; }
  const asset = assets.find(item => item?.id === cue.assetId);
  if (!asset || asset.kind !== 'audio') issues.push(issue('AUDIO_ASSET_UNRESOLVED', at + '.assetId', 'Audio cue must reference an audio asset declared in the project.'));
  const start = cue.offsetFrames ?? cue.startFrame ?? 0;
  if (!Number.isInteger(start) || start < 0) issues.push(issue('INVALID_AUDIO_OFFSET', at + '.offsetFrames', 'Audio offset must be a non-negative integer frame count.'));
  if (cue.durationFrames !== undefined && (!Number.isInteger(cue.durationFrames) || cue.durationFrames <= 0 || Number.isInteger(start) && Number.isInteger(durationFrames) && start + cue.durationFrames > durationFrames)) issues.push(issue('INVALID_AUDIO_DURATION', at + '.durationFrames', 'Audio duration must be positive and remain inside its containing timeline.'));
  if (cue.volume !== undefined && (!Number.isFinite(cue.volume) || cue.volume < 0 || cue.volume > 4)) issues.push(issue('INVALID_AUDIO_VOLUME', at + '.volume', 'Audio volume must be between 0 and 4.'));
  for (const field of ['fadeInFrames', 'fadeOutFrames']) if (cue[field] !== undefined && (!Number.isInteger(cue[field]) || cue[field] < 0 || cue.durationFrames !== undefined && cue[field] > cue.durationFrames)) issues.push(issue('INVALID_AUDIO_FADE', at + '.' + field, field + ' must be a non-negative integer no longer than the cue duration.'));
  if (Number.isInteger(cue.durationFrames) && (cue.fadeInFrames || 0) + (cue.fadeOutFrames || 0) > cue.durationFrames) issues.push(issue('AUDIO_FADES_OVERLAP', at, 'fadeInFrames and fadeOutFrames cannot exceed the cue duration when combined.'));
  if (cue.duckAgainstNarration !== undefined && typeof cue.duckAgainstNarration !== 'boolean') issues.push(issue('INVALID_AUDIO_DUCKING', at + '.duckAgainstNarration', 'duckAgainstNarration must be boolean.'));
}
