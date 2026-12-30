import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProject, computeClonerInstances } from '../../core/src/index.mjs';
import { inspectMedia, probeMedia } from '../../ffmpeg/src/index.mjs';
import { resolveHyperFramesCli } from '../../render-manager/src/index.mjs';
import {
  FINISHING_PRESETS,
  buildPostProcessShader,
  getObjectShaderPreset,
  validateDepthOfField,
  validateFinishingChain,
  validatePbrMaterial
} from './finishing.mjs';
export {
  FINISHING_PRESETS,
  buildPostProcessShader,
  getObjectShaderPreset,
  validateDepthOfField,
  validateFinishingChain,
  validatePbrMaterial,
  computeClonerInstances
};

const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRIMITIVES = new Set(['box', 'sphere', 'icosahedron', 'cylinder', 'cone', 'torus', 'plane']);
const HEX = /^#[\da-f]{6}$/i;
const MODEL_EXTENSIONS = /\.(glb|gltf)$/i;
// Alpha sequences snapshot one frame per HyperFrames invocation; the cap keeps
// the runtime bounded on low-power hosts.
const MAX_ALPHA_SEQUENCE_FRAMES = 600;

function inside(root, target, label) {
  const resolvedRoot = path.resolve(root), resolvedTarget = path.resolve(target);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(label + ' must be a child path inside the project workspace.');
  return resolvedTarget;
}

function resolveModelAsset(sourceRoot, asset, layerId) {
  const uri = typeof asset?.uri === 'string' ? asset.uri : '';
  if (!MODEL_EXTENSIONS.test(uri)) throw new Error('Three.js model import supports .glb and .gltf assets only; asset ' + asset.id + ' points at ' + (uri || '(no uri)') + '.');
  const resolvedRoot = path.resolve(sourceRoot);
  const candidate = path.resolve(resolvedRoot, uri);
  const relative = path.relative(resolvedRoot, candidate);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Layer ' + layerId + ' model asset ' + asset.id + ' must stay inside the project workspace.');
  return candidate;
}

// M1.6: custom GLSL shaders. The GLSL source travels inside the base64 spec
// (no script injection surface) and compiles in EffectCraft... in Three.js's
// WebGL program; structural validation fails closed before any render so a
// broken shader never ships as a black frame.
const MAX_GLSL_LENGTH = 64 * 1024;

function validateShader(shader, layerId) {
  if (!shader || typeof shader !== 'object') throw new Error('Layer ' + layerId + ' shader must be an object with vertex and fragment GLSL sources.');
  for (const stage of ['vertex', 'fragment']) {
    const source = shader[stage];
    if (typeof source !== 'string' || !source.trim()) throw new Error('Layer ' + layerId + ' shader needs a non-empty ' + stage + ' GLSL source.');
    if (source.length > MAX_GLSL_LENGTH) throw new Error('Layer ' + layerId + ' ' + stage + ' GLSL exceeds ' + MAX_GLSL_LENGTH + ' characters.');
    if (source.includes('\0')) throw new Error('Layer ' + layerId + ' ' + stage + ' GLSL contains a null byte.');
    if (!/void\s+main\s*\(/.test(source)) throw new Error('Layer ' + layerId + ' ' + stage + ' GLSL has no void main() entry point.');
    if (/#\s*include\b/.test(source)) throw new Error('Layer ' + layerId + ' ' + stage + ' GLSL must not use #include directives.');
    const opens = (source.match(/\{/g) || []).length, closes = (source.match(/\}/g) || []).length;
    if (opens !== closes) throw new Error('Layer ' + layerId + ' ' + stage + ' GLSL braces are unbalanced (' + opens + ' open, ' + closes + ' close).');
  }
  const uniforms = {};
  if (shader.uniforms !== undefined) {
    if (!shader.uniforms || typeof shader.uniforms !== 'object' || Array.isArray(shader.uniforms)) throw new Error('Layer ' + layerId + ' shader uniforms must be an object of scalar or vector values.');
    for (const [name, value] of Object.entries(shader.uniforms)) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw new Error('Layer ' + layerId + ' uniform name "' + name + '" is not a valid GLSL identifier.');
      if (typeof value === 'number' && Number.isFinite(value)) uniforms[name] = value;
      else if (Array.isArray(value) && value.every(item => typeof item === 'number' && Number.isFinite(item)) && value.length >= 2 && value.length <= 4) uniforms[name] = value;
      else if (typeof value === 'string' && HEX.test(value)) uniforms[name] = value;
      else throw new Error('Layer ' + layerId + ' uniform "' + name + '" must be a finite number, a 2-4 number array, or a #RRGGBB color.');
    }
  }
  return { vertex: shader.vertex, fragment: shader.fragment, uniforms, ...(shader.transparent === true ? { transparent: true } : {}) };
}

// M1.6: deterministic particle systems. The point cloud is generated from a
// seeded PRNG so identical IR always renders identical frames.
function validateParticles(particles, layerId) {
  if (!particles || typeof particles !== 'object') throw new Error('Layer ' + layerId + ' particles must be an object.');
  const count = Number(particles.count);
  if (!Number.isInteger(count) || count < 1 || count > 100_000) throw new Error('Layer ' + layerId + ' particles.count must be an integer between 1 and 100000.');
  const spread = Number(particles.spread);
  if (!Number.isFinite(spread) || spread <= 0 || spread > 10000) throw new Error('Layer ' + layerId + ' particles.spread must be a positive number (comp pixels).');
  const size = Number(particles.size ?? 4);
  if (!Number.isFinite(size) || size <= 0 || size > 100) throw new Error('Layer ' + layerId + ' particles.size must be a positive number (pixels).');
  const color = particles.color ?? '#ffffff';
  if (!HEX.test(color)) throw new Error('Layer ' + layerId + ' particles.color must be #RRGGBB.');
  const seed = Number.isInteger(particles.seed) ? particles.seed : 0x4d53;
  const speed = Number.isFinite(Number(particles.speed)) ? Number(particles.speed) : 0;
  if (speed < 0 || speed > 10) throw new Error('Layer ' + layerId + ' particles.speed must be between 0 and 10.');
  return { count, spread, size, color, seed, speed };
}

// mulberry32: tiny deterministic PRNG so particle clouds reproduce exactly.
function seededPoints(count, spread, seed) {
  let state = seed >>> 0;
  const next = () => {
    state = state + 0x6D2B79F5 >>> 0;
    let t = state;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  const points = [];
  for (let index = 0; index < count; index += 1) {
    points.push([(next() - 0.5) * spread, (next() - 0.5) * spread, (next() - 0.5) * spread / 2]);
  }
  return points;
}

function vector(value, fallback, field) {
  const input = value ?? fallback;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(field + ' must be a numeric x/y/z vector.');
  const result = {};
  for (const axis of ['x', 'y', 'z']) {
    const number = Number(input[axis] ?? 0);
    if (!Number.isFinite(number) || Math.abs(number) > 100000) throw new Error(field + '.' + axis + ' must be finite and within the supported range.');
    result[axis] = number;
  }
  return result;
}

function sceneSpec(project, scene, sourceRoot) {
  if (!scene || !Array.isArray(scene.layers) || scene.layers.length === 0) throw new Error('Three.js scene must contain at least one authored layer.');
  const durationFrames = scene.durationFrames;
  if (!Number.isInteger(durationFrames) || durationFrames < 1) throw new Error('Three.js scene duration must be a positive integer frame count.');
  const alpha = scene?.production?.alpha === true;
  const objects = [];
  let camera = scene.camera || {};
  for (const layer of scene.layers) {
    if (layer.kind === 'camera') {
      camera = layer.content || layer.camera || camera;
      continue;
    }
    if (layer.kind !== '3d') throw new Error('Three.js adapter does not support layer kind ' + layer.kind + '; route mixed 2D content through its own engine and editorial assembly.');
    const content = layer.content && typeof layer.content === 'object' && !Array.isArray(layer.content) ? layer.content : {};
    const keyframes = content.keyframes || [];
    if (!Array.isArray(keyframes)) throw new Error('Layer ' + layer.id + ' keyframes must be an array.');
    let previousFrame = -1;
    const frames = keyframes.map((keyframe, index) => {
      if (!Number.isInteger(keyframe.frame) || keyframe.frame < 0 || keyframe.frame >= durationFrames || keyframe.frame <= previousFrame) throw new Error('Layer ' + layer.id + ' keyframe ' + index + ' must use a unique, ascending frame inside the scene.');
      previousFrame = keyframe.frame;
      return {
        frame: keyframe.frame,
        position: keyframe.position === undefined ? null : vector(keyframe.position, {}, 'keyframe.position'),
        rotation: keyframe.rotation === undefined ? null : vector(keyframe.rotation, {}, 'keyframe.rotation'),
        scale: keyframe.scale === undefined ? null : vector(keyframe.scale, {}, 'keyframe.scale')
      };
    });
    if (layer.assetId) {
      // GLB/GLTF model import (roadmap Three.js extensions): the asset must
      // exist in the IR and resolve to a real model file inside the project
      // workspace at compile time — placeholder geometry is never substituted.
      const asset = (Array.isArray(project.assets) ? project.assets : []).find(item => item?.id === layer.assetId);
      if (!asset) throw new Error('Layer ' + layer.id + ' references model asset ' + layer.assetId + ', which is missing from the Canonical Video IR.');
      const modelFile = resolveModelAsset(sourceRoot, asset, layer.id);
      objects.push({
        id: layer.id,
        model: { assetId: asset.id, source: modelFile, format: MODEL_EXTENSIONS.exec(asset.uri)[1].toLowerCase() },
        position: vector(content.position ?? layer.transform, { x: 0, y: 0, z: 0 }, 'layer.position'),
        rotation: vector(content.rotation, { x: 0, y: 0, z: 0 }, 'layer.rotation'),
        scale: vector(content.scale, { x: 1, y: 1, z: 1 }, 'layer.scale'),
        frames
      });
      continue;
    }
    const primitive = content.primitive;
    if (!PRIMITIVES.has(primitive)) throw new Error('Layer ' + layer.id + ' needs a supported explicit Three.js primitive or a .glb/.gltf model asset.');
    const fallbackColor = layer.style?.color || project.brand?.colors?.accent || '#ffffff';
    const pbr = validatePbrMaterial(content.material, layer.id, fallbackColor);
    const shaderInput = content.shader ?? (content.shaderPreset ? getObjectShaderPreset(content.shaderPreset, content.shaderParams) : undefined);
    const clonerInput = content.cloner || layer.cloner;
    const cloner = clonerInput ? { ...clonerInput, instances: computeClonerInstances(clonerInput, { maxCount: 500 }).instances } : undefined;
    objects.push({
      id: layer.id,
      primitive,
      color: pbr.color,
      material: pbr,
      ...(shaderInput ? { shader: validateShader(shaderInput, layer.id) } : {}),
      ...(content.particles ? { particles: validateParticles(content.particles, layer.id) } : {}),
      ...(cloner ? { cloner } : {}),
      position: vector(content.position ?? layer.transform, { x: 0, y: 0, z: 0 }, 'layer.position'),
      rotation: vector(content.rotation, { x: 0, y: 0, z: 0 }, 'layer.rotation'),
      scale: vector(content.scale, { x: 1, y: 1, z: 1 }, 'layer.scale'),
      frames
    });
  }
  if (!objects.length) throw new Error('Three.js scene has no supported 3D objects.');
  const position = vector(camera.position, { x: 0, y: 0, z: 6 }, 'camera.position');
  const lookAt = vector(camera.lookAt, { x: 0, y: 0, z: 0 }, 'camera.lookAt');
  const fov = Number(camera.fov ?? 45);
  if (!Number.isFinite(fov) || fov < 10 || fov > 120) throw new Error('Camera fov must be between 10 and 120 degrees.');
  const depthOfField = validateDepthOfField(camera.depthOfField, null);
  const finishing = validateFinishingChain(scene?.production?.finishing);
  const postProcess = (finishing.some(f => f.enabled) || depthOfField?.enabled)
    ? buildPostProcessShader(finishing, depthOfField)
    : null;
  if (alpha && durationFrames > MAX_ALPHA_SEQUENCE_FRAMES) throw new Error('Alpha PNG-sequence output supports scenes up to ' + MAX_ALPHA_SEQUENCE_FRAMES + ' frames (scene ' + scene.id + ' declares ' + durationFrames + ').');
  return {
    projectId: project.project.id,
    projectRevision: project.project.revision || 1,
    sceneId: scene.id,
    sceneName: scene.name || scene.id,
    width: project.project.canvas.width,
    height: project.project.canvas.height,
    frameRate: project.project.frameRate,
    durationFrames,
    alpha,
    background: project.brand?.colors?.background || '#101010',
    camera: { position, lookAt, fov, ...(depthOfField ? { depthOfField } : {}) },
    finishing,
    ...(postProcess ? { postProcess } : {}),
    objects
  };
}

function htmlFor(spec) {
  const safeId = String(spec.sceneId).replace(/[^a-zA-Z0-9_-]/g, '-');
  const compositionId = 'threejs-' + safeId;
  const encodedSpec = Buffer.from(JSON.stringify(spec), 'utf8').toString('base64');
  const duration = spec.durationFrames * spec.frameRate.denominator / spec.frameRate.numerator;
  if (!HEX.test(spec.background)) throw new Error('Three.js scene background must be a #RRGGBB color.');
  const hasModels = spec.objects.some(item => item.model);
  // Alpha output composites over nothing: the renderer clears to transparent
  // and the scene carries no background color.
  const alpha = spec.alpha === true;
  const backgroundCss = alpha ? 'transparent' : spec.background;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${spec.sceneName.replace(/[&<>"']/g, '')}</title>
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:${backgroundCss}} [data-composition-id]{position:relative;overflow:hidden;width:${spec.width}px;height:${spec.height}px;transform-origin:50% 50%;background:${backgroundCss}} canvas{display:block;width:100%;height:100%}</style>
<script type="importmap">{"imports":{"three":"./assets/three.module.js"}}</script>
<script src="./assets/gsap.min.js"></script></head><body>
<div id="${compositionId}" data-composition-id="${compositionId}" data-start="0" data-duration="${duration}" data-width="${spec.width}" data-height="${spec.height}"><canvas id="render"></canvas></div>
<script type="module">
import * as THREE from 'three';
${hasModels ? "import { GLTFLoader } from './assets/GLTFLoader.js';" : ''}
const spec=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('${encodedSpec}'),c=>c.charCodeAt(0))));
const compositionId=${JSON.stringify(compositionId)};
const canvas=document.getElementById('render');
const renderer=new THREE.WebGLRenderer({canvas,antialias:false,alpha:${alpha},powerPreference:'low-power'});
renderer.setPixelRatio(1);renderer.setSize(spec.width,spec.height,false);renderer.setClearColor(0x000000,${alpha ? '0' : '1'});
const scene=new THREE.Scene();${alpha ? '' : 'scene.background=new THREE.Color(spec.background);'}
const camera=new THREE.PerspectiveCamera(spec.camera.fov,spec.width/spec.height,0.1,10000);
camera.position.set(spec.camera.position.x,spec.camera.position.y,spec.camera.position.z);camera.lookAt(spec.camera.lookAt.x,spec.camera.lookAt.y,spec.camera.lookAt.z);
scene.add(new THREE.AmbientLight(0xffffff,1.6));
const keyLight=new THREE.DirectionalLight(0xffffff,2.2);keyLight.position.set(-3,5,7);scene.add(keyLight);
function geometry(primitive){switch(primitive){case'box':return new THREE.BoxGeometry(1,1,1);case'sphere':return new THREE.SphereGeometry(.5,32,24);case'icosahedron':return new THREE.IcosahedronGeometry(.62,1);case'cylinder':return new THREE.CylinderGeometry(.5,.5,1,32);case'cone':return new THREE.ConeGeometry(.55,1,32);case'torus':return new THREE.TorusGeometry(.48,.18,16,48);case'plane':return new THREE.PlaneGeometry(1,1);default:throw new Error('Unsupported primitive');}}
function mulberry32(seed){let state=seed>>>0;return function(){state=state+0x6D2B79F5>>>0;let t=state;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return((t^t>>>14)>>>0)/4294967296;};}
function makeParticles(item){const p=item.particles;const rng=mulberry32(p.seed);const positions=new Float32Array(p.count*3);for(let i=0;i<p.count;i++){positions[i*3]=(rng()-0.5)*p.spread;positions[i*3+1]=(rng()-0.5)*p.spread;positions[i*3+2]=(rng()-0.5)*p.spread/2;}const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(positions,3));const m=new THREE.PointsMaterial({size:p.size,color:new THREE.Color(p.color)});return new THREE.Points(g,m);}
function makeShaderMaterial(shader){const uniforms={};for(const name of Object.keys(shader.uniforms||{})){const v=shader.uniforms[name];uniforms[name]={value:Array.isArray(v)?(v.length===2?new THREE.Vector2(v[0],v[1]):v.length===3?new THREE.Vector3(v[0],v[1],v[2]):new THREE.Vector4(v[0],v[1],v[2],v[3])):(typeof v==='string'?new THREE.Color(v):v)};}return new THREE.ShaderMaterial({vertexShader:shader.vertex,fragmentShader:shader.fragment,uniforms,transparent:Boolean(shader.transparent)});}
function makePbrMaterial(item){const m=item.material||{color:item.color,metalness:.15,roughness:.55};const needsPhysical=m.clearcoat!==undefined||m.transmission!==undefined||m.ior!==undefined||m.thickness!==undefined;const params={color:m.color,metalness:m.metalness,roughness:m.roughness,wireframe:Boolean(m.wireframe)};if(m.emissive){params.emissive=new THREE.Color(m.emissive);params.emissiveIntensity=m.emissiveIntensity??1;}if(m.opacity!==undefined&&m.opacity<1){params.opacity=m.opacity;params.transparent=true;}if(needsPhysical){if(m.clearcoat!==undefined)params.clearcoat=m.clearcoat;if(m.clearcoatRoughness!==undefined)params.clearcoatRoughness=m.clearcoatRoughness;if(m.transmission!==undefined)params.transmission=m.transmission;if(m.ior!==undefined)params.ior=m.ior;if(m.thickness!==undefined)params.thickness=m.thickness;return new THREE.MeshPhysicalMaterial(params);}return new THREE.MeshStandardMaterial(params);}
const pfps=spec.frameRate.numerator/spec.frameRate.denominator;
const instances=[];
const timeUniforms=[];
for(const item of spec.objects){
  let object;
  if(item.model){object=new THREE.Group();object.name=item.id;}
  else if(item.particles){object=makeParticles(item);object.name=item.id;}
  else{
    const geo=geometry(item.primitive);
    const material=item.shader?makeShaderMaterial(item.shader):makePbrMaterial(item);
    if(material.uniforms&&material.uniforms.uTime)timeUniforms.push(material.uniforms.uTime);
    if(item.cloner&&Array.isArray(item.cloner.instances)&&item.cloner.instances.length){
      object=new THREE.Group();object.name=item.id;
      for(const inst of item.cloner.instances){
        const clone=new THREE.Mesh(geo,material);
        clone.position.set(inst.x,inst.y,inst.z||0);
        clone.rotation.z=inst.rotation*Math.PI/180;
        clone.scale.setScalar(inst.scale);
        object.add(clone);
      }
    } else {
      object=new THREE.Mesh(geo,material);object.name=item.id;
    }
  }
  scene.add(object);instances.push({spec:item,object});
}
let postTarget=null,postScene=null,postCamera=null,postMaterial=null;
if(spec.postProcess){
  postTarget=new THREE.WebGLRenderTarget(spec.width,spec.height,{depthBuffer:true});
  postTarget.depthTexture=new THREE.DepthTexture(spec.width,spec.height);
  const ppUniforms={tDiffuse:{value:postTarget.texture},tDepth:{value:postTarget.depthTexture}};
  for(const [k,v] of Object.entries(spec.postProcess.uniforms||{})){ppUniforms[k]={value:Array.isArray(v)?new THREE.Vector2(v[0],v[1]):v};}
  ppUniforms.uResolution.value.set(spec.width,spec.height);
  postMaterial=new THREE.ShaderMaterial({vertexShader:spec.postProcess.vertex,fragmentShader:spec.postProcess.fragment,uniforms:ppUniforms,transparent:${alpha}});
  if(postMaterial.uniforms.uTime)timeUniforms.push(postMaterial.uniforms.uTime);
  postScene=new THREE.Scene();
  postCamera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2),postMaterial));
}
function mix(a,b,t){return{x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t};}
function transformAt(item,frame){const keys=item.frames;if(!keys.length)return{position:item.position,rotation:item.rotation,scale:item.scale};let left={frame:0,position:item.position,rotation:item.rotation,scale:item.scale},right=null;for(const key of keys){right={frame:key.frame,position:key.position||left.position,rotation:key.rotation||left.rotation,scale:key.scale||left.scale};if(frame<=right.frame)break;left=right;right=null;}if(!right)return{position:left.position,rotation:left.rotation,scale:left.scale};const t=right.frame===left.frame?0:Math.max(0,Math.min(1,(frame-left.frame)/(right.frame-left.frame)));return{position:mix(left.position,right.position,t),rotation:mix(left.rotation,right.rotation,t),scale:mix(left.scale,right.scale,t)};}
function renderAtFrame(frame){const tSec=frame/pfps;for(const u of timeUniforms)u.value=tSec;for(const {spec:item,object} of instances){const t=transformAt(item,frame);object.position.set(t.position.x,t.position.y,t.position.z);object.rotation.set(t.rotation.x,t.rotation.y,t.rotation.z);object.scale.set(t.scale.x,t.scale.y,t.scale.z);if(item.particles&&item.particles.speed){object.position.y+=tSec*item.particles.speed;}}if(postTarget){renderer.setRenderTarget(postTarget);renderer.render(scene,camera);renderer.setRenderTarget(null);renderer.render(postScene,postCamera);}else{renderer.render(scene,camera);}}
const playhead={frame:0};const timeline=gsap.timeline({paused:true});timeline.fromTo(document.getElementById(compositionId),{scale:.99},{scale:1,duration:${duration},ease:'none'},0);timeline.to(playhead,{frame:spec.durationFrames,duration:${duration},ease:'none',onUpdate:()=>renderAtFrame(playhead.frame)},0);window.__timelines=window.__timelines||{};window.__timelines[compositionId]=timeline;window.renderAtFrame=renderAtFrame;
${hasModels ? `const loader=new GLTFLoader();
const modelItems=spec.objects.filter(item=>item.model);
Promise.all(modelItems.map(item=>new Promise((resolve,reject)=>loader.load(item.model.file,resolve,undefined,reject)))).then(gltfs=>{
  for(const [index,gltf] of gltfs.entries()){instances.find(entry=>entry.spec===modelItems[index]).object.add(gltf.scene);}
  window.__threeReady=true;
}).catch(error=>{window.__threeError=String(error&&error.message||error);});` : 'window.__threeReady=true;'}
renderAtFrame(0);
</script></body></html>`;
}

function execute(executable, args, { cwd, env = process.env, timeoutMs = 600_000, signal } = {}) {
  if (!Array.isArray(args) || args.some(value => typeof value !== 'string' || value.includes('\0'))) throw new Error('Three.js renderer requires a validated argument array.');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-20000); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-20000); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      const result = { code, stdout, stderr };
      if (code === 0) resolve(result);
      else reject(new Error('Three.js render process failed (' + code + '). stderr: ' + stderr.slice(-2000) + ' stdout: ' + stdout.slice(-2000)));
    });
  });
}

export function validateThreeJsScene(project, sceneId, { sourceRoot } = {}) {
  const validation = validateProject(project);
  if (!validation.valid) return { valid: false, issues: validation.issues };
  const scene = project.scenes.find(item => item.id === sceneId);
  if (!scene) return { valid: false, issues: [{ code: 'SCENE_NOT_FOUND', sceneId }] };
  try { return { valid: true, scene: sceneSpec(project, scene, sourceRoot ?? process.cwd()), issues: [] }; }
  catch (error) { return { valid: false, issues: [{ code: 'THREEJS_SCENE_UNSUPPORTED', message: error.message }] }; }
}

export async function compileThreeJsScene(project, sceneId, options = {}) {
  const validation = validateThreeJsScene(project, sceneId, { sourceRoot: options.sourceRoot });
  if (!validation.valid) throw new Error('Cannot render Three.js scene: ' + JSON.stringify(validation.issues));
  const spec = validation.scene;
  const projectRoot = path.resolve(options.projectRoot || process.cwd());
  const outputDir = inside(projectRoot, path.resolve(options.outputDir || path.join(projectRoot, 'engines', 'threejs', spec.sceneId)), 'Three.js engine directory');
  await mkdir(path.join(outputDir, 'assets'), { recursive: true });
  const threeSource = path.resolve(options.installRoot || MODULE_ROOT, 'node_modules', 'three', 'build', 'three.module.js');
  const threeCoreSource = path.resolve(options.installRoot || MODULE_ROOT, 'node_modules', 'three', 'build', 'three.core.js');
  const gsapSource = path.resolve(options.installRoot || MODULE_ROOT, 'node_modules', 'gsap', 'dist', 'gsap.min.js');
  await Promise.all([access(threeSource), access(threeCoreSource), access(gsapSource)]);
  const hasModels = spec.objects.some(item => item.model);
  const gltfLoaderSource = path.resolve(options.installRoot || MODULE_ROOT, 'node_modules', 'three', 'examples', 'jsm', 'loaders', 'GLTFLoader.js');
  if (hasModels) await access(gltfLoaderSource);
  const browserSpec = structuredClone(spec);
  const copies = [
    copyFile(threeSource, path.join(outputDir, 'assets', 'three.module.js')),
    copyFile(threeCoreSource, path.join(outputDir, 'assets', 'three.core.js')),
    copyFile(gsapSource, path.join(outputDir, 'assets', 'gsap.min.js'))
  ];
  if (hasModels) {
    copies.push(copyFile(gltfLoaderSource, path.join(outputDir, 'assets', 'GLTFLoader.js')));
    for (const object of browserSpec.objects) {
      if (!object.model) continue;
      // The browser loads models from the composition's assets directory; the
      // spec's absolute workspace path stays compile-only provenance.
      const fileName = String(object.model.assetId).replace(/[^a-zA-Z0-9_-]/g, '-') + '.' + object.model.format;
      await access(object.model.source);
      copies.push(copyFile(object.model.source, path.join(outputDir, 'assets', fileName)));
      object.model.file = './assets/' + fileName;
      delete object.model.source;
    }
  }
  copies.push(writeFile(path.join(outputDir, 'index.html'), htmlFor(browserSpec), 'utf8'));
  await Promise.all(copies);
  return { outputDir, htmlPath: path.join(outputDir, 'index.html'), spec };
}

export async function renderThreeJsScene(project, sceneId, options = {}) {
  const validation = validateThreeJsScene(project, sceneId, { sourceRoot: options.sourceRoot });
  if (!validation.valid) throw new Error('Cannot render Three.js scene: ' + JSON.stringify(validation.issues));
  const spec = validation.scene;
  const projectRoot = path.resolve(options.projectRoot || process.cwd());
  const outputRoot = inside(projectRoot, path.resolve(options.outputRoot || path.join(projectRoot, 'renders')), 'Three.js output directory');
  const quality = options.quality || 'draft';
  if (!['draft', 'standard', 'high'].includes(quality)) throw new Error('Unsupported Three.js render quality: ' + quality);
  await mkdir(outputRoot, { recursive: true });
  const compiled = await compileThreeJsScene(project, sceneId, { ...options, projectRoot });
  const outputDir = compiled.outputDir;
  const sourceSha256 = createHash('sha256').update(JSON.stringify(project)).digest('hex');
  const cli = await resolveHyperFramesCli(options.installRoot || MODULE_ROOT);
  const checks = [];
  const run = async (name, args) => {
    const result = await execute(process.execPath, [cli.entry, ...args], { cwd: outputDir, timeoutMs: options.timeoutMs || 600_000, signal: options.signal, env: { ...process.env, HYPERFRAMES_NO_TELEMETRY: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1' } });
    checks.push({ name, exitCode: result.code });
    if (name === 'lint' || name === 'check') {
      let report;
      try { report = JSON.parse(result.stdout); } catch { throw new Error('HyperFrames ' + name + ' did not return valid JSON.'); }
      if (report.ok !== true) throw new Error('HyperFrames ' + name + ' reported defects: ' + JSON.stringify(report));
    }
    return result;
  };
  await run('lint', ['lint', outputDir, '--json']);
  await run('check', ['check', outputDir, '--json']);
  // Alpha output (roadmap Three.js extensions): transparent PNG image sequence,
  // one HyperFrames snapshot per frame, verified RGBA before the receipt.
  if (spec.alpha === true) {
    const framesDir = path.join(outputDir, 'frames');
    await mkdir(framesDir, { recursive: true });
    const frames = [];
    for (let frame = 0; frame < spec.durationFrames; frame += 1) {
      const perFrameDir = path.join(framesDir, 'capture-' + String(frame).padStart(4, '0'));
      await rm(perFrameDir, { recursive: true, force: true });
      await run('snapshot', ['snapshot', outputDir, '--at', String(frame), '--output', perFrameDir, '--describe', 'false']);
      // The snapshot emits the requested frame first plus a next-step extra
      // and a contact sheet; the earliest frame-*.png is the requested one.
      const produced = (await readdir(perFrameDir)).filter(name => /^frame-.*\.png$/i.test(name)).sort();
      if (!produced.length) throw new Error('Alpha snapshot for frame ' + frame + ' produced no PNG evidence.');
      const pngBytes = await readFile(path.join(perFrameDir, produced[0]));
      // PNG IHDR color type: byte 25 of a standard PNG; 6 = RGBA (truecolor
      // with alpha). RGB (2) or palette (3) means the transparency was lost.
      if (pngBytes.length < 26 || pngBytes[25] !== 6) throw new Error('Alpha snapshot for frame ' + frame + ' lost transparency (PNG color type ' + (pngBytes.length > 25 ? pngBytes[25] : 'unknown') + ', expected 6/RGBA).');
      const canonical = path.join(framesDir, 'frame-' + String(frame).padStart(4, '0') + '.png');
      await writeFile(canonical, pngBytes);
      frames.push(canonical);
      // A just-closed headless browser can keep directory handles busy for a
      // moment on Windows; retry the transient lock codes briefly.
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        try { await rm(perFrameDir, { recursive: true, force: true }); break; }
        catch (error) {
          if (attempt === 5 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
          await new Promise(resolve => setTimeout(resolve, 200));
        }
      }
    }
    const receipt = {
      schemaVersion: '1.0.0', engine: 'threejs', projectId: spec.projectId, projectRevision: spec.projectRevision,
      sceneId: spec.sceneId, sceneName: spec.sceneName, sourceSha256,
      artifact: { container: 'png-sequence', alpha: true, framesDirectory: framesDir, frameCount: frames.length,
        width: spec.width, height: spec.height, frameRate: spec.frameRate, durationFrames: spec.durationFrames, colorSpace: 'sRGB' },
      checks, frames, verified: true, completedAt: new Date().toISOString(), hyperframesVersion: cli.version
    };
    await writeFile(path.join(framesDir, 'alpha-sequence.threejs.json'), JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    return receipt;
  }
  const snapshotDir = path.join(outputDir, 'snapshots');
  await run('snapshot', ['snapshot', outputDir, '--at', '0', '--output', snapshotDir, '--describe', 'false']);
  const snapshots = (await readdir(snapshotDir)).filter(name => /^frame-.*\.png$/i.test(name));
  if (!snapshots.length) throw new Error('HyperFrames snapshot verification did not produce any frame evidence.');
  for (const name of snapshots) {
    const buffer = await readFile(path.join(snapshotDir, name));
    if (buffer.length < 16 || !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('Invalid PNG snapshot evidence: ' + name);
  }
  const fps = spec.frameRate.numerator / spec.frameRate.denominator;
  const output = path.join(outputRoot, spec.projectId + '-' + spec.sceneId + '-threejs-' + quality + '.mp4');
  await run('render', ['render', '--output', output, '--fps', String(fps), '--quality', quality, '--workers', '1', '--low-memory-mode']);
  const media = await probeMedia(output, { signal: options.signal });
  const verification = inspectMedia(media, { width: spec.width, height: spec.height, fps, durationSeconds: spec.durationFrames / fps, durationToleranceSeconds: 1 / fps });
  if (!verification.passed) throw new Error('Three.js output failed independent FFprobe verification: ' + JSON.stringify(verification.failures));
  const fileInfo = await stat(output);
  if (!fileInfo.isFile() || fileInfo.size === 0) throw new Error('Three.js output artifact is empty or missing.');
  const outputSha256 = createHash('sha256').update(await readFile(output)).digest('hex');
  const receipt = {
    schemaVersion: '1.0.0', engine: 'threejs', projectId: spec.projectId, projectRevision: spec.projectRevision,
    sceneId: spec.sceneId, sceneName: spec.sceneName, sourceSha256,
    artifact: { path: output, sha256: outputSha256, byteSize: fileInfo.size, container: 'mp4', codec: media.videoCodec,
      width: media.width, height: media.height, frameRate: spec.frameRate, durationFrames: spec.durationFrames,
      durationSeconds: media.durationSeconds, colorSpace: 'sRGB', alpha: false, audio: { present: media.hasAudio, codec: media.audioCodec || null } },
    verification, checks, snapshots: snapshots.map(name => path.join(snapshotDir, name)), verified: true, completedAt: new Date().toISOString(), hyperframesVersion: cli.version
  };
  await writeFile(output + '.threejs.json', JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  return receipt;
}

// Phase 3 Task 3.1: adapter-sdk 5-method lifecycle facade preserving all existing exports.
export async function createThreeJsAdapter({ renderFn = renderThreeJsScene } = {}) {
  const { BUILTIN_ADAPTER_MANIFESTS, defineAdapter } = await import('../../adapter-sdk/src/index.mjs');
  const manifest = BUILTIN_ADAPTER_MANIFESTS.find(item => item.id === 'motion.threejs');
  let activeController = null;
  return defineAdapter(manifest, {
    validate(project) {
      return validateProject(project);
    },
    async prepare(_project, options = {}) {
      return { ready: true, sceneId: options.sceneId || null };
    },
    async render(project, options = {}) {
      activeController = new AbortController();
      const signal = options.signal || activeController.signal;
      try {
        return await renderFn(project, options.sceneId || project?.scenes?.[0]?.id, { ...options, signal });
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
