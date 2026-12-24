export function runProjectQA(project, routePlan = null, { requireAssetChecksums = false } = {}) {
  const defects = [];
  const add = (category, severity, code, description, sceneId = null, repairOwner = 'executive-producer', timeRangeFrames = null) => defects.push({
    defectId: `qa-${String(defects.length + 1).padStart(3, '0')}`, category, severity, code, description, sceneId,
    timeRangeFrames, repairOwner, retestRequired: true
  });
  if (!project || !project.project) return { passed: false, defects: [{ defectId: 'qa-001', category: 'structure', severity: 'critical', code: 'PROJECT_MISSING', description: 'No valid project object was provided.', sceneId: null, timeRangeFrames: null, repairOwner: 'executive-producer', retestRequired: true }] };
  const canvasW = Number(project.project.canvas?.width);
  const canvasH = Number(project.project.canvas?.height);
  const validAlignments = new Set(['left', 'center', 'right', 'justify']);
  let prevEndFrame = 0;
  for (const scene of project.scenes || []) {
    const sceneStart = Number.isInteger(scene.startFrame) ? scene.startFrame : prevEndFrame;
    const sceneDur = Number(scene.durationFrames) || 0;
    if (Number.isInteger(scene.startFrame) && scene.startFrame > prevEndFrame) {
      add('continuity', 'low', 'SCENE_CONTINUITY_GAP', `Scene ${scene.id} starts at frame ${scene.startFrame} after previous end frame ${prevEndFrame}.`, scene.id, 'editorial-producer', { startFrame: prevEndFrame, endFrame: scene.startFrame });
    } else if (Number.isInteger(scene.startFrame) && scene.startFrame < prevEndFrame) {
      add('continuity', 'high', 'SCENE_OVERLAP', `Scene ${scene.id} starts at frame ${scene.startFrame} before previous scene ended at frame ${prevEndFrame}.`, scene.id, 'editorial-producer', { startFrame: scene.startFrame, endFrame: prevEndFrame });
    }
    if (scene.transition?.durationFrames !== undefined && sceneDur > 0 && Number(scene.transition.durationFrames) >= sceneDur) {
      add('continuity', 'medium', 'SCENE_TRANSITION_EXCEEDS_DURATION', `Scene ${scene.id} transition duration (${scene.transition.durationFrames}f) meets or exceeds scene duration (${sceneDur}f).`, scene.id, 'motion-designer');
    }
    prevEndFrame = Math.max(prevEndFrame, sceneStart + sceneDur);

    const textBoxes = [];
    for (const layer of scene.layers || []) {
      const box = layer.transform || layer.layout || null;
      const bx = Number(box?.x), by = Number(box?.y), bw = Number(box?.width), bh = Number(box?.height);
      const hasBox = box && Number.isFinite(bx) && Number.isFinite(by) && Number.isFinite(bw) && Number.isFinite(bh);
      if (hasBox && Number.isFinite(canvasW) && Number.isFinite(canvasH) && ['text', 'shape', 'image', 'video', 'chart'].includes(layer.kind)) {
        if (bx < 0 || by < 0 || bx + bw > canvasW || by + bh > canvasH) {
          add('visual', 'medium', 'LAYER_OUT_OF_BOUNDS', `Layer ${layer.id} extends outside the ${canvasW}x${canvasH} canvas.`, scene.id, 'motion-designer');
        }
      }
      if (layer.kind === 'text') {
        if (!layer.typography?.family) add('typography', 'high', 'FONT_UNSPECIFIED', `Text layer ${layer.id} has no explicit font family. Silent font substitution is prohibited.`, scene.id, 'typography-specialist');
        if (layer.typography?.sizePx && layer.typography.sizePx < 18) add('typography', 'medium', 'TEXT_TOO_SMALL', `Text layer ${layer.id} is below the 18 px baseline footnote threshold at authored canvas size. Check legibility and intended output scale.`, scene.id, 'typography-specialist');
        if (layer.typography?.safeArea === false) add('typography', 'medium', 'TEXT_SAFE_AREA_DISABLED', `Text layer ${layer.id} is not constrained to the configured safe area.`, scene.id, 'typography-specialist');
        if (layer.typography?.alignment !== undefined && !validAlignments.has(layer.typography.alignment)) {
          add('typography', 'medium', 'TEXT_ALIGNMENT_INVALID', `Text layer ${layer.id} uses unsupported alignment "${layer.typography.alignment}".`, scene.id, 'typography-specialist');
        }
        if (hasBox && layer.typography?.sizePx) {
          const minLineHeight = Number(layer.typography.sizePx) * Number(layer.typography.lineHeight || 1.08);
          if (bh > 0 && bh < minLineHeight) {
            add('typography', 'medium', 'TEXT_CLIPPING_RISK', `Text layer ${layer.id} height (${bh}px) is smaller than one line (${Math.ceil(minLineHeight)}px).`, scene.id, 'typography-specialist');
          }
          const lStart = Number(layer.startFrame ?? 0);
          const lEnd = lStart + Number(layer.durationFrames ?? sceneDur);
          textBoxes.push({ id: layer.id, x: bx, y: by, w: bw, h: bh, start: lStart, end: lEnd });
        }
      }
      if (layer.assetId) {
        const asset = (project.assets || []).find(a => a.id === layer.assetId);
        if (!asset) add('assets', 'high', 'ASSET_REFERENCE_MISSING', `Layer ${layer.id} references missing asset ${layer.assetId}.`, scene.id, 'asset-producer');
        else if (requireAssetChecksums && asset.kind !== 'generated' && !asset.sha256) add('assets', 'low', 'ASSET_CHECKSUM_MISSING', `Referenced asset ${asset.id} has no recorded SHA-256 checksum for integrity verification.`, scene.id, 'asset-producer');
      }
    }
    for (let i = 0; i < textBoxes.length; i += 1) {
      for (let j = i + 1; j < textBoxes.length; j += 1) {
        const a = textBoxes[i], b = textBoxes[j];
        const timeOverlap = a.start < b.end && b.start < a.end;
        const boxOverlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        if (timeOverlap && boxOverlap) {
          add('visual', 'medium', 'LAYER_SPACING_OVERLAP', `Text layers ${a.id} and ${b.id} overlap in space and time.`, scene.id, 'typography-specialist', { startFrame: Math.max(a.start, b.start), endFrame: Math.min(a.end, b.end) });
        }
      }
    }
  }
  if (routePlan) for (const issue of routePlan.issues || []) add('execution', issue.severity === 'error' ? 'critical' : 'low', issue.code, issue.message, issue.sceneId || null, 'engine-router');
  const critical = defects.some(x => x.severity === 'critical' || x.severity === 'high');
  return { passed: !critical, defects, summary: { total: defects.length, critical: defects.filter(x => x.severity === 'critical').length, high: defects.filter(x => x.severity === 'high').length, medium: defects.filter(x => x.severity === 'medium').length, low: defects.filter(x => x.severity === 'low').length } };
}
