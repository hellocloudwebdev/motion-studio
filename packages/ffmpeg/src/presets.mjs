// Platform export presets and safe subtitle-style helpers (roadmap M1.3).
// All values are static allowlists or strictly regex-validated so user/IR input
// can never inject FFmpeg CLI flags or filtergraph directives.

const BITRATE_PATTERN = /^\d{1,6}[kKmM]$/;
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const SAFE_FONT_NAME_PATTERN = /^[a-zA-Z0-9 _-]{1,64}$/;
const BCP47_PATTERN = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const ALLOWED_SAMPLE_RATES = new Set([44100, 48000, 96000]);
const ALLOWED_PIXEL_FORMATS = new Set(['yuv420p', 'yuv422p10le', 'yuv444p', 'yuva420p']);

export const PLATFORM_EXPORT_PRESETS = Object.freeze({
  'youtube-1080p': Object.freeze({
    id: 'youtube-1080p', label: 'YouTube 1080p (16:9)', aspectRatio: '16:9',
    format: 'mp4', width: 1920, height: 1080,
    videoCodec: 'libx264', pixelFormat: 'yuv420p', crf: 18,
    videoBitrate: '12M', maxrate: '16M', bufsize: '24M',
    audioCodec: 'aac', audioBitrate: '192k', audioSampleRate: 48000
  }),
  'youtube-4k': Object.freeze({
    id: 'youtube-4k', label: 'YouTube 4K (16:9)', aspectRatio: '16:9',
    format: 'mp4', width: 3840, height: 2160,
    videoCodec: 'libx264', pixelFormat: 'yuv420p', crf: 18,
    videoBitrate: '40M', maxrate: '50M', bufsize: '80M',
    audioCodec: 'aac', audioBitrate: '320k', audioSampleRate: 48000
  }),
  'reels-9x16': Object.freeze({
    id: 'reels-9x16', label: 'Instagram Reels (9:16)', aspectRatio: '9:16',
    format: 'mp4', width: 1080, height: 1920,
    videoCodec: 'libx264', pixelFormat: 'yuv420p', crf: 19,
    videoBitrate: '10M', maxrate: '14M', bufsize: '20M',
    audioCodec: 'aac', audioBitrate: '192k', audioSampleRate: 48000
  }),
  'tiktok-9x16': Object.freeze({
    id: 'tiktok-9x16', label: 'TikTok (9:16)', aspectRatio: '9:16',
    format: 'mp4', width: 1080, height: 1920,
    videoCodec: 'libx264', pixelFormat: 'yuv420p', crf: 20,
    videoBitrate: '8M', maxrate: '12M', bufsize: '16M',
    audioCodec: 'aac', audioBitrate: '192k', audioSampleRate: 48000
  }),
  'shorts-9x16': Object.freeze({
    id: 'shorts-9x16', label: 'YouTube Shorts (9:16)', aspectRatio: '9:16',
    format: 'mp4', width: 1080, height: 1920,
    videoCodec: 'libx264', pixelFormat: 'yuv420p', crf: 19,
    videoBitrate: '10M', maxrate: '14M', bufsize: '20M',
    audioCodec: 'aac', audioBitrate: '192k', audioSampleRate: 48000
  }),
  'instagram-square': Object.freeze({
    id: 'instagram-square', label: 'Instagram Square (1:1)', aspectRatio: '1:1',
    format: 'mp4', width: 1080, height: 1080,
    videoCodec: 'libx264', pixelFormat: 'yuv420p', crf: 19,
    videoBitrate: '8M', maxrate: '12M', bufsize: '16M',
    audioCodec: 'aac', audioBitrate: '192k', audioSampleRate: 48000
  }),
  'linkedin-16x9': Object.freeze({
    id: 'linkedin-16x9', label: 'LinkedIn (16:9)', aspectRatio: '16:9',
    format: 'mp4', width: 1920, height: 1080,
    videoCodec: 'libx264', pixelFormat: 'yuv420p', crf: 20,
    videoBitrate: '8M', maxrate: '10M', bufsize: '16M',
    audioCodec: 'aac', audioBitrate: '192k', audioSampleRate: 48000
  }),
  'web-webm': Object.freeze({
    id: 'web-webm', label: 'Web VP9/Opus (16:9)', aspectRatio: '16:9',
    format: 'webm', width: 1920, height: 1080,
    videoCodec: 'libvpx-vp9', pixelFormat: 'yuv420p', crf: 30,
    audioCodec: 'libopus', audioBitrate: '128k', audioSampleRate: 48000
  }),
  'prores-master': Object.freeze({
    id: 'prores-master', label: 'ProRes 422 HQ Master (16:9)', aspectRatio: '16:9',
    format: 'mov', width: 1920, height: 1080,
    videoCodec: 'prores_ks', pixelFormat: 'yuv422p10le',
    audioCodec: 'pcm_s16le', audioSampleRate: 48000
  })
});

export function validateBitrate(value, label = 'bitrate') {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  if (!BITRATE_PATTERN.test(text)) {
    throw new Error(label + ' must match <digits>k or <digits>M (for example 8M or 192k).');
  }
  return text;
}

export function validateAudioSampleRate(value) {
  if (value === undefined || value === null) return undefined;
  const rate = Number(value);
  if (!Number.isInteger(rate) || !ALLOWED_SAMPLE_RATES.has(rate)) {
    throw new Error('audioSampleRate must be one of 44100, 48000, or 96000.');
  }
  return rate;
}

export function validatePixelFormat(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  if (!ALLOWED_PIXEL_FORMATS.has(text)) {
    throw new Error('pixelFormat is not in the delivery allowlist: ' + text);
  }
  return text;
}

export function resolvePlatformPreset(presetId, overrides = {}) {
  const key = String(presetId || '').trim();
  const preset = PLATFORM_EXPORT_PRESETS[key];
  if (!preset) {
    throw new Error('Unknown platform export preset: ' + key + '. Supported presets: ' + Object.keys(PLATFORM_EXPORT_PRESETS).join(', ') + '.');
  }
  const merged = { ...preset };
  for (const field of ['format', 'width', 'height', 'videoCodec', 'audioCodec', 'crf', 'pixelFormat', 'videoBitrate', 'maxrate', 'bufsize', 'audioBitrate', 'audioSampleRate']) {
    if (overrides[field] !== undefined && overrides[field] !== null) merged[field] = overrides[field];
  }
  if (!Number.isInteger(merged.width) || merged.width <= 0 || !Number.isInteger(merged.height) || merged.height <= 0) {
    throw new Error('Preset target dimensions must be positive integers.');
  }
  merged.videoBitrate = validateBitrate(merged.videoBitrate, 'videoBitrate');
  merged.maxrate = validateBitrate(merged.maxrate, 'maxrate');
  merged.bufsize = validateBitrate(merged.bufsize, 'bufsize');
  merged.audioBitrate = validateBitrate(merged.audioBitrate, 'audioBitrate');
  merged.audioSampleRate = validateAudioSampleRate(merged.audioSampleRate);
  merged.pixelFormat = validatePixelFormat(merged.pixelFormat);
  return merged;
}

export function validateSubtitleLanguage(language) {
  if (language === undefined || language === null || language === '') return null;
  const text = String(language).trim();
  if (!BCP47_PATTERN.test(text)) {
    throw new Error('subtitleLanguage must be a valid BCP-47 tag (for example en, en-US, hi, ar-EG).');
  }
  return text;
}

function hexToAssColor(hex, alpha = 0) {
  const text = String(hex || '').trim();
  if (!HEX_COLOR_PATTERN.test(text)) {
    throw new Error('Subtitle style color must be a #RRGGBB hex value.');
  }
  const aa = Math.max(0, Math.min(255, Math.round(alpha * 255))).toString(16).toUpperCase().padStart(2, '0');
  const rr = text.slice(1, 3).toUpperCase();
  const gg = text.slice(3, 5).toUpperCase();
  const bb = text.slice(5, 7).toUpperCase();
  return '&H' + aa + bb + gg + rr;
}

export function formatSubtitleForceStyle(style) {
  if (style === undefined || style === null) return null;
  if (typeof style !== 'object' || Array.isArray(style)) {
    throw new Error('subtitleStyle must be a plain object.');
  }
  const parts = [];
  if (style.fontName !== undefined) {
    const fontName = String(style.fontName).trim();
    if (!SAFE_FONT_NAME_PATTERN.test(fontName)) {
      throw new Error('subtitleStyle.fontName must contain only letters, digits, spaces, hyphens, or underscores (max 64 chars).');
    }
    parts.push('FontName=' + fontName);
  }
  if (style.fontSize !== undefined) {
    const size = Number(style.fontSize);
    if (!Number.isInteger(size) || size < 8 || size > 160) {
      throw new Error('subtitleStyle.fontSize must be an integer between 8 and 160.');
    }
    parts.push('FontSize=' + size);
  }
  if (style.primaryColor !== undefined) parts.push('PrimaryColour=' + hexToAssColor(style.primaryColor, 0));
  if (style.outlineColor !== undefined) parts.push('OutlineColour=' + hexToAssColor(style.outlineColor, 0));
  if (style.backColor !== undefined) {
    const backAlpha = style.backAlpha === undefined ? 0.5 : Number(style.backAlpha);
    if (!Number.isFinite(backAlpha) || backAlpha < 0 || backAlpha > 1) {
      throw new Error('subtitleStyle.backAlpha must be between 0 and 1.');
    }
    // ASS alpha is inverted (0x00 opaque, 0xFF transparent).
    parts.push('BackColour=' + hexToAssColor(style.backColor, 1 - backAlpha));
    parts.push('BorderStyle=3');
  }
  if (style.outline !== undefined) {
    const outline = Number(style.outline);
    if (!Number.isFinite(outline) || outline < 0 || outline > 10) {
      throw new Error('subtitleStyle.outline must be a number between 0 and 10.');
    }
    parts.push('Outline=' + outline);
  }
  if (style.shadow !== undefined) {
    const shadow = Number(style.shadow);
    if (!Number.isFinite(shadow) || shadow < 0 || shadow > 10) {
      throw new Error('subtitleStyle.shadow must be a number between 0 and 10.');
    }
    parts.push('Shadow=' + shadow);
  }
  if (style.bold !== undefined) {
    if (typeof style.bold !== 'boolean') throw new Error('subtitleStyle.bold must be boolean.');
    parts.push('Bold=' + (style.bold ? 1 : 0));
  }
  if (style.italic !== undefined) {
    if (typeof style.italic !== 'boolean') throw new Error('subtitleStyle.italic must be boolean.');
    parts.push('Italic=' + (style.italic ? 1 : 0));
  }
  for (const [key, assKey] of [['marginV', 'MarginV'], ['marginL', 'MarginL'], ['marginR', 'MarginR']]) {
    if (style[key] !== undefined) {
      const margin = Number(style[key]);
      if (!Number.isInteger(margin) || margin < 0 || margin > 500) {
        throw new Error('subtitleStyle.' + key + ' must be an integer between 0 and 500.');
      }
      parts.push(assKey + '=' + margin);
    }
  }
  if (style.alignment !== undefined) {
    const alignment = Number(style.alignment);
    if (!Number.isInteger(alignment) || alignment < 1 || alignment > 9) {
      throw new Error('subtitleStyle.alignment must be an integer between 1 and 9.');
    }
    parts.push('Alignment=' + alignment);
  }
  return parts.length ? parts.join(',') : null;
}

// M1.3 FFmpeg visual finishing / color grading filter builder. Strict numeric
// ranges and LUT extension allowlist prevent filtergraph injection.
const SAFE_LUT_EXTENSIONS = new Set(['.cube', '.3dl']);

export function buildColorGradeFilter(colorGrade) {
  if (colorGrade === undefined || colorGrade === null) return null;
  if (typeof colorGrade !== 'object' || Array.isArray(colorGrade)) {
    throw new Error('colorGrade must be a plain object.');
  }
  const filters = [];
  const eqParts = [];
  for (const [key, min, max] of [
    ['brightness', -1, 1],
    ['contrast', 0.1, 4],
    ['saturation', 0, 4],
    ['gamma', 0.1, 10]
  ]) {
    if (colorGrade[key] === undefined) continue;
    const val = Number(colorGrade[key]);
    if (!Number.isFinite(val) || val < min || val > max) {
      throw new Error('colorGrade.' + key + ' must be a finite number between ' + min + ' and ' + max + '.');
    }
    eqParts.push(key + '=' + val.toFixed(3));
  }
  if (eqParts.length) filters.push('eq=' + eqParts.join(':'));
  if (colorGrade.lutPath !== undefined && colorGrade.lutPath !== null && colorGrade.lutPath !== '') {
    const raw = String(colorGrade.lutPath);
    if (raw.includes('\0') || /[\n\r\u2028\u2029]/.test(raw)) throw new Error('colorGrade.lutPath contains unsafe control characters.');
    const ext = raw.slice(raw.lastIndexOf('.')).toLowerCase();
    if (!SAFE_LUT_EXTENSIONS.has(ext)) throw new Error('colorGrade.lutPath must be a .cube or .3dl LUT file.');
    const escaped = raw.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
    filters.push("lut3d='" + escaped + "'");
  }
  if (colorGrade.sharpen === true) filters.push('unsharp=5:5:0.8:5:5:0.0');
  if (colorGrade.vignette === true) filters.push('vignette=PI/5');
  return filters.length ? filters.join(',') : null;
}
