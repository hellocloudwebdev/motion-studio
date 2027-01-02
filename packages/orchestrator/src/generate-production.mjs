import { randomBytes } from 'node:crypto';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { routeScenes, validateProject } from '../../core/src/index.mjs';
import { buildCreativeWorkflow, createProductionBrief } from '../../production-planning/src/index.mjs';
import { compilePlanningArtifacts, validatePlanningArtifacts } from '../../production-planning/src/artifacts.mjs';
import { evaluateHostReadiness } from './host-readiness.mjs';
import { buildExecutionGraph, validateExecutionGraph } from './index.mjs';

// Blank-workspace natural-language production compiler (Phase 3).
// Transforms a raw idea into a validated Canonical Video IR project, planning
// artifacts, execution graph, and honest host readiness report without
// inventing factual claims or pretending unavailable engines are ready.

const PROJECT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

function slugProjectId(idea) {
  const base = String(idea || 'video-project')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return (base || 'video-project') + '-' + randomBytes(2).toString('hex');
}

function inferDefaultsFromIdea(idea, options = {}) {
  const text = String(idea || '').toLowerCase();
  const assumptions = [];
  let aspectRatio = options.aspectRatio || null;
  if (!aspectRatio) {
    aspectRatio = /\b(reel|reels|short|shorts|tiktok|vertical|9:16)\b/.test(text) ? '9:16' : '16:9';
    assumptions.push(`Aspect ratio defaulted to ${aspectRatio}.`);
  }
  let durationSeconds = options.durationSeconds ?? null;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    const match = /\b(\d{1,3})\s*(?:s|sec|secs|second|seconds)\b/.exec(text);
    durationSeconds = match ? Math.max(5, Math.min(180, Number(match[1]))) : 15;
    assumptions.push(match ? `Duration parsed from prompt: ${durationSeconds}s.` : `Duration defaulted to ${durationSeconds}s.`);
  }
  let language = options.language || null;
  if (!language) {
    language = /\b(hinglish|hindi)\b/.test(text) ? 'hi-Latn' : 'en';
    assumptions.push(`Language defaulted to ${language}.`);
  }
  const platform = options.platform || (aspectRatio === '9:16' ? 'instagram-reels' : 'youtube');
  const audience = options.audience || 'General audience';
  const purpose = options.purpose || String(idea).trim().slice(0, 160);
  const fps = Number.isInteger(options.fps) && options.fps > 0 ? options.fps : 30;
  return { aspectRatio, durationSeconds: Math.round(durationSeconds), language, platform, audience, purpose, fps, assumptions };
}

function splitBeats(totalFrames, count = 3) {
  const base = Math.floor(totalFrames / count);
  const rem = totalFrames - base * count;
  return Array.from({ length: count }, (_, idx) => base + (idx === count - 1 ? rem : 0));
}

function makeTextLayer(id, text, { y = '45%', fontSize = 68, color = '#f4f6f8', startFrame = 0, durationFrames }) {
  return {
    id,
    kind: 'text',
    engine: 'hyperframes',
    startFrame,
    durationFrames,
    position: { x: '50%', y, anchor: 'center' },
    typography: { fontFamily: 'Inter', sizePx: fontSize, fontWeight: 700, color },
    content: { text, fontFamily: 'Inter', fontSize, fontWeight: 700, color }
  };
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function generateProductionFromIdea(idea, options = {}) {
  if (typeof idea !== 'string' || !idea.trim()) {
    throw new Error('A non-empty video idea is required to start blank-workspace production.');
  }
  const cleanIdea = idea.trim().slice(0, 2000);
  const defaults = inferDefaultsFromIdea(cleanIdea, options);
  const projectId = options.projectId && PROJECT_ID_RE.test(options.projectId)
    ? options.projectId
    : slugProjectId(cleanIdea);

  const brief = createProductionBrief({
    id: projectId,
    idea: cleanIdea,
    audience: defaults.audience,
    purpose: defaults.purpose,
    durationSeconds: defaults.durationSeconds,
    language: defaults.language,
    platform: defaults.platform,
    aspectRatio: defaults.aspectRatio,
    references: Array.isArray(options.references) ? options.references : [],
    suppliedAssets: Array.isArray(options.suppliedAssets) ? options.suppliedAssets : [],
    constraints: Array.isArray(options.constraints) ? options.constraints : []
  });
  brief.title = options.title || cleanIdea.slice(0, 72);
  brief.frameRate = { numerator: defaults.fps, denominator: 1 };

  const workflow = buildCreativeWorkflow(brief);
  const totalFrames = Math.round(brief.durationSeconds * defaults.fps);
  const [f1, f2, f3] = splitBeats(totalFrames, 3);
  const isVertical = brief.aspectRatio === '9:16';
  const headlineSize = isVertical ? 68 : 76;
  const subSize = isVertical ? 36 : 38;

  const creativeDirection = {
    concept: options.concept || `Focused ${brief.durationSeconds}s visual narrative: ${cleanIdea.slice(0, 120)}`,
    message: options.message || cleanIdea.slice(0, 140),
    mood: Array.isArray(options.mood) && options.mood.length ? options.mood : ['clear', 'modern', 'crisp'],
    visualDirection: isVertical ? 'High-contrast vertical safe-zone composition with kinetic type.' : 'Clean 16:9 editorial hierarchy with bold typographic beats.'
  };

  const script = {
    narration: `${cleanIdea}. Here is the core takeaway in three quick beats. Save this and follow for more.`,
    narrationSegments: [
      { id: 'seg-1', text: cleanIdea.slice(0, 120), sceneId: 'scene-01' },
      { id: 'seg-2', text: 'Here is what matters most and how it works.', sceneId: 'scene-02' },
      { id: 'seg-3', text: 'Save this and share it with your team.', sceneId: 'scene-03' }
    ],
    onScreenCopy: [
      cleanIdea.slice(0, 48),
      'Key Takeaway',
      'Watch Next'
    ],
    cta: 'Follow for more'
  };

  const designSystem = {
    colors: { background: '#111418', primary: '#f4f6f8', accent: '#2d6a47', secondary: '#5ab583' },
    fonts: [{ family: 'Inter', weights: [400, 700], fallback: 'system-ui, sans-serif' }],
    safeAreaPercent: isVertical ? 14 : 6,
    rules: ['Maintain >= 4.5:1 contrast', 'Keep text inside safe areas', 'Integer-frame timing only']
  };

  const storyboard = {
    scenes: [
      {
        id: 'scene-01', name: 'Hook', intent: 'Capture attention immediately', durationFrames: f1,
        transitionIn: 'cut', transitionOut: 'cut',
        camera: { movement: 'push-in', framing: 'center' },
        layers: [makeTextLayer('hook-title', cleanIdea.slice(0, 44), { y: '48%', fontSize: headlineSize, durationFrames: f1 })],
        audioCueHints: [{ kind: 'narration', description: script.narrationSegments[0].text, offsetFrames: 0 }]
      },
      {
        id: 'scene-02', name: 'Core Beat', intent: 'Deliver the main idea clearly', durationFrames: f2,
        transitionIn: 'cut', transitionOut: 'cut',
        camera: { movement: 'static', framing: 'center' },
        layers: [makeTextLayer('body-title', 'Key Takeaway', { y: '44%', fontSize: headlineSize, durationFrames: f2 }), makeTextLayer('body-sub', cleanIdea.slice(0, 64), { y: '56%', fontSize: subSize, color: '#cbd5e1', durationFrames: f2 })],
        audioCueHints: [{ kind: 'narration', description: script.narrationSegments[1].text, offsetFrames: 0 }]
      },
      {
        id: 'scene-03', name: 'CTA', intent: 'Close with a clear call to action', durationFrames: f3,
        transitionIn: 'cut', transitionOut: 'cut',
        camera: { movement: 'static', framing: 'center' },
        layers: [makeTextLayer('cta-title', script.cta, { y: '48%', fontSize: headlineSize, color: '#5ab583', durationFrames: f3 })],
        audioCueHints: [{ kind: 'narration', description: script.narrationSegments[2].text, offsetFrames: 0 }]
      }
    ]
  };

  const planning = { brief, creativeDirection, script, storyboard, designSystem };
  const planningCheck = validatePlanningArtifacts(planning);
  if (!planningCheck.valid) {
    const err = new Error('Generated planning artifacts failed validation: ' + planningCheck.issues.map(i => i.code).join(', '));
    err.issues = planningCheck.issues;
    throw err;
  }

  const compiled = compilePlanningArtifacts(planning);
  const project = compiled.project;
  const irCheck = validateProject(project);
  if (!irCheck.valid) {
    const err = new Error('Compiled Canonical Video IR failed validation.');
    err.issues = irCheck.issues;
    throw err;
  }

  const routing = routeScenes(project);
  const executionGraph = buildExecutionGraph(routing);
  const graphCheck = validateExecutionGraph(executionGraph);
  if (!graphCheck.valid) {
    throw new Error('Execution graph validation failed: ' + graphCheck.errors.map(e => e.code).join(', '));
  }
  const hostReadiness = evaluateHostReadiness(routing, options.hostChecks || {});

  let projectRoot = null;
  let projectFile = null;
  if (options.projectsRoot) {
    const resolvedBase = path.resolve(options.projectsRoot);
    projectRoot = path.resolve(resolvedBase, projectId);
    const rel = path.relative(resolvedBase, projectRoot);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Generated project path escaped projectsRoot.');
    }
    projectFile = path.join(projectRoot, 'project.json');
    await writeJsonAtomic(projectFile, project);
    await writeJsonAtomic(path.join(projectRoot, 'planning', 'brief.json'), brief);
    await writeJsonAtomic(path.join(projectRoot, 'planning', 'workflow.json'), workflow);
    await writeJsonAtomic(path.join(projectRoot, 'planning', 'creative-direction.json'), creativeDirection);
    await writeJsonAtomic(path.join(projectRoot, 'planning', 'script.json'), script);
    await writeJsonAtomic(path.join(projectRoot, 'planning', 'storyboard.json'), storyboard);
    await writeJsonAtomic(path.join(projectRoot, 'planning', 'design-system.json'), designSystem);
  }

  return {
    projectId,
    projectRoot,
    projectFile,
    project,
    brief,
    workflow,
    planning,
    routing,
    executionGraph,
    hostReadiness,
    assumptions: defaults.assumptions
  };
}
