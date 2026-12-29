// Phase 8: GLSL finishing shader library & PBR/DoF validators for Three.js.
// Pure, offline, dependency-free shaders compatible with validateShader():
// - glass (Fresnel frosted refraction/specular tint)
// - liquid (animated sine/noise UV warp & caustic sheen)
// - bloom (thresholded multi-tap soft glow)
// - grain (deterministic seeded film grain)
// - chromatic-aberration (radial RGB channel split)
// - depth-of-field (DepthTexture bokeh Circle-of-Confusion pass)

export const FINISHING_PRESETS = Object.freeze([
  'glass',
  'liquid',
  'bloom',
  'grain',
  'chromatic-aberration'
]);

const HEX = /^#[\da-f]{6}$/i;

const PASS_VERT = `varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const OBJECT_VERT = `varying vec2 vUv;
varying vec3 vNormalDir;
varying vec3 vViewDir;
void main() {
  vUv = uv;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vNormalDir = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}`;

export function getObjectShaderPreset(preset, params = {}) {
  if (!FINISHING_PRESETS.includes(preset)) {
    throw new Error(`Unsupported shader preset: ${String(preset)}. Supported: ${FINISHING_PRESETS.join(', ')}.`);
  }
  const intensity = Number.isFinite(Number(params.intensity)) ? Math.max(0, Math.min(4, Number(params.intensity))) : 1.0;
  const tint = typeof params.tint === 'string' && HEX.test(params.tint) ? params.tint : '#8be9fd';

  if (preset === 'glass') {
    return {
      transparent: true,
      vertex: OBJECT_VERT,
      fragment: `varying vec2 vUv;
varying vec3 vNormalDir;
varying vec3 vViewDir;
uniform float uTime;
uniform float uIntensity;
uniform vec3 uTint;
void main() {
  float ndv = clamp(dot(normalize(vNormalDir), normalize(vViewDir)), 0.0, 1.0);
  float fresnel = pow(1.0 - ndv, 3.0);
  float caustic = 0.06 * sin(vUv.x * 18.0 + uTime * 1.4) * cos(vUv.y * 14.0 - uTime * 1.1);
  vec3 base = mix(uTint * 0.28, uTint * 1.15 + vec3(0.18), fresnel) + vec3(caustic);
  float alpha = clamp(0.24 + fresnel * 0.68 * uIntensity, 0.0, 1.0);
  gl_FragColor = vec4(base, alpha);
}`,
      uniforms: { uTime: 0, uIntensity: intensity, uTint: tint }
    };
  }

  if (preset === 'liquid') {
    return {
      vertex: OBJECT_VERT,
      fragment: `varying vec2 vUv;
varying vec3 vNormalDir;
varying vec3 vViewDir;
uniform float uTime;
uniform float uIntensity;
uniform vec3 uTint;
void main() {
  vec2 p = vUv * 6.0;
  float wave = sin(p.x + uTime * 1.8 + cos(p.y * 1.3 - uTime)) * cos(p.y - uTime * 1.2);
  float sheen = 0.5 + 0.5 * wave;
  float fresnel = pow(1.0 - clamp(dot(normalize(vNormalDir), normalize(vViewDir)), 0.0, 1.0), 2.2);
  vec3 col = mix(uTint * 0.45, vec3(0.95, 0.98, 1.0), clamp(sheen * 0.55 + fresnel * 0.45, 0.0, 1.0));
  gl_FragColor = vec4(col * (0.8 + 0.25 * uIntensity), 1.0);
}`,
      uniforms: { uTime: 0, uIntensity: intensity, uTint: tint }
    };
  }

  if (preset === 'bloom') {
    return {
      vertex: OBJECT_VERT,
      fragment: `varying vec2 vUv;
varying vec3 vNormalDir;
varying vec3 vViewDir;
uniform float uIntensity;
uniform vec3 uTint;
void main() {
  float rim = pow(1.0 - clamp(dot(normalize(vNormalDir), normalize(vViewDir)), 0.0, 1.0), 1.8);
  vec3 col = uTint * (0.65 + rim * 1.45 * uIntensity);
  gl_FragColor = vec4(col, 1.0);
}`,
      uniforms: { uIntensity: intensity, uTint: tint }
    };
  }

  if (preset === 'chromatic-aberration') {
    return {
      vertex: OBJECT_VERT,
      fragment: `varying vec2 vUv;
varying vec3 vNormalDir;
varying vec3 vViewDir;
uniform float uIntensity;
uniform vec3 uTint;
void main() {
  float rim = pow(1.0 - clamp(dot(normalize(vNormalDir), normalize(vViewDir)), 0.0, 1.0), 2.0);
  float shift = 0.14 * uIntensity * rim;
  vec3 col = uTint + vec3(shift, 0.0, -shift * 0.6) + vec3(0.0, vUv.y * 0.1, vUv.x * 0.12);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,
      uniforms: { uIntensity: intensity, uTint: tint }
    };
  }

  // grain
  return {
    vertex: OBJECT_VERT,
    fragment: `varying vec2 vUv;
uniform float uTime;
uniform float uIntensity;
uniform vec3 uTint;
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
void main() {
  float n = (hash21(vUv * 512.0 + uTime * 17.0) - 0.5) * 0.22 * uIntensity;
  gl_FragColor = vec4(clamp(uTint + vec3(n), 0.0, 1.0), 1.0);
}`,
    uniforms: { uTime: 0, uIntensity: intensity, uTint: tint }
  };
}

export function validateFinishingChain(finishing) {
  if (finishing === undefined) return [];
  if (!Array.isArray(finishing)) throw new Error('scene.production.finishing must be an array of finishing passes.');
  if (finishing.length > 8) throw new Error('scene.production.finishing supports at most 8 passes.');
  return finishing.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || !FINISHING_PRESETS.includes(entry.preset)) {
      throw new Error(`Finishing pass ${idx} must use a supported preset: ${FINISHING_PRESETS.join(', ')}.`);
    }
    const enabled = entry.enabled !== false;
    const amount = entry.amount ?? entry.intensity ?? 0.5;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 4) {
      throw new Error(`Finishing pass ${entry.preset} amount/intensity must be between 0 and 4.`);
    }
    const offset = entry.offset === undefined ? 0.004 : Number(entry.offset);
    if (!Number.isFinite(offset) || offset < 0 || offset > 0.05) {
      throw new Error(`Finishing pass ${entry.preset} offset must be between 0 and 0.05.`);
    }
    return { preset: entry.preset, enabled, amount, offset };
  });
}

// Single-pass post-processing GLSL shader combining enabled finishing passes
// and optional DepthTexture Depth-of-Field (bokeh disc sample).
export function buildPostProcessShader(finishingPasses = [], dof = null) {
  const active = (finishingPasses || []).filter(p => p && p.enabled !== false);
  const byPreset = new Map(active.map(p => [p.preset, p]));
  const uniforms = {
    uTime: 0,
    uResolution: [1920, 1080],
    uNear: 0.1,
    uFar: 10000.0,
    uLiquid: byPreset.get('liquid')?.amount ?? 0,
    uGlass: byPreset.get('glass')?.amount ?? 0,
    uBloom: byPreset.get('bloom')?.amount ?? 0,
    uGrain: byPreset.get('grain')?.amount ?? 0,
    uChromatic: byPreset.has('chromatic-aberration') ? (byPreset.get('chromatic-aberration').offset * (byPreset.get('chromatic-aberration').amount / 0.5)) : 0,
    uDofEnabled: dof?.enabled ? 1.0 : 0.0,
    uFocusDistance: dof?.focusDistance ?? 6.0,
    uAperture: dof?.aperture ?? 0.025,
    uMaxBlur: dof?.maxBlur ?? 0.012
  };

  const fragment = `varying vec2 vUv;
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform float uTime;
uniform vec2 uResolution;
uniform float uNear;
uniform float uFar;
uniform float uLiquid;
uniform float uGlass;
uniform float uBloom;
uniform float uGrain;
uniform float uChromatic;
uniform float uDofEnabled;
uniform float uFocusDistance;
uniform float uAperture;
uniform float uMaxBlur;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float linearizeDepth(float depthSample) {
  float z = depthSample * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / max(0.0001, (uFar + uNear - z * (uFar - uNear)));
}

void main() {
  vec2 uv = vUv;
  if (uLiquid > 0.0) {
    float amp = 0.008 * uLiquid;
    uv.x += sin(uv.y * 22.0 + uTime * 2.2) * amp;
    uv.y += cos(uv.x * 18.0 - uTime * 1.9) * amp;
  }
  uv = clamp(uv, 0.0, 1.0);

  vec4 baseSample = texture2D(tDiffuse, uv);
  vec3 color = baseSample.rgb;

  if (uDofEnabled > 0.5) {
    float sceneZ = linearizeDepth(texture2D(tDepth, uv).x);
    float coc = clamp(abs(sceneZ - uFocusDistance) * uAperture, 0.0, uMaxBlur);
    if (coc > 0.0004) {
      vec3 acc = color;
      float w = 1.0;
      for (int i = 0; i < 8; i++) {
        float ang = float(i) * 0.78539816;
        vec2 off = vec2(cos(ang), sin(ang)) * coc;
        acc += texture2D(tDiffuse, clamp(uv + off, 0.0, 1.0)).rgb;
        w += 1.0;
      }
      color = acc / w;
    }
  }

  if (uChromatic > 0.0) {
    vec2 dir = uv - vec2(0.5);
    float r = texture2D(tDiffuse, clamp(uv + dir * uChromatic, 0.0, 1.0)).r;
    float b = texture2D(tDiffuse, clamp(uv - dir * uChromatic, 0.0, 1.0)).b;
    color = vec3(r, color.g, b);
  }

  if (uBloom > 0.0) {
    vec2 texel = 3.0 / max(uResolution, vec2(1.0));
    vec3 glow = vec3(0.0);
    glow += max(texture2D(tDiffuse, clamp(uv + vec2(texel.x, 0.0), 0.0, 1.0)).rgb - 0.65, vec3(0.0));
    glow += max(texture2D(tDiffuse, clamp(uv - vec2(texel.x, 0.0), 0.0, 1.0)).rgb - 0.65, vec3(0.0));
    glow += max(texture2D(tDiffuse, clamp(uv + vec2(0.0, texel.y), 0.0, 1.0)).rgb - 0.65, vec3(0.0));
    glow += max(texture2D(tDiffuse, clamp(uv - vec2(0.0, texel.y), 0.0, 1.0)).rgb - 0.65, vec3(0.0));
    color += glow * 0.35 * uBloom;
  }

  if (uGlass > 0.0) {
    vec2 texel = 2.0 / max(uResolution, vec2(1.0));
    vec3 blur = (
      texture2D(tDiffuse, clamp(uv + vec2(texel.x, texel.y), 0.0, 1.0)).rgb +
      texture2D(tDiffuse, clamp(uv + vec2(-texel.x, texel.y), 0.0, 1.0)).rgb +
      texture2D(tDiffuse, clamp(uv + vec2(texel.x, -texel.y), 0.0, 1.0)).rgb +
      texture2D(tDiffuse, clamp(uv + vec2(-texel.x, -texel.y), 0.0, 1.0)).rgb
    ) * 0.25;
    float edge = smoothstep(0.25, 0.8, length(uv - vec2(0.5)) * 1.4);
    color = mix(color, mix(blur, vec3(0.85, 0.94, 1.0), 0.14), clamp(edge * 0.65 * uGlass, 0.0, 0.85));
  }

  if (uGrain > 0.0) {
    float g = (hash21(uv * uResolution + vec2(uTime * 19.0, uTime * 7.3)) - 0.5) * 0.16 * uGrain;
    color += vec3(g);
  }

  gl_FragColor = vec4(clamp(color, 0.0, 1.0), baseSample.a);
}`;

  return { vertex: PASS_VERT, fragment, uniforms, activePresets: active.map(p => p.preset) };
}

export function validatePbrMaterial(material, layerId, fallbackColor = '#ffffff') {
  const src = material && typeof material === 'object' && !Array.isArray(material) ? material : {};
  const color = src.color || fallbackColor;
  if (!HEX.test(color)) throw new Error('Layer ' + layerId + ' has an invalid material color.');
  const checkUnit = (val, field, def) => {
    if (val === undefined) return def;
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error(`Layer ${layerId} material.${field} must be between 0 and 1.`);
    return n;
  };
  const checkRange = (val, field, min, max, def) => {
    if (val === undefined) return def;
    const n = Number(val);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`Layer ${layerId} material.${field} must be between ${min} and ${max}.`);
    return n;
  };
  const pbr = {
    color,
    metalness: checkUnit(src.metalness, 'metalness', 0.15),
    roughness: checkUnit(src.roughness, 'roughness', 0.55)
  };
  if (src.clearcoat !== undefined) pbr.clearcoat = checkUnit(src.clearcoat, 'clearcoat', 0);
  if (src.clearcoatRoughness !== undefined) pbr.clearcoatRoughness = checkUnit(src.clearcoatRoughness, 'clearcoatRoughness', 0);
  if (src.transmission !== undefined) pbr.transmission = checkUnit(src.transmission, 'transmission', 0);
  if (src.ior !== undefined) pbr.ior = checkRange(src.ior, 'ior', 1.0, 2.333, 1.5);
  if (src.thickness !== undefined) pbr.thickness = checkRange(src.thickness, 'thickness', 0, 10, 0);
  if (src.opacity !== undefined) pbr.opacity = checkUnit(src.opacity, 'opacity', 1);
  if (src.emissive !== undefined) {
    if (!HEX.test(src.emissive)) throw new Error(`Layer ${layerId} material.emissive must be #RRGGBB.`);
    pbr.emissive = src.emissive;
    pbr.emissiveIntensity = checkRange(src.emissiveIntensity, 'emissiveIntensity', 0, 10, 1);
  }
  if (src.wireframe !== undefined) pbr.wireframe = Boolean(src.wireframe);
  return pbr;
}

export function validateDepthOfField(dof, fallback = null) {
  if (dof === undefined || dof === null) return fallback;
  if (typeof dof !== 'object' || Array.isArray(dof)) throw new Error('camera.depthOfField must be an object.');
  const enabled = dof.enabled !== false;
  const focusDistance = dof.focusDistance === undefined ? 6.0 : Number(dof.focusDistance);
  if (!Number.isFinite(focusDistance) || focusDistance <= 0 || focusDistance > 10000) {
    throw new Error('camera.depthOfField.focusDistance must be a positive finite number.');
  }
  const aperture = dof.aperture === undefined ? 0.025 : Number(dof.aperture);
  if (!Number.isFinite(aperture) || aperture < 0 || aperture > 1) {
    throw new Error('camera.depthOfField.aperture must be between 0 and 1.');
  }
  const maxBlur = dof.maxBlur === undefined ? 0.012 : Number(dof.maxBlur);
  if (!Number.isFinite(maxBlur) || maxBlur < 0 || maxBlur > 0.2) {
    throw new Error('camera.depthOfField.maxBlur must be between 0 and 0.2.');
  }
  return { enabled, focusDistance, aperture, maxBlur };
}
