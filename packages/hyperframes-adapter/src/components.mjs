// Parameterized reusable design-component library (ROADMAP M1.1 §6, M1.2 §4).
// Each builder emits a validated `composite` Canonical Video IR layer bound to
// project brand tokens, canvas dimensions, and safe-area margins.

const safeId = value => String(value || 'comp').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || 'comp';

function tokensFrom(brand = {}, canvas = { width: 1920, height: 1080 }) {
  const width = Number(canvas?.width) || 1920;
  const height = Number(canvas?.height) || 1080;
  const safePercent = Math.max(3, Math.min(15, Number(canvas?.safeAreaPercent ?? 5)));
  const marginX = Math.round(width * safePercent / 100);
  const marginY = Math.round(height * safePercent / 100);
  const scale = Math.min(width / 1920, height / 1080);
  return {
    width, height, marginX, marginY, scale,
    innerWidth: width - marginX * 2,
    innerHeight: height - marginY * 2,
    primary: brand?.colors?.primary || '#38bdf8',
    accent: brand?.colors?.accent || '#22c55e',
    surface: brand?.colors?.surface || 'rgba(15,23,42,0.88)',
    text: brand?.colors?.text || '#f8fafc',
    muted: brand?.colors?.muted || '#cbd5e1',
    displayFont: brand?.fonts?.display || 'Arial',
    bodyFont: brand?.fonts?.body || 'Arial'
  };
}

export function buildTitleCardComponent({ id = 'title-card', headline, subtitle = '', brand, canvas, durationFrames = 90, startFrame = 0 } = {}) {
  if (!headline || typeof headline !== 'string') throw new Error('titleCard requires a non-empty headline string.');
  const t = tokensFrom(brand, canvas);
  const baseId = safeId(id);
  const cardH = Math.round(320 * t.scale);
  const y = Math.round((t.height - cardH) / 2);
  return {
    id: baseId, kind: 'composite', engineHint: 'hyperframes', startFrame, durationFrames,
    transform: { x: t.marginX, y, width: t.innerWidth, height: cardH },
    motion: { staggerFrames: 6 },
    children: [
      { id: baseId + '-bar', kind: 'shape', transform: { x: 0, y: 0, width: Math.round(120 * t.scale), height: Math.max(4, Math.round(8 * t.scale)) }, style: { backgroundColor: t.accent, borderRadius: 4 }, motion: { preset: 'slide-right', durationFrames: 14 } },
      { id: baseId + '-headline', kind: 'text', content: { text: headline }, typography: { family: t.displayFont, sizePx: Math.max(24, Math.round(84 * t.scale)), lineHeight: 1.08, fitToBox: true, minSizePx: 22, alignment: 'left' }, transform: { x: 0, y: Math.round(28 * t.scale), width: t.innerWidth, height: Math.round(170 * t.scale) }, style: { color: t.text }, motion: { preset: 'fade-up', durationFrames: 18 } },
      ...(subtitle ? [{ id: baseId + '-subtitle', kind: 'text', content: { text: subtitle }, typography: { family: t.bodyFont, sizePx: Math.max(18, Math.round(36 * t.scale)), lineHeight: 1.25, fitToBox: true, minSizePx: 18, alignment: 'left' }, transform: { x: 0, y: Math.round(210 * t.scale), width: Math.round(t.innerWidth * 0.8), height: Math.round(90 * t.scale) }, style: { color: t.muted }, motion: { preset: 'fade-up', durationFrames: 18 } }] : [])
    ]
  };
}

export function buildLowerThirdComponent({ id = 'lower-third', name, title = '', brand, canvas, durationFrames = 90, startFrame = 0 } = {}) {
  if (!name || typeof name !== 'string') throw new Error('lowerThird requires a non-empty name string.');
  const t = tokensFrom(brand, canvas);
  const baseId = safeId(id);
  const boxW = Math.min(t.innerWidth, Math.round(760 * t.scale));
  const boxH = Math.round(132 * t.scale);
  return {
    id: baseId, kind: 'composite', role: 'lower-third', engineHint: 'hyperframes', startFrame, durationFrames,
    transform: { x: t.marginX, y: t.height - t.marginY - boxH, width: boxW, height: boxH },
    style: { backgroundColor: t.surface, accentColor: t.primary, borderRadius: Math.round(10 * t.scale) },
    motion: { preset: 'slide-right', exit: 'fade-down', durationFrames: 14 },
    children: [
      { id: baseId + '-name', kind: 'text', content: { text: name }, typography: { family: t.displayFont, sizePx: Math.max(20, Math.round(38 * t.scale)), lineHeight: 1.15, fitToBox: true, minSizePx: 18 }, transform: { x: Math.round(20 * t.scale), y: Math.round(16 * t.scale), width: boxW - Math.round(40 * t.scale), height: Math.round(52 * t.scale) }, style: { color: t.text }, motion: { preset: 'none' } },
      ...(title ? [{ id: baseId + '-role', kind: 'text', content: { text: title }, typography: { family: t.bodyFont, sizePx: Math.max(18, Math.round(24 * t.scale)), lineHeight: 1.2, fitToBox: true, minSizePx: 18 }, transform: { x: Math.round(20 * t.scale), y: Math.round(72 * t.scale), width: boxW - Math.round(40 * t.scale), height: Math.round(40 * t.scale) }, style: { color: t.muted }, motion: { preset: 'none' } }] : [])
    ]
  };
}

export function buildCtaBannerComponent({ id = 'cta-banner', headline, buttonLabel, brand, canvas, durationFrames = 90, startFrame = 0 } = {}) {
  if (!headline || !buttonLabel) throw new Error('ctaBanner requires non-empty headline and buttonLabel strings.');
  const t = tokensFrom(brand, canvas);
  const baseId = safeId(id);
  const boxH = Math.round(200 * t.scale);
  return {
    id: baseId, kind: 'composite', engineHint: 'hyperframes', startFrame, durationFrames,
    transform: { x: t.marginX, y: Math.round((t.height - boxH) / 2), width: t.innerWidth, height: boxH },
    style: { backgroundColor: t.surface, borderRadius: Math.round(16 * t.scale), border: `2px solid ${t.primary}` },
    motion: { preset: 'zoom', durationFrames: 16, staggerFrames: 5 },
    children: [
      { id: baseId + '-headline', kind: 'text', content: { text: headline }, typography: { family: t.displayFont, sizePx: Math.max(22, Math.round(52 * t.scale)), lineHeight: 1.15, fitToBox: true, minSizePx: 18 }, transform: { x: Math.round(36 * t.scale), y: Math.round(48 * t.scale), width: Math.round(t.innerWidth * 0.62), height: Math.round(104 * t.scale) }, style: { color: t.text }, motion: { preset: 'fade-up', durationFrames: 14 } },
      { id: baseId + '-btn', kind: 'text', content: { text: buttonLabel }, typography: { family: t.displayFont, sizePx: Math.max(18, Math.round(30 * t.scale)), lineHeight: 1.2, alignment: 'center', fitToBox: true, minSizePx: 18 }, transform: { x: Math.round(t.innerWidth * 0.68), y: Math.round(58 * t.scale), width: Math.round(t.innerWidth * 0.28), height: Math.round(84 * t.scale) }, style: { backgroundColor: t.accent, color: '#0f172a', borderRadius: Math.round(12 * t.scale), textAlign: 'center', verticalAlign: 'middle' }, motion: { preset: 'zoom', durationFrames: 14 } }
    ]
  };
}

export function buildStatCalloutComponent({ id = 'stat-callout', value, label, brand, canvas, durationFrames = 90, startFrame = 0 } = {}) {
  if (!value || !label) throw new Error('statCallout requires non-empty value and label strings.');
  const t = tokensFrom(brand, canvas);
  const baseId = safeId(id);
  const boxW = Math.min(t.innerWidth, Math.round(560 * t.scale));
  const boxH = Math.round(240 * t.scale);
  return {
    id: baseId, kind: 'composite', engineHint: 'hyperframes', startFrame, durationFrames,
    transform: { x: Math.round((t.width - boxW) / 2), y: Math.round((t.height - boxH) / 2), width: boxW, height: boxH },
    style: { backgroundColor: t.surface, borderRadius: Math.round(14 * t.scale) },
    motion: { preset: 'fade-up', staggerFrames: 6, durationFrames: 16 },
    children: [
      { id: baseId + '-value', kind: 'text', content: { text: String(value) }, typography: { family: t.displayFont, sizePx: Math.max(32, Math.round(108 * t.scale)), lineHeight: 1.0, alignment: 'center', fitToBox: true, minSizePx: 24 }, transform: { x: Math.round(24 * t.scale), y: Math.round(28 * t.scale), width: boxW - Math.round(48 * t.scale), height: Math.round(120 * t.scale) }, style: { color: t.accent, textAlign: 'center', verticalAlign: 'middle' }, motion: { preset: 'zoom', durationFrames: 14 } },
      { id: baseId + '-label', kind: 'text', content: { text: String(label) }, typography: { family: t.bodyFont, sizePx: Math.max(18, Math.round(30 * t.scale)), lineHeight: 1.2, alignment: 'center', fitToBox: true, minSizePx: 18 }, transform: { x: Math.round(24 * t.scale), y: Math.round(156 * t.scale), width: boxW - Math.round(48 * t.scale), height: Math.round(60 * t.scale) }, style: { color: t.text, textAlign: 'center', verticalAlign: 'middle' }, motion: { preset: 'fade', durationFrames: 14 } }
    ]
  };
}

export function buildQuoteCardComponent({ id = 'quote-card', quote, attribution = '', brand, canvas, durationFrames = 90, startFrame = 0 } = {}) {
  if (!quote || typeof quote !== 'string') throw new Error('quoteCard requires a non-empty quote string.');
  const t = tokensFrom(brand, canvas);
  const baseId = safeId(id);
  const boxH = Math.round(280 * t.scale);
  return {
    id: baseId, kind: 'composite', engineHint: 'hyperframes', startFrame, durationFrames,
    transform: { x: t.marginX, y: Math.round((t.height - boxH) / 2), width: t.innerWidth, height: boxH },
    style: { backgroundColor: t.surface, borderRadius: Math.round(14 * t.scale) },
    motion: { preset: 'fade', staggerFrames: 8, durationFrames: 16 },
    children: [
      { id: baseId + '-quote', kind: 'text', content: { text: `“${quote}”` }, typography: { family: t.displayFont, sizePx: Math.max(22, Math.round(48 * t.scale)), lineHeight: 1.22, alignment: 'center', fitToBox: true, minSizePx: 18 }, transform: { x: Math.round(48 * t.scale), y: Math.round(42 * t.scale), width: t.innerWidth - Math.round(96 * t.scale), height: Math.round(150 * t.scale) }, style: { color: t.text, textAlign: 'center', verticalAlign: 'middle' }, motion: { preset: 'fade-up', durationFrames: 16 } },
      ...(attribution ? [{ id: baseId + '-attr', kind: 'text', content: { text: `— ${attribution}` }, typography: { family: t.bodyFont, sizePx: Math.max(18, Math.round(26 * t.scale)), lineHeight: 1.2, alignment: 'center', fitToBox: true, minSizePx: 18 }, transform: { x: Math.round(48 * t.scale), y: Math.round(202 * t.scale), width: t.innerWidth - Math.round(96 * t.scale), height: Math.round(50 * t.scale) }, style: { color: t.primary, textAlign: 'center' }, motion: { preset: 'fade', durationFrames: 14 } }] : [])
    ]
  };
}

export const COMPONENT_LIBRARY = Object.freeze({
  'title-card': buildTitleCardComponent,
  'lower-third': buildLowerThirdComponent,
  'cta-banner': buildCtaBannerComponent,
  'stat-callout': buildStatCalloutComponent,
  'quote-card': buildQuoteCardComponent
});

export function buildDesignComponent(name, props = {}) {
  const builder = COMPONENT_LIBRARY[String(name || '').trim()];
  if (!builder) throw new Error('Unknown design component: ' + name + '. Supported: ' + Object.keys(COMPONENT_LIBRARY).join(', ') + '.');
  return builder(props);
}
