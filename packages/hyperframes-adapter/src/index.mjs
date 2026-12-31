import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProject, estimateTextFit, checkFontAvailability, projectIrSha256 } from '../../core/src/index.mjs';
import { downsampleEnvelope, envelopeToChartData, validateAudioEnvelope } from '../../ffmpeg/src/audio-reactive.mjs';
import { renderChartSvg } from './charts.mjs';
import {
  MAX_CLONER_2D_COUNT,
  buildFontVariationCss,
  buildMotionPathData,
  computeClonerInstances,
  pathSpecToPolyline,
  renderSplitTextMarkup,
  renderSvgTextMarkup,
  sampleMotionPath,
  sanitizeSvgPathD,
  splitTextIntoUnits
} from './advanced-motion.mjs';
export { buildDesignComponent, buildTitleCardComponent, buildLowerThirdComponent, buildCtaBannerComponent, buildStatCalloutComponent, buildQuoteCardComponent, COMPONENT_LIBRARY } from './components.mjs';
export {
  MAX_CLONER_2D_COUNT,
  buildFontVariationCss,
  buildMotionPathData,
  computeClonerInstances,
  pathSpecToPolyline,
  renderSplitTextMarkup,
  renderSvgTextMarkup,
  sampleMotionPath,
  sanitizeSvgPathD,
  splitTextIntoUnits
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_GSAP = path.resolve(__dirname, '../../../node_modules/gsap/dist/gsap.min.js');
const safeId = value => String(value).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80) || 'layer';
const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const cssString = value => String(value ?? '').replaceAll('\\', '\\\\').replaceAll('"', '\\"').replace(/[\r\n;]/g, ' ');
const safeCssColor = (value, fallback = 'transparent') => {
  const candidate = String(value ?? '').trim();
  if (/^#[0-9a-f]{3,8}$/i.test(candidate)) return candidate;
  if (/^(transparent|black|white|red|green|blue|yellow|orange|purple|gray|grey|silver|navy|teal|maroon)$/i.test(candidate)) return candidate;
  return /^(rgba?|hsla?)\([0-9.% ,+-]+\)$/i.test(candidate) ? candidate : fallback;
};
const seconds = (frames, frameRate) => Number((frames * frameRate.denominator / frameRate.numerator).toFixed(6));
const isExternalUri = value => /^https?:\/\//i.test(value || '');
// renderChartSvg accepts at most 100 points; longer envelopes are reduced
// peak-preservingly (loudest window per bucket) with an explicit warning.
const MAX_CHART_POINTS = 100;

// P3.3 audio-reactive charts: a chart layer may bind its bars to a
// precomputed audio envelope via content.audioEnvelope (an asset id declared
// in project.assets, or the envelope JSON uri directly). Unsupported or
// broken declarations emit explicit compile warnings and skip the layer —
// they are never silently ignored.
async function resolveAudioEnvelopeChartData(reference, layer, { assets, sourceRoot, frameRate }) {
  const warnings = [];
  const value = String(reference).trim();
  if (!value) {
    return { skip: true, warnings: [{ code: 'AUDIO_ENVELOPE_UNSUPPORTED_DECLARATION', message: 'content.audioEnvelope must be a non-empty asset id or envelope JSON uri; chart layer skipped.' }] };
  }
  const asset = assets.get(value);
  const raw = asset ? asset.uri : value;
  if (asset === undefined) {
    warnings.push({ code: 'AUDIO_ENVELOPE_NOT_AN_ASSET', message: 'content.audioEnvelope does not match an asset id in project.assets; resolved directly as a file uri: ' + value });
  }
  if (typeof raw !== 'string' || !raw.trim() || isExternalUri(raw)) {
    return { skip: true, warnings: [...warnings, { code: 'AUDIO_ENVELOPE_UNSUPPORTED_DECLARATION', message: 'content.audioEnvelope must reference a local envelope JSON asset; chart layer skipped.' }] };
  }
  let envelopePath;
  try {
    envelopePath = raw.startsWith('file://') ? fileURLToPath(raw) : path.resolve(sourceRoot, raw);
  } catch {
    return { skip: true, warnings: [...warnings, { code: 'AUDIO_ENVELOPE_UNSUPPORTED_DECLARATION', message: 'content.audioEnvelope is not a resolvable file:// uri: ' + raw }] };
  }
  const relative = path.relative(path.resolve(sourceRoot), envelopePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Audio envelope path escapes approved project root: ' + value);
  let envelopeJson;
  try {
    const info = await stat(envelopePath);
    if (!info.isFile()) throw new Error('not a file');
    envelopeJson = await readFile(envelopePath, 'utf8');
  } catch {
    return { skip: true, warnings: [...warnings, { code: 'AUDIO_ENVELOPE_SOURCE_MISSING', message: 'Audio envelope JSON is not readable at ' + envelopePath + '; chart layer skipped.' }] };
  }
  let envelope;
  try {
    envelope = JSON.parse(envelopeJson);
    validateAudioEnvelope(envelope);
  } catch (error) {
    return { skip: true, warnings: [...warnings, { code: 'AUDIO_ENVELOPE_INVALID', message: 'Audio envelope JSON is not a valid envelope: ' + error.message }] };
  }
  const expectedFps = frameRate.numerator / frameRate.denominator;
  if (Math.abs(Number(envelope.fps) - expectedFps) >= 0.001) {
    warnings.push({ code: 'AUDIO_ENVELOPE_FPS_MISMATCH', envelopeFps: envelope.fps, projectFps: expectedFps, message: 'Audio envelope fps differs from the project frame rate; window frame labels may not align.' });
  }
  let reduced = envelope;
  if (envelope.windows.length > MAX_CHART_POINTS) {
    reduced = downsampleEnvelope(envelope, MAX_CHART_POINTS);
    warnings.push({ code: 'AUDIO_ENVELOPE_DOWNSAMPLED', originalWindows: envelope.windows.length, emittedWindows: reduced.windows.length, message: 'Audio envelope exceeds the chart point cap; reduced peak-preservingly to ' + MAX_CHART_POINTS + ' bars.' });
  }
  if (layer.content?.data !== undefined) {
    warnings.push({ code: 'AUDIO_ENVELOPE_OVERRIDES_STATIC_DATA', message: 'Chart layer declares both content.data and content.audioEnvelope; the audio envelope wins.' });
  }
  const { audioEnvelope: _consumedBinding, ...staticContent } = layer.content;
  return {
    content: { ...staticContent, chartType: layer.content.chartType || 'bar', title: layer.content.title || 'Audio envelope', data: envelopeToChartData(reduced) },
    warnings
  };
}

function cssFor(layer, fontFamily) {
  const style = layer.style || {};
  const x = Number(layer.transform?.x ?? layer.layout?.x ?? 0);
  const y = Number(layer.transform?.y ?? layer.layout?.y ?? 0);
  const width = Number(layer.transform?.width ?? layer.layout?.width ?? 800);
  const height = Number(layer.transform?.height ?? layer.layout?.height ?? 180);
  const styles = [
    'position:absolute', 'box-sizing:border-box',
    'left:' + x + 'px', 'top:' + y + 'px',
    'width:' + width + 'px', 'height:' + height + 'px',
    'opacity:' + Number(style.opacity ?? 1),
    'color:' + safeCssColor(style.color, '#ffffff'),
    'background:' + safeCssColor(style.backgroundColor, 'transparent'),
    'border-radius:' + Math.max(0, Number(style.borderRadius ?? 0)) + 'px',
    'padding:' + Math.max(0, Number(style.padding ?? 0)) + 'px',
    'display:flex', 'align-items:' + (style.verticalAlign === 'middle' ? 'center' : 'flex-start'),
    'justify-content:' + (style.textAlign === 'center' ? 'center' : style.textAlign === 'right' ? 'flex-end' : 'flex-start')
  ];
  const rotation = Number(layer.transform?.rotation ?? 0);
  const scale = Number(layer.transform?.scale ?? 1);
  if (Number.isFinite(rotation) && rotation !== 0) styles.push('transform:rotate(' + rotation + 'deg) scale(' + (Number.isFinite(scale) ? scale : 1) + ')');
  else if (Number.isFinite(scale) && scale !== 1) styles.push('transform:scale(' + scale + ')');
  if (typeof style.border === 'string' && /^\d+(?:\.\d+)?px solid #[0-9a-f]{3,8}$/i.test(style.border.trim())) styles.push('border:' + style.border.trim());
  if (typeof style.boxShadow === 'string' && /^-?[\d.]+px\s+-?[\d.]+px\s+[\d.]+px\s+#[0-9a-f]{3,8}$/i.test(style.boxShadow.trim())) styles.push('box-shadow:' + style.boxShadow.trim());
  if (style.gradient && Array.isArray(style.gradient.colors) && style.gradient.colors.length >= 2) {
    const colors = style.gradient.colors.slice(0, 4).map(color => safeCssColor(color, '#000000'));
    if (style.gradient.type === 'radial') {
      styles.push('background:radial-gradient(circle,' + colors.join(',') + ')');
    } else {
      const angle = Number.isFinite(Number(style.gradient.angle)) ? Number(style.gradient.angle) : 135;
      styles.push('background:linear-gradient(' + angle + 'deg,' + colors.join(',') + ')');
    }
  }
  if (typeof style.clipPath === 'string') {
    const clip = style.clipPath.trim();
    if (/^(inset|circle|ellipse)\([0-9.%px ,a-z-]+\)$/i.test(clip)) styles.push('clip-path:' + clip);
  }
  if (typeof style.filter === 'string') {
    const tokens = style.filter.trim().match(/(?:blur\(\d+(?:\.\d+)?px\)|(?:brightness|contrast|saturate|grayscale)\(\d+(?:\.\d+)?%?\))/gi);
    if (tokens && tokens.join(' ') === style.filter.trim().replace(/\s+/g, ' ')) styles.push('filter:' + tokens.join(' '));
  }
  if (layer.role === 'subtitle') {
    styles.push('background:' + safeCssColor(style.backgroundColor, 'rgba(0,0,0,0.72)'));
    styles.push('padding:' + Math.max(10, Number(style.padding ?? 14)) + 'px');
    styles.push('border-radius:' + Math.max(0, Number(style.borderRadius ?? 8)) + 'px');
  } else if (layer.role === 'lower-third') {
    styles.push('background:' + safeCssColor(style.backgroundColor, 'rgba(15,23,42,0.88)'));
    styles.push('padding:' + Math.max(12, Number(style.padding ?? 18)) + 'px');
    styles.push('border-left:6px solid ' + safeCssColor(style.accentColor, '#38bdf8'));
  }
  if (layer.kind === 'text') {
    const typo = layer.typography || {};
    const primaryFont = cssString(typo.family || fontFamily || 'Arial');
    styles.push('font-family:"' + primaryFont + '", "Segoe UI", Arial, sans-serif');
    styles.push('font-size:' + Number(typo.sizePx || 48) + 'px');
    styles.push('font-weight:' + (typo.weight || 700));
    styles.push('line-height:' + Number(typo.lineHeight || 1.08));
    styles.push('letter-spacing:' + Number(typo.tracking || 0) + 'px');
    styles.push('text-align:' + (typo.alignment || 'left'));
    styles.push('white-space:pre-wrap', 'overflow-wrap:anywhere');
    const variationCss = buildFontVariationCss(typo.variationSettings);
    if (variationCss) styles.push('font-variation-settings:' + variationCss);
  }
  if (['image', 'video'].includes(layer.kind)) styles.push('object-fit:' + (style.objectFit || 'cover'));
  return styles.join(';');
}

function sanitizeKeyframes(keyframes, frameRate, durationFrames) {
  if (!Array.isArray(keyframes) || !keyframes.length) return null;
  const normalized = [];
  for (const kf of keyframes) {
    if (!kf || typeof kf !== 'object' || !Number.isInteger(kf.frame) || kf.frame < 0 || kf.frame > durationFrames) continue;
    const entry = { t: seconds(kf.frame, frameRate) };
    for (const prop of ['x', 'y', 'scale', 'rotation', 'opacity']) {
      if (kf[prop] !== undefined && Number.isFinite(Number(kf[prop]))) entry[prop] = Number(kf[prop]);
    }
    if (typeof kf.easing === 'string') entry.ease = kf.easing;
    normalized.push(entry);
  }
  return normalized.length ? normalized.sort((a, b) => a.t - b.t) : null;
}

function cameraPresetFor(camera) {
  const movement = String(camera?.movement || 'static').toLowerCase();
  if (!['push-in', 'pull-out', 'pan-left', 'pan-right', 'zoom'].includes(movement)) return null;
  return movement;
}

function layerMarkup(layer, scene, index, localStartFrame, globalStartFrame, frameRate, assetUri, placeholder, fontFamily, extraDelayFrames = 0, childrenMarkup = null, warnings = null) {
  const layerId = safeId(scene.id + '-' + layer.id);
  const durationFrames = Number(layer.durationFrames ?? Math.max(1, scene.durationFrames - localStartFrame));
  const motion = layer.motion?.preset || (layer.kind === 'composite' ? 'none' : 'fade');
  const motionExit = ['fade', 'fade-down', 'slide-left', 'slide-right', 'zoom'].includes(layer.motion?.exit) ? layer.motion.exit : '';
  const keyframes = sanitizeKeyframes(layer.motion?.keyframes, frameRate, durationFrames);
  const motionPath = layer.motion?.path ? buildMotionPathData(layer.motion.path, { samples: 24 }) : null;
  const splitSpec = layer.kind === 'text' && !layer.content?.textPath && layer.typography?.splitText?.mode ? layer.typography.splitText : null;
  const splitMode = splitSpec ? splitSpec.mode : '';
  const splitPreset = splitSpec && ['fade', 'fade-up', 'slide-left', 'slide-right', 'zoom', 'rotate'].includes(splitSpec.preset) ? splitSpec.preset : (motion === 'none' ? 'fade-up' : motion);
  const splitStagger = splitSpec ? seconds(Number(splitSpec.staggerFrames ?? 2), frameRate) : 0;
  const splitDur = splitSpec ? seconds(Number(splitSpec.durationFrames ?? 14), frameRate) : 0;
  const splitDelay = splitSpec ? seconds(Number(splitSpec.delayFrames ?? 0), frameRate) : 0;
  const buildAttrs = (startFrame, idOverride = layerId, delayOverride = extraDelayFrames) => ' id="' + idOverride + '" class="clip ms-layer ms-' + esc(layer.kind) + (layer.role ? ' ms-role-' + esc(safeId(layer.role)) : '') + '"' +
    ' data-start="' + seconds(startFrame, frameRate) + '"' +
    ' data-duration="' + seconds(durationFrames, frameRate) + '"' +
    ' data-track-index="' + Number(layer.trackIndex ?? index) + '"' +
    ' data-motion="' + esc(motion) + '"' +
    (motionExit ? ' data-motion-exit="' + esc(motionExit) + '"' : '') +
    (keyframes ? ' data-keyframes="' + esc(JSON.stringify(keyframes)) + '"' : '') +
    (motionPath ? ' data-motion-path="' + esc(JSON.stringify(motionPath)) + '"' + (layer.motion.path.autoRotate ? ' data-motion-path-autorotate="1"' : '') : '') +
    (splitMode ? ' data-split-mode="' + esc(splitMode) + '" data-split-preset="' + esc(splitPreset) + '" data-split-stagger="' + splitStagger + '" data-split-duration="' + splitDur + '" data-split-delay="' + splitDelay + '"' : '') +
    ' data-motion-duration="' + seconds(Number(layer.motion?.durationFrames ?? 20), frameRate) + '"' +
    ' data-motion-delay="' + seconds(Number(layer.motion?.delayFrames ?? 0) + delayOverride, frameRate) + '"' +
    ' data-motion-ease="' + esc(layer.motion?.easing || 'power3.out') + '"';
  const renderInner = (startFrame, idOverride, delayOverride, cssOverride = null) => {
    const style = ' style="' + esc(cssOverride ?? cssFor(layer, fontFamily)) + '"';
    const content = layer.content?.text ?? layer.content ?? layer.text ?? '';
    if (layer.kind === 'composite' && childrenMarkup) {
      const groupStyle = ' style="' + esc((cssOverride ?? cssFor(layer, fontFamily)) + ';display:block;overflow:hidden') + '"';
      return '<div' + buildAttrs(startFrame, idOverride, delayOverride) + groupStyle + '>' + (startFrame === localStartFrame ? childrenMarkup.local.join('\n') : childrenMarkup.global.join('\n')) + '</div>';
    }
    if (layer.kind === 'text') {
      if (layer.content?.textPath) {
        return '<div' + buildAttrs(startFrame, idOverride, delayOverride) + style + '>' + renderSvgTextMarkup(layer, idOverride) + '</div>';
      }
      if (splitSpec) {
        const splitRes = renderSplitTextMarkup(content, splitSpec);
        if (warnings && splitRes.warnings.length && idOverride === layerId) {
          warnings.push(...splitRes.warnings.map(w => ({ sceneId: scene.id, layerId: layer.id, ...w })));
        }
        return '<div' + buildAttrs(startFrame, idOverride, delayOverride) + style + '>' + splitRes.html + '</div>';
      }
      return '<div' + buildAttrs(startFrame, idOverride, delayOverride) + style + '>' + esc(content) + '</div>';
    }
    if (layer.kind === 'svg') {
      const svgStyle = ' style="' + esc((cssOverride ?? cssFor(layer, fontFamily)) + ';display:block') + '"';
      return '<div' + buildAttrs(startFrame, idOverride, delayOverride) + svgStyle + '>' + renderSvgTextMarkup(layer, idOverride) + '</div>';
    }
    if (layer.kind === 'shape') {
      return '<div' + buildAttrs(startFrame, idOverride, delayOverride) + style + ' aria-hidden="true"></div>';
    }
    if (layer.kind === 'image' && assetUri) {
      return '<img' + buildAttrs(startFrame, idOverride, delayOverride) + ' alt="' + esc(layer.content?.alt || '') + '" src="' + esc(assetUri) + '"' + style + ' />';
    }
    if (layer.kind === 'video' && assetUri) {
      return '<video' + buildAttrs(startFrame, idOverride, delayOverride) + ' src="' + esc(assetUri) + '" muted playsinline preload="auto" data-has-audio="false"' + style + '></video>';
    }
    if (layer.kind === 'audio' && assetUri) {
      const volume = Number(layer.volume ?? 1);
      return '<audio' + buildAttrs(startFrame, idOverride, delayOverride) + ' src="' + esc(assetUri) + '" preload="auto" data-volume="' + volume + '"></audio>';
    }
    if (layer.kind === 'chart') {
      const svg = renderChartSvg(layer.content, { color: layer.style?.color || layer.style?.fill });
      const chartStyle = ' style="' + esc((cssOverride ?? cssFor(layer, fontFamily)) + ';display:block') + '"';
      return '<div' + buildAttrs(startFrame, idOverride, delayOverride) + chartStyle + '>' + svg + '</div>';
    }
    if (placeholder) {
      const label = '[ASSET REQUIRED: ' + (layer.assetId || layer.kind) + ']';
      const placeholderStyle = ' style="position:absolute;left:40px;top:40px;padding:24px;background:#7f1d1d;color:#fff;font:700 28px Arial;width:calc(100% - 128px)"';
      const placeholderAttrs = sf => ' id="' + idOverride + '" class="clip ms-layer ms-missing-asset" data-start="' + seconds(sf, frameRate) + '" data-duration="' + seconds(durationFrames, frameRate) + '" data-track-index="' + Number(layer.trackIndex ?? index) + '" data-motion="fade"';
      return '<div' + placeholderAttrs(startFrame) + placeholderStyle + '>' + esc(label) + '</div>';
    }
    return '';
  };

  if (layer.cloner && typeof layer.cloner === 'object') {
    const { instances, truncated } = computeClonerInstances(layer.cloner, { maxCount: MAX_CLONER_2D_COUNT });
    if (truncated && warnings) {
      warnings.push({ sceneId: scene.id, layerId: layer.id, code: 'CLONER_COUNT_CAPPED', requested: layer.cloner.count, maxCount: MAX_CLONER_2D_COUNT });
    }
    const baseCssZero = cssFor({ ...layer, transform: { ...(layer.transform || {}), x: 0, y: 0 }, layout: undefined }, fontFamily);
    const baseX = Number(layer.transform?.x ?? layer.layout?.x ?? 0);
    const baseY = Number(layer.transform?.y ?? layer.layout?.y ?? 0);
    const wrapClones = startFrame => {
      const slots = instances.map(inst => {
        const inner = renderInner(startFrame, layerId + '-c' + inst.index, extraDelayFrames + inst.delayFrames, baseCssZero);
        return '<div class="ms-clone-slot" data-clone-index="' + inst.index + '" style="position:absolute;left:' + inst.x + 'px;top:' + inst.y + 'px;transform:rotate(' + inst.rotation + 'deg) scale(' + inst.scale + ');opacity:' + inst.opacity + '">' + inner + '</div>';
      }).join('\n');
      return '<div id="' + layerId + '-cloner" class="ms-cloner-root" data-cloner-mode="' + esc(layer.cloner.mode || 'linear') + '" data-cloner-count="' + instances.length + '" style="position:absolute;left:' + baseX + 'px;top:' + baseY + 'px">' + slots + '</div>';
    };
    return { local: wrapClones(localStartFrame), global: wrapClones(globalStartFrame + localStartFrame) };
  }

  return {
    local: renderInner(localStartFrame, layerId, extraDelayFrames),
    global: renderInner(globalStartFrame + localStartFrame, layerId, extraDelayFrames)
  };
}

function documentHtml({ compositionId, title, width, height, duration, elements, background = '#101010', assetPrefix = './assets', camera = null }) {
  const cameraMove = cameraPresetFor(camera);
  let camScript = '';
  if (cameraMove) {
    const camFromTo = cameraMove === 'push-in' || cameraMove === 'zoom'
      ? '{scale:1},{scale:1.08,duration:duration,ease:"none",immediateRender:false}'
      : cameraMove === 'pull-out'
        ? '{scale:1.08},{scale:1,duration:duration,ease:"none",immediateRender:false}'
        : cameraMove === 'pan-left'
          ? '{x:24,scale:1.04},{x:-24,scale:1.04,duration:duration,ease:"none",immediateRender:false}'
          : '{x:-24,scale:1.04},{x:24,scale:1.04,duration:duration,ease:"none",immediateRender:false}';
    camScript =
      ' const cam=document.querySelector(".ms-camera");\n' +
      ' if(cam){tl.set(cam,{scale:1,x:0,y:0},0);tl.fromTo(cam,' + camFromTo + ',0);}\n';
  }
  const multiCamScript = elements.some(m => String(m).includes('class="ms-scene-cam"'))
    ? ' document.querySelectorAll(".ms-scene-cam").forEach(function(sc){\n' +
      '   const mode=sc.dataset.cameraMove||"";\n' +
      '   const st=Number(sc.dataset.start||0);\n' +
      '   const dur=Math.max(0.001,Number(sc.dataset.duration||duration));\n' +
      '   if(mode==="push-in"||mode==="zoom")tl.fromTo(sc,{scale:1},{scale:1.08,duration:dur,ease:"none",immediateRender:false},st);\n' +
      '   else if(mode==="pull-out")tl.fromTo(sc,{scale:1.08},{scale:1,duration:dur,ease:"none",immediateRender:false},st);\n' +
      '   else if(mode==="pan-left")tl.fromTo(sc,{x:24,scale:1.04},{x:-24,scale:1.04,duration:dur,ease:"none",immediateRender:false},st);\n' +
      '   else if(mode==="pan-right")tl.fromTo(sc,{x:-24,scale:1.04},{x:24,scale:1.04,duration:dur,ease:"none",immediateRender:false},st);\n' +
      ' });\n'
    : '';
  const script = '<script src="' + esc(assetPrefix) + '/gsap.min.js"></script>\n<script>\n(function(){\n' +
    ' const compositionId=' + JSON.stringify(compositionId) + ';\n' +
    ' const duration=' + Number(duration) + ';\n' +
    ' const tl=gsap.timeline({paused:true});\n' +
    ' const allowed=["none","power1.out","power2.out","power3.out","power4.out","back.out(1.7)","sine.out","sine.inOut","circ.out"];\n' +
    ' document.querySelectorAll(".ms-layer").forEach(function(el){\n' +
    '   const start=Number(el.dataset.start||0)+Number(el.dataset.motionDelay||0);\n' +
    '   const motion=el.dataset.motion||"fade";\n' +
    '   const exit=el.dataset.motionExit||"";\n' +
    '   const clipDuration=Math.max(0.001,Number(el.dataset.duration||duration));\n' +
    '   const mDuration=Math.max(0.001,Number(el.dataset.motionDuration||0.667));\n' +
    '   const requested=el.dataset.motionEase||"power3.out";\n' +
    '   const ease=allowed.includes(requested)?requested:"power3.out";\n' +
    '   if(el.dataset.splitMode){\n' +
    '     const units=el.querySelectorAll(".ms-split-unit");\n' +
    '     const spPreset=el.dataset.splitPreset||"fade-up";\n' +
    '     const spStagger=Math.max(0,Number(el.dataset.splitStagger||0.06));\n' +
    '     const spDur=Math.max(0.05,Number(el.dataset.splitDuration||0.467));\n' +
    '     const spStart=start+Number(el.dataset.splitDelay||0);\n' +
    '     tl.set(el,{opacity:1},spStart);\n' +
    '     if(units.length){\n' +
    '       const fromVars=spPreset==="fade-up"||spPreset==="slide-up"?{opacity:0,y:28}:spPreset==="slide-left"?{opacity:0,x:32}:spPreset==="slide-right"?{opacity:0,x:-32}:spPreset==="zoom"?{opacity:0,scale:0.75}:spPreset==="rotate"?{opacity:0,rotation:-12}:{opacity:0};\n' +
    '       const toVars={opacity:1,x:0,y:0,scale:1,rotation:0,duration:spDur,ease:ease,stagger:spStagger};\n' +
    '       tl.fromTo(units,fromVars,toVars,spStart);\n' +
    '     }\n' +
    '   } else if(el.dataset.keyframes){\n' +
    '     const kfs=JSON.parse(el.dataset.keyframes);\n' +
    '     if(kfs.length){\n' +
    '       const first=kfs[0],init={};\n' +
    '       ["x","y","scale","rotation","opacity"].forEach(function(p){if(first[p]!==undefined)init[p]=first[p];});\n' +
    '       tl.set(el,init,start+first.t);\n' +
    '       for(let i=1;i<kfs.length;i++){\n' +
    '         const prev=kfs[i-1],cur=kfs[i],vars={duration:Math.max(0.001,cur.t-prev.t),ease:allowed.includes(cur.ease)?cur.ease:ease};\n' +
    '         ["x","y","scale","rotation","opacity"].forEach(function(p){if(cur[p]!==undefined)vars[p]=cur[p];});\n' +
    '         tl.to(el,vars,start+prev.t);\n' +
    '       }\n' +
    '     }\n' +
    '   } else if(motion==="none"){tl.set(el,{opacity:1},start);}\n' +
    '   else if(motion==="fade-up"||motion==="slide-up"){tl.fromTo(el,{opacity:0,y:40},{opacity:1,y:0,duration:mDuration,ease},start);}\n' +
    '   else if(motion==="float"){\n' +
    '     const effDuration=Math.max(mDuration,clipDuration);\n' +
    '     const remainingDuration=Math.max(0,effDuration-mDuration);\n' +
    '     const driftDuration=remainingDuration>0?Math.min(1.2,Math.max(0.05,remainingDuration/4)):0;\n' +
    '     const driftIterations=driftDuration>0?Math.max(1,Math.floor(remainingDuration/driftDuration)):0;\n' +
    '     tl.fromTo(el,{opacity:0,y:4},{opacity:1,y:0,duration:mDuration,ease},start);\n' +
    '     if(driftIterations>0){tl.to(el,{y:-18,duration:driftDuration,ease:"sine.inOut",yoyo:true,repeat:driftIterations-1},start+mDuration);}\n' +
    '   }\n' +
    '   else if(motion==="slide-left"){tl.fromTo(el,{opacity:0,x:48},{opacity:1,x:0,duration:mDuration,ease},start);}\n' +
    '   else if(motion==="slide-right"){tl.fromTo(el,{opacity:0,x:-48},{opacity:1,x:0,duration:mDuration,ease},start);}\n' +
    '   else if(motion==="zoom"){tl.fromTo(el,{opacity:0,scale:0.85},{opacity:1,scale:1,duration:mDuration,ease},start);}\n' +
    '   else if(motion==="rotate"){tl.fromTo(el,{opacity:0,rotation:-8},{opacity:1,rotation:0,duration:mDuration,ease},start);}\n' +
    '   else {tl.fromTo(el,{opacity:0},{opacity:1,duration:mDuration,ease},start);}\n' +
    '   if(el.dataset.motionPath){\n' +
    '     const pts=JSON.parse(el.dataset.motionPath);\n' +
    '     const autoRot=el.dataset.motionPathAutorotate==="1";\n' +
    '     if(pts.length>1){\n' +
    '       const p0=pts[0];\n' +
    '       const initP={x:p0.x,y:p0.y};\n' +
    '       if(autoRot&&p0.rotation!==undefined)initP.rotation=p0.rotation;\n' +
    '       tl.set(el,initP,start);\n' +
    '       for(let i=1;i<pts.length;i++){\n' +
    '         const prev=pts[i-1],cur=pts[i];\n' +
    '         const segDur=Math.max(0.001,(cur.t-prev.t)*clipDuration);\n' +
    '         const pVars={x:cur.x,y:cur.y,duration:segDur,ease:"none"};\n' +
    '         if(autoRot&&cur.rotation!==undefined)pVars.rotation=cur.rotation;\n' +
    '         tl.to(el,pVars,start+prev.t*clipDuration);\n' +
    '       }\n' +
    '     }\n' +
    '   }\n' +
    '   if(exit){\n' +
    '     const exitDur=Math.min(mDuration,Math.max(0.05,clipDuration/3));\n' +
    '     const exitStart=Math.max(start,Number(el.dataset.start||0)+clipDuration-exitDur);\n' +
    '     if(exit==="fade-down")tl.to(el,{opacity:0,y:36,duration:exitDur,ease:"power2.in"},exitStart);\n' +
    '     else if(exit==="slide-left")tl.to(el,{opacity:0,x:-48,duration:exitDur,ease:"power2.in"},exitStart);\n' +
    '     else if(exit==="slide-right")tl.to(el,{opacity:0,x:48,duration:exitDur,ease:"power2.in"},exitStart);\n' +
    '     else if(exit==="zoom")tl.to(el,{opacity:0,scale:0.88,duration:exitDur,ease:"power2.in"},exitStart);\n' +
    '     else tl.to(el,{opacity:0,duration:exitDur,ease:"power2.in"},exitStart);\n' +
    '   }\n' +
    ' });\n' +
    camScript +
    multiCamScript +
    ' const endMarker={value:0};\n' +
    ' tl.to(endMarker,{value:1,duration:duration,ease:"none"},0);\n' +
    ' window.__timelines=window.__timelines||{};\n' +
    ' window.__timelines[compositionId]=tl;\n' +
    '})();\n</script>';
  const bodyInner = cameraMove
    ? '<div class="ms-camera" data-camera-move="' + esc(cameraMove) + '" style="position:relative;width:100%;height:100%;transform-origin:center center">\n' + elements.join('\n') + '\n</div>'
    : elements.join('\n');
  return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + esc(title) + '</title>\n' +
    '<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:' + esc(background) + '} [data-composition-id]{position:relative;overflow:hidden;width:' + Number(width) + 'px;height:' + Number(height) + 'px;background:' + esc(background) + '} .ms-layer{will-change:transform,opacity} img,video{display:block}</style>\n</head>\n<body>\n' +
    '<div id="' + esc(compositionId) + '" data-composition-id="' + esc(compositionId) + '" data-start="0" data-duration="' + Number(duration) + '" data-width="' + Number(width) + '" data-height="' + Number(height) + '">\n' +
    bodyInner + '\n</div>\n' + script + '\n</body>\n</html>\n';
}

export async function compileHyperFramesProject(project, options = {}) {
  const validation = validateProject(project);
  if (!validation.valid) throw new Error('Cannot compile invalid Video IR: ' + JSON.stringify(validation.issues));
  const outputDir = path.resolve(options.outputDir || path.join(process.cwd(), 'engines', 'hyperframes'));
  const existingHtml = await readdir(outputDir).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  for (const file of existingHtml) if (file.endsWith('.html') && file !== 'caption-skin.html') await rm(path.join(outputDir, file), { force: true });
  const sourceRoot = path.resolve(options.sourceRoot || process.cwd());
  const requestedScenes = options.sceneIds ? new Set(options.sceneIds) : null;
  const selectedScenes = (project.scenes || []).filter(scene => !requestedScenes || requestedScenes.has(scene.id));
  if (!selectedScenes.length) throw new Error('No scenes selected for HyperFrames compilation.');
  const assets = new Map((project.assets || []).map(asset => [asset.id, asset]));
  const copiedAssets = new Map();
  const warnings = [];
  await mkdir(path.join(outputDir, 'assets'), { recursive: true });
  await mkdir(path.join(outputDir, 'scenes'), { recursive: true });
  const existingScenes = await readdir(path.join(outputDir, 'scenes'));
  for (const file of existingScenes) if (file.endsWith('.html')) await rm(path.join(outputDir, 'scenes', file), { force: true });
  await mkdir(path.join(outputDir, 'snapshots'), { recursive: true });
  await mkdir(path.join(outputDir, 'renders'), { recursive: true });

  async function resolveAsset(assetId) {
    if (!assetId) return null;
    if (copiedAssets.has(assetId)) return copiedAssets.get(assetId);
    const asset = assets.get(assetId);
    if (!asset) {
      warnings.push({ code: 'ASSET_REFERENCE_MISSING', assetId, message: 'Asset reference is not defined in Canonical Video IR.' });
      return null;
    }
    if (/^https?:\/\//i.test(asset.uri || '')) {
      warnings.push({ code: 'EXTERNAL_ASSET', assetId, message: 'External asset URL is not offline-reproducible.' });
      copiedAssets.set(assetId, asset.uri);
      return asset.uri;
    }
    const raw = asset.uri?.startsWith('file://') ? fileURLToPath(asset.uri) : asset.uri;
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const sourcePath = path.resolve(sourceRoot, raw);
    const relative = path.relative(sourceRoot, sourcePath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Asset path escapes approved project root: ' + assetId);
    try {
      const info = await stat(sourcePath);
      if (!info.isFile()) throw new Error('Asset path is not a file: ' + assetId);
    } catch {
      warnings.push({ code: 'ASSET_FILE_MISSING', assetId, message: 'Local asset file is not present: ' + raw });
      return null;
    }
    const extension = path.extname(sourcePath).toLowerCase();
    const destinationName = safeId(assetId) + extension;
    const destination = path.join(outputDir, 'assets', destinationName);
    if (asset.sha256) {
      const actualSha256 = createHash('sha256').update(await readFile(sourcePath)).digest('hex');
      if (actualSha256 !== String(asset.sha256).toLowerCase()) {
        throw new Error('Asset SHA-256 mismatch for ' + assetId + ': expected ' + asset.sha256 + ', got ' + actualSha256 + '.');
      }
    }
    await cp(sourcePath, destination);
    const uri = './assets/' + destinationName;
    copiedAssets.set(assetId, uri);
    return uri;
  }

  const sceneEntries = [], rootMarkup = [];
  let cumulativeFrame = 0;
  const frameRate = project.project.frameRate;
  const displayFont = project.brand?.fonts?.display || project.brand?.fonts?.body || 'Arial';
  async function compileLayer(layer, scene, index, globalStartFrame, extraDelayFrames = 0, offsetX = 0, offsetY = 0) {
    const hintedEngine = layer.engineHint;
    if (hintedEngine && !['auto', 'hyperframes'].includes(hintedEngine)) {
      warnings.push({ code: 'NON_HYPERFRAMES_LAYER', sceneId: scene.id, layerId: layer.id, engine: hintedEngine, message: 'Layer is routed to another engine and is excluded from this HTML renderer.' });
      return null;
    }
    if (!['text', 'shape', 'image', 'video', 'audio', 'chart', 'composite', 'svg'].includes(layer.kind)) {
      warnings.push({ code: 'UNSUPPORTED_LAYER_KIND', sceneId: scene.id, layerId: layer.id, kind: layer.kind, message: 'This layer kind is not yet emitted by the HyperFrames adapter.' });
      return null;
    }
    if (layer.kind === 'svg') {
      const hasStructured = layer.content && typeof layer.content === 'object' && !Array.isArray(layer.content) && (layer.content.svgText || layer.content.text !== undefined);
      if (!hasStructured) {
        warnings.push({ code: 'SVG_RAW_MARKUP_BLOCKED', sceneId: scene.id, layerId: layer.id, message: 'SVG layers require a structured content.svgText or content.text specification; raw markup is blocked.' });
        return null;
      }
    }
    const localStartFrame = Number(layer.startFrame ?? 0);
    if (layer.kind === 'composite') {
      const children = Array.isArray(layer.children) ? layer.children : [];
      const stagger = Number.isInteger(layer.motion?.staggerFrames) && layer.motion.staggerFrames > 0 ? layer.motion.staggerFrames : 0;
      const groupX = offsetX + Number(layer.transform?.x ?? layer.layout?.x ?? 0);
      const groupY = offsetY + Number(layer.transform?.y ?? layer.layout?.y ?? 0);
      const childrenMarkup = { local: [], global: [] };
      for (let ci = 0; ci < children.length; ci += 1) {
        const childOut = await compileLayer(children[ci], scene, ci, globalStartFrame, extraDelayFrames + ci * stagger, groupX, groupY);
        if (childOut) { childrenMarkup.local.push(childOut.local); childrenMarkup.global.push(childOut.global); }
      }
      return layerMarkup(layer, scene, index, localStartFrame, globalStartFrame, frameRate, null, false, displayFont, extraDelayFrames, childrenMarkup, warnings);
    }
    let effectiveLayer = layer;
    if (layer.kind === 'text') {
      const textValue = String(layer.content?.text ?? layer.content ?? layer.text ?? '');
      const typo = layer.typography || {};
      const boxWidth = Number(layer.transform?.width ?? layer.layout?.width ?? 800);
      const boxHeight = Number(layer.transform?.height ?? layer.layout?.height ?? 180);
      let fontSize = Number(typo.sizePx || 48);
      let fit = estimateTextFit({
        text: textValue,
        fontSizePx: fontSize,
        boxWidthPx: boxWidth,
        boxHeightPx: boxHeight,
        lineHeight: Number(typo.lineHeight || 1.08),
        maxLines: Number(typo.maxLines || Infinity)
      });
      if (!fit.fits && typo.fitToBox === true) {
        const minSizePx = Math.max(12, Number(typo.minSizePx || 18));
        while (!fit.fits && fontSize > minSizePx) {
          fontSize = Math.max(minSizePx, fontSize - 2);
          fit = estimateTextFit({
            text: textValue, fontSizePx: fontSize, boxWidthPx: boxWidth, boxHeightPx: boxHeight,
            lineHeight: Number(typo.lineHeight || 1.08), maxLines: Number(typo.maxLines || Infinity)
          });
        }
        effectiveLayer = { ...layer, typography: { ...typo, sizePx: fontSize } };
        warnings.push({ code: 'TEXT_AUTO_FIT_APPLIED', sceneId: scene.id, layerId: layer.id, originalSizePx: Number(typo.sizePx || 48), fittedSizePx: fontSize, fits: fit.fits });
      }
      if (!fit.fits) {
        const warning = { code: 'TEXT_OVERFLOW_ESTIMATED', sceneId: scene.id, layerId: layer.id, fontFamily: typo.family || displayFont, ...fit };
        warnings.push(warning);
        if (options.strictTypography === true) throw new Error('Text overflow estimated for layer ' + layer.id + ' in scene ' + scene.id + '.');
      }
      if (options.checkFonts === true) {
        const fontCheck = checkFontAvailability({ families: [typo.family || displayFont], sampleText: textValue });
        for (const issue of fontCheck.issues) warnings.push({ sceneId: scene.id, layerId: layer.id, ...issue });
      }
      const safePercent = Number(project.project.canvas.safeAreaPercent ?? 5);
      const marginX = project.project.canvas.width * safePercent / 100;
      const marginY = project.project.canvas.height * safePercent / 100;
      const x = offsetX + Number(layer.transform?.x ?? layer.layout?.x ?? 0);
      const y = offsetY + Number(layer.transform?.y ?? layer.layout?.y ?? 0);
      if (x < marginX || y < marginY || x + boxWidth > project.project.canvas.width - marginX || y + boxHeight > project.project.canvas.height - marginY) {
        warnings.push({ code: 'TEXT_OUTSIDE_SAFE_AREA', sceneId: scene.id, layerId: layer.id, safeAreaPercent: safePercent, bounds: { x, y, width: boxWidth, height: boxHeight } });
      }
    }
    if (effectiveLayer.content?.audioEnvelope !== undefined) {
      if (effectiveLayer.kind !== 'chart') {
        warnings.push({ code: 'AUDIO_ENVELOPE_UNSUPPORTED_LAYER', sceneId: scene.id, layerId: effectiveLayer.id, kind: effectiveLayer.kind, message: 'content.audioEnvelope is only supported on chart layers; declaration ignored.' });
      } else {
        const binding = await resolveAudioEnvelopeChartData(effectiveLayer.content.audioEnvelope, effectiveLayer, { assets, sourceRoot, frameRate });
        warnings.push(...binding.warnings.map(warning => ({ sceneId: scene.id, layerId: effectiveLayer.id, ...warning })));
        if (binding.skip) return null;
        effectiveLayer = { ...effectiveLayer, content: binding.content };
      }
    }
    const assetUri = ['image', 'video', 'audio'].includes(effectiveLayer.kind) ? await resolveAsset(effectiveLayer.assetId) : null;
    const needsAsset = ['image', 'video', 'audio'].includes(effectiveLayer.kind) && !assetUri;
    if (needsAsset && options.allowMissingAssetsAsPlaceholders === false) throw new Error('Required media asset is unavailable for layer ' + effectiveLayer.id + ' in scene ' + scene.id + '.');
    return layerMarkup(effectiveLayer, scene, index, localStartFrame, globalStartFrame, frameRate, assetUri, needsAsset, displayFont, extraDelayFrames, null, warnings);
  }

  for (const scene of selectedScenes) {
    const sceneMarkup = [];
    const sceneGlobalMarkup = [];
    for (let index = 0; index < (scene.layers || []).length; index += 1) {
      const markup = await compileLayer(scene.layers[index], scene, index, cumulativeFrame);
      if (!markup) continue;
      sceneMarkup.push(markup.local);
      sceneGlobalMarkup.push(markup.global);
    }
    const sceneDuration = seconds(scene.durationFrames, frameRate);
    const sceneStartSec = seconds(cumulativeFrame, frameRate);
    const sceneId = safeId(scene.id);
    const compositionId = 'scene-' + sceneId;
    if (selectedScenes.length > 1) {
      rootMarkup.push(
        '<div id="slot-' + esc(sceneId) + '" data-composition-id="' + esc(compositionId) +
        '" data-composition-src="./scenes/' + esc(sceneId) + '.html" data-start="' + sceneStartSec +
        '" data-duration="' + sceneDuration + '" data-track-index="0" style="position:absolute;inset:0;width:100%;height:100%"></div>'
      );
    } else {
      rootMarkup.push(...sceneGlobalMarkup);
    }
    const sceneDoc = documentHtml({
      compositionId, title: scene.name, width: project.project.canvas.width, height: project.project.canvas.height,
      duration: sceneDuration, elements: sceneMarkup.map(markup => markup.replaceAll('./assets/', '../assets/')), background: project.brand?.colors?.background || '#101010', assetPrefix: '../assets', camera: scene.camera || null
    });
    await writeFile(path.join(outputDir, 'scenes', sceneId + '.html'), sceneDoc, 'utf8');
    sceneEntries.push({ id: scene.id, name: scene.name, compositionId, durationFrames: scene.durationFrames, startFrame: cumulativeFrame, html: 'scenes/' + sceneId + '.html' });
    cumulativeFrame += scene.durationFrames;
  }

  await cp(DEFAULT_GSAP, path.join(outputDir, 'assets', 'gsap.min.js'));
  const rootDuration = seconds(cumulativeFrame, frameRate);
  const rootCompositionId = 'motion-studio-root';
  const rootCamera = selectedScenes.length === 1 ? (selectedScenes[0].camera || null) : null;
  const rootDoc = documentHtml({
    compositionId: rootCompositionId, title: project.project.name, width: project.project.canvas.width, height: project.project.canvas.height,
    duration: rootDuration, elements: rootMarkup, background: project.brand?.colors?.background || '#101010', camera: rootCamera
  });
  await writeFile(path.join(outputDir, 'index.html'), rootDoc, 'utf8');
  const irHash = projectIrSha256(project);
  const compileFingerprint = createHash('sha256').update(JSON.stringify({
    irHash,
    sceneIds: selectedScenes.map(scene => scene.id),
    strictTypography: options.strictTypography === true,
    allowMissingAssetsAsPlaceholders: options.allowMissingAssetsAsPlaceholders !== false
  })).digest('hex');
  const manifest = {
    schemaVersion: '1.0.0',
    compiler: 'motion-studio-hyperframes-adapter',
    projectId: project.project.id,
    projectRevision: project.project.revision || 1,
    projectIrSha256: irHash,
    compileFingerprint,
    rootCompositionId,
    frameRate,
    canvas: project.project.canvas,
    totalDurationFrames: cumulativeFrame,
    durationSeconds: rootDuration,
    entrypoint: 'index.html',
    scenes: sceneEntries,
    workerPolicy: { defaultWorkers: 1 },
    warnings
  };
  await writeFile(path.join(outputDir, 'render-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { outputDir, manifest, warnings };
}

// Phase 3 Task 3.1: adapter-sdk 5-method lifecycle facade preserving all existing exports.
export async function createHyperFramesAdapter({ renderFn = null } = {}) {
  const [{ BUILTIN_ADAPTER_MANIFESTS, defineAdapter }] = await Promise.all([
    import('../../adapter-sdk/src/index.mjs')
  ]);
  const manifest = BUILTIN_ADAPTER_MANIFESTS.find(item => item.id === 'motion.hyperframes');
  let activeController = null;
  return defineAdapter(manifest, {
    validate(project) {
      return validateProject(project);
    },
    async prepare(project, options = {}) {
      const validation = validateProject(project);
      if (!validation.valid) return { ready: false, validation };
      return { ready: true, outputDir: options.engineRoot || null };
    },
    async render(project, options = {}) {
      activeController = new AbortController();
      const signal = options.signal || activeController.signal;
      const fn = renderFn || (await import('../../render-manager/src/index.mjs')).renderHyperFramesProject;
      try {
        return await fn(project, { ...options, signal });
      } finally {
        activeController = null;
      }
    },
    cancel(reason = 'Cancelled') {
      activeController?.abort(new Error(reason));
      return { cancelled: true };
    },
    dispose() {
      activeController = null;
      return { disposed: true };
    }
  });
}
