// Phase 11: Optional Remotion adapter built on Phase 3 Adapter SDK.
// License-documented: Remotion has a custom license (free for qualifying
// individuals/small teams, commercial license required for larger companies).
// Never bundled or enabled by default.

import { createRequire } from 'node:module';
import { CONTRACT_SCHEMA_VERSION, defineAdapter } from '../../adapter-sdk/src/index.mjs';

const require = createRequire(import.meta.url);

export const REMOTION_LICENSE_NOTICE =
  'Remotion uses the Remotion License (free for individuals and qualifying small teams <=3 people; paid company license required otherwise). Review https://www.remotion.dev/license before enabling for commercial use.';

export const REMOTION_ADAPTER_MANIFEST = Object.freeze({
  schemaVersion: CONTRACT_SCHEMA_VERSION,
  id: 'motion.remotion',
  engineKey: 'remotion',
  name: 'Remotion (Optional)',
  description: 'Optional React-based programmatic video renderer adapter. License-documented and disabled by default.',
  version: '1.0.0',
  category: 'renderer',
  capabilities: ['react-video', 'programmatic-video'],
  platforms: ['win32', 'darwin', 'linux'],
  dependencies: ['remotion'],
  permissions: ['workspace:read', 'workspace:write', 'process:chromium'],
  skills: [],
  tools: [],
  runtimeRequirements: { node: '>=24.0.0' },
  documentation: 'docs/PRODUCT-ROADMAP-V2.md',
  license: 'Remotion License (commercial license may apply)',
  builtin: false,
  defaultEnabled: false
});

function probeRemotion() {
  try {
    const pkg = require('remotion/package.json');
    return { installed: true, version: pkg.version || 'unknown' };
  } catch {
    return { installed: false, version: null };
  }
}

// Pure, zero-dependency Remotion Reels scaffold generator.
// Emits a deterministic 9:16 (1080x1920) composition with 3-5 word yellow-keyword
// captions strictly inside Instagram safe zones (top 250px, bottom 400px cleared).
// Does NOT install or invoke Remotion automatically — keeps license opt-in honest.
export function buildRemotionReelScaffold({
  title = 'Vertical Reel',
  width = 1080,
  height = 1920,
  fps = 30,
  durationFrames = 900,
  scenes = [],
  captions = [],
  audioFile = null
} = {}) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error('Remotion Reel scaffold requires positive integer width and height.');
  }
  if (!Number.isInteger(fps) || fps <= 0 || !Number.isInteger(durationFrames) || durationFrames <= 0) {
    throw new Error('Remotion Reel scaffold requires positive integer fps and durationFrames.');
  }
  const normalizedCaptions = (Array.isArray(captions) ? captions : []).map((c, idx) => {
    const words = Array.isArray(c?.words) ? c.words.map(String).filter(Boolean) : String(c?.text || '').trim().split(/\s+/).filter(Boolean);
    const startFrame = Number.isInteger(c?.startFrame) ? c.startFrame : Math.max(0, Math.round(Number(c?.start || 0) * fps));
    const endFrame = Number.isInteger(c?.endFrame) ? c.endFrame : Math.max(startFrame + 1, Math.round(Number(c?.end || 1) * fps));
    const keywordIndex = Number.isInteger(c?.keywordIndex) ? c.keywordIndex : (Number.isInteger(c?.kw) ? c.kw : 0);
    return { id: c?.id || `cap-${idx + 1}`, startFrame, endFrame, words, keywordIndex: Math.max(0, Math.min(Math.max(0, words.length - 1), keywordIndex)) };
  });
  const normalizedScenes = (Array.isArray(scenes) && scenes.length ? scenes : [
    { id: 'scene-01', name: title, startFrame: 0, durationFrames, backgroundColor: '#00b8c9', label: title }
  ]).map((s, idx) => ({
    id: s?.id || `scene-${String(idx + 1).padStart(2, '0')}`,
    name: String(s?.name || `Scene ${idx + 1}`),
    startFrame: Number.isInteger(s?.startFrame) ? s.startFrame : 0,
    durationFrames: Number.isInteger(s?.durationFrames) && s.durationFrames > 0 ? s.durationFrames : durationFrames,
    backgroundColor: typeof s?.backgroundColor === 'string' && /^#[0-9a-f]{3,8}$/i.test(s.backgroundColor) ? s.backgroundColor : '#1b1528',
    label: String(s?.label || s?.name || '')
  }));
  const compId = String(title).replace(/[^a-zA-Z0-9]+/g, '').slice(0, 40) || 'VerticalReel';
  const safeBottomPx = Math.round(height * (400 / 1920));
  const safeTopPx = Math.round(height * (250 / 1920));

  return {
    licenseNotice: REMOTION_LICENSE_NOTICE,
    compositionId: compId,
    files: {
      'package.json': JSON.stringify({
        name: compId.toLowerCase(),
        private: true,
        scripts: {
          studio: 'remotion studio src/index.ts',
          render: `remotion render src/index.ts ${compId} out/reel.mp4 --codec=h264 --crf=18`
        },
        dependencies: {
          react: '^19.0.0',
          'react-dom': '^19.0.0',
          remotion: '^4.0.0',
          '@remotion/captions': '^4.0.0',
          '@remotion/cli': '^4.0.0',
          '@remotion/media-utils': '^4.0.0'
        }
      }, null, 2) + '\n',
      'src/index.ts': "import { registerRoot } from 'remotion';\nimport { RemotionRoot } from './Root';\nregisterRoot(RemotionRoot);\n",
      'src/Root.tsx': [
        "import React from 'react';",
        "import { Composition } from 'remotion';",
        "import { ReelComposition } from './ReelComposition';",
        '',
        'export const RemotionRoot: React.FC = () => (',
        `  <Composition id="${compId}" component={ReelComposition} durationInFrames={${durationFrames}} fps={${fps}} width={${width}} height={${height}} />`,
        ');',
        ''
      ].join('\n'),
      'src/captions.json': JSON.stringify(normalizedCaptions, null, 2) + '\n',
      'src/scenes.json': JSON.stringify(normalizedScenes, null, 2) + '\n',
      'src/ReelComposition.tsx': [
        "import React from 'react';",
        "import { AbsoluteFill, Sequence, spring, useCurrentFrame, useVideoConfig" + (audioFile ? ', Audio, staticFile' : '') + ' } from \'remotion\';',
        "import captions from './captions.json';",
        "import scenes from './scenes.json';",
        '',
        'export const ReelComposition: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  const { fps } = useVideoConfig();',
        '  const activeCaption = captions.find(c => frame >= c.startFrame && frame < c.endFrame);',
        '  const capPop = activeCaption ? spring({ frame: frame - activeCaption.startFrame, fps, config: { damping: 14, stiffness: 180 } }) : 0;',
        '  return (',
        '    <AbsoluteFill style={{ backgroundColor: "#110d1b", fontFamily: "Arial Black, sans-serif" }}>',
        audioFile ? `      <Audio src={staticFile(${JSON.stringify(audioFile)})} />` : '      {/* Attach audioFile to include soundtrack */}',
        '      {scenes.map(s => (',
        '        <Sequence key={s.id} from={s.startFrame} durationInFrames={s.durationFrames}>',
        `          <AbsoluteFill style={{ backgroundColor: s.backgroundColor, justifyContent: "center", alignItems: "center", paddingTop: ${safeTopPx}, paddingBottom: ${safeBottomPx} }}>`,
        '            <div style={{ color: "#fff", fontSize: 64, fontWeight: 900, textAlign: "center", padding: 40 }}>{s.label}</div>',
        '          </AbsoluteFill>',
        '        </Sequence>',
        '      ))}',
        '      {activeCaption && (',
        `        <div style={{ position: "absolute", left: 48, right: 48, bottom: ${safeBottomPx + 60}, display: "flex", justifyContent: "center", transform: \`scale(\${0.86 + 0.14 * capPop})\` }}>`,
        '          <div style={{ background: "rgba(27,21,40,0.92)", border: "5px solid #fff", borderRadius: 28, padding: "20px 36px", display: "flex", gap: 16, flexWrap: "wrap", justifyContent: "center" }}>',
        '            {activeCaption.words.map((w, i) => (',
        '              <span key={i} style={{ fontSize: 52, fontWeight: 900, color: i === activeCaption.keywordIndex ? "#ffe600" : "#ffffff" }}>{w}</span>',
        '            ))}',
        '          </div>',
        '        </div>',
        '      )}',
        '    </AbsoluteFill>',
        '  );',
        '};',
        ''
      ].join('\n')
    }
  };
}

export function createRemotionAdapter({ probe = probeRemotion } = {}) {
  return defineAdapter(REMOTION_ADAPTER_MANIFEST, {
    validate(project) {
      const issues = [];
      for (const scene of project?.scenes || []) {
        if (!Number.isInteger(scene?.durationFrames) || scene.durationFrames <= 0) {
          issues.push({ code: 'REMOTION_INVALID_DURATION', message: `Scene ${scene?.id} needs positive integer durationFrames.` });
        }
      }
      return { valid: issues.length === 0, issues, licenseNotice: REMOTION_LICENSE_NOTICE };
    },
    async prepare() {
      const status = probe();
      if (!status.installed) {
        const err = new Error('Optional dependency "remotion" is not installed. ' + REMOTION_LICENSE_NOTICE);
        err.code = 'MISSING_DEPENDENCY';
        throw err;
      }
      return { ready: true, version: status.version, licenseNotice: REMOTION_LICENSE_NOTICE };
    },
    async render() {
      const status = probe();
      if (!status.installed) {
        const err = new Error('Optional dependency "remotion" is not installed.');
        err.code = 'MISSING_DEPENDENCY';
        throw err;
      }
      throw new Error('Remotion CLI execution requires explicit project-level opt-in and license acknowledgment.');
    },
    cancel() { return { cancelled: true }; },
    dispose() { return { disposed: true }; },
    async healthCheck() {
      const status = probe();
      if (status.installed) return { healthy: true, version: status.version, details: `remotion ${status.version} installed. ${REMOTION_LICENSE_NOTICE}` };
      return { healthy: false, missingDependency: true, details: `Optional "remotion" is not installed. ${REMOTION_LICENSE_NOTICE}` };
    }
  });
}
