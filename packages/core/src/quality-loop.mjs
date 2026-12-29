// Phase 13: Creative quality presets (9), honest frame-grounded visual review,
// and bounded generate -> inspect -> propose -> apply -> rerender -> compare loop.

import { heuristicCreativeCritique } from './creative-critic.mjs';
import { runVisualCritic } from './visual-critic.mjs';

export const CREATIVE_QUALITY_PRESETS = Object.freeze({
  cinematic: Object.freeze({
    id: 'cinematic', label: 'Cinematic',
    targetCutSeconds: [2.5, 5.0], safeAreaPercent: 5,
    motionTone: 'slow-push-in', contrastFloor: 4.5, maxWordsPerLine: 7,
    rubric: 'Deliberate camera moves, strong negative space, restrained type, cohesive color grade.'
  }),
  'editorial-saas': Object.freeze({
    id: 'editorial-saas', label: 'Editorial SaaS',
    targetCutSeconds: [1.8, 3.8], safeAreaPercent: 6,
    motionTone: 'crisp-ease-out', contrastFloor: 4.5, maxWordsPerLine: 8,
    rubric: 'Clean UI framing, razor-sharp hierarchy, crisp typography, clear value proposition and CTA.'
  }),
  'social-vertical': Object.freeze({
    id: 'social-vertical', label: 'Social Vertical',
    targetCutSeconds: [0.8, 2.2], safeAreaPercent: 10,
    motionTone: 'snappy-stagger', contrastFloor: 5.0, maxWordsPerLine: 5,
    rubric: 'Immediate first-second hook, large mobile-legible captions inside vertical safe zones.'
  }),
  'product-launch': Object.freeze({
    id: 'product-launch', label: 'Product Launch',
    targetCutSeconds: [1.5, 3.5], safeAreaPercent: 6,
    motionTone: 'hero-reveal', contrastFloor: 4.5, maxWordsPerLine: 6,
    rubric: 'Hero lighting, confident reveals, rhythmic escalation toward launch CTA.'
  }),
  'kinetic-type': Object.freeze({
    id: 'kinetic-type', label: 'Kinetic Typography',
    targetCutSeconds: [0.9, 2.5], safeAreaPercent: 7,
    motionTone: 'char-word-stagger', contrastFloor: 5.0, maxWordsPerLine: 5,
    rubric: 'Beat-locked word/char timing, balanced optical kerning, zero overlap or clipped descenders.'
  }),
  'minimal-luxury': Object.freeze({
    id: 'minimal-luxury', label: 'Minimal Luxury',
    targetCutSeconds: [3.0, 6.0], safeAreaPercent: 8,
    motionTone: 'glide-sine', contrastFloor: 4.5, maxWordsPerLine: 5,
    rubric: 'Ample breathing room, subtle motion curves, restrained palette and serif/sans poise.'
  }),
  documentary: Object.freeze({
    id: 'documentary', label: 'Documentary',
    targetCutSeconds: [2.5, 5.5], safeAreaPercent: 6,
    motionTone: 'steady-subtle', contrastFloor: 4.5, maxWordsPerLine: 9,
    rubric: 'Clear narrative pacing, unobtrusive lower-thirds, accurate subtitles and natural loudness.'
  }),
  'playful-brand': Object.freeze({
    id: 'playful-brand', label: 'Playful Brand',
    targetCutSeconds: [1.2, 2.8], safeAreaPercent: 6,
    motionTone: 'spring-back-out', contrastFloor: 4.5, maxWordsPerLine: 6,
    rubric: 'Energetic anticipation/follow-through, bold color contrast, cohesive geometric motifs.'
  }),
  'data-story': Object.freeze({
    id: 'data-story', label: 'Data Story',
    targetCutSeconds: [2.2, 4.5], safeAreaPercent: 6,
    motionTone: 'progressive-chart', contrastFloor: 4.5, maxWordsPerLine: 8,
    rubric: 'Legible chart labels, progressive reveal aligned to narration, one clear insight per scene.'
  })
});

export function listCreativeQualityPresets() {
  return Object.values(CREATIVE_QUALITY_PRESETS);
}

export async function runFrameGroundedReview({
  project,
  frames = [],
  presetId = 'editorial-saas',
  imageCapableProvider = null,
  signal
} = {}) {
  const preset = CREATIVE_QUALITY_PRESETS[presetId];
  if (!preset) {
    throw new Error(`Unknown creative quality preset: ${String(presetId)}. Supported: ${Object.keys(CREATIVE_QUALITY_PRESETS).join(', ')}.`);
  }
  const fallback = heuristicCreativeCritique({ project });
  if (typeof imageCapableProvider !== 'function') {
    return {
      status: 'unavailable',
      reason: 'no-image-capable-provider',
      preset: preset.id,
      advisoryOnly: true,
      canOverrideDeterministicGates: false,
      message: 'No image-capable provider configured; returning deterministic IR creative critique only (pixels were not inspected).',
      frameCount: Array.isArray(frames) ? frames.length : 0,
      deterministicFallback: fallback
    };
  }
  if (!Array.isArray(frames) || frames.length === 0) {
    return {
      status: 'unavailable',
      reason: 'no-rendered-frames',
      preset: preset.id,
      advisoryOnly: true,
      canOverrideDeterministicGates: false,
      message: 'No rendered frames provided for visual inspection; returning deterministic IR creative critique only.',
      frameCount: 0,
      deterministicFallback: fallback
    };
  }
  const review = await runVisualCritic({
    provider: imageCapableProvider,
    frames,
    projectBrief: `${project?.project?.objective || ''}\nPreset: ${preset.label} — ${preset.rubric}`,
    signal
  });
  return {
    status: 'inspected',
    preset: preset.id,
    advisoryOnly: true,
    canOverrideDeterministicGates: false,
    frameCount: frames.length,
    visualReview: review,
    deterministicFallback: fallback
  };
}

// Bounded generate -> inspect -> propose -> apply -> rerender -> compare loop.
// Ceiling is strictly <= 3 cycles to prevent runaway token/render loops.
export async function runQualityImprovementLoop({
  initialProject,
  inspect,
  propose,
  apply,
  rerender,
  compare,
  maxCycles = 2
} = {}) {
  const ceiling = Math.max(1, Math.min(3, Math.floor(Number(maxCycles) || 2)));
  let currentProject = structuredClone(initialProject);
  const cycles = [];
  let stopReason = 'max-cycles-reached';

  for (let cycle = 1; cycle <= ceiling; cycle += 1) {
    const inspection = await inspect(currentProject, { cycle });
    if (inspection?.passed === true) {
      cycles.push({ cycle, status: 'passed', inspection });
      stopReason = 'converged';
      break;
    }
    const proposal = await propose(currentProject, inspection, { cycle });
    if (!proposal || (Array.isArray(proposal.ops) && proposal.ops.length === 0)) {
      cycles.push({ cycle, status: 'no-proposal', inspection });
      stopReason = 'no-further-proposals';
      break;
    }
    const applied = await apply(currentProject, proposal, { cycle });
    const nextProject = applied?.project || currentProject;
    const render = rerender ? await rerender(nextProject, { cycle }) : null;
    const comparison = compare ? await compare(inspection, render, { cycle, before: currentProject, after: nextProject }) : { improved: true };
    cycles.push({ cycle, status: comparison?.improved === false ? 'regressed-or-flat' : 'improved', inspection, proposalSummary: proposal.summary || null, comparison });
    if (comparison?.improved === false) {
      stopReason = 'no-improvement';
      break;
    }
    currentProject = nextProject;
  }

  return {
    cycles,
    cyclesExecuted: cycles.length,
    maxCycles: ceiling,
    stopReason,
    project: currentProject
  };
}
