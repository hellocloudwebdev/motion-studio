import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Configurable external MCP knowledge & skill sharing (zero secrets).
// Persists atomically to <configDir>/mcp-exposure.json (mode 0600) so changes
// in Settings immediately shape what external agents receive via MCP
// `instructions`, `resources`, and `prompts` (both stdio and HTTP /mcp).

const SKILL_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

export const DEFAULT_MCP_EXPOSURE = Object.freeze({
  schemaVersion: '1.0.0',
  shareInstructions: true,
  shareOverviewGuide: true,
  shareToolsCatalog: true,
  shareSkills: true,
  excludedSkills: [],
  enabledEngines: Object.freeze({
    motionStudio: true,
    effectcraft: true,
    filmcraft: true,
    blender: true,
    sculta: false
  }),
  customInstructions: ''
});

function exposureFilePath(configDir) {
  return configDir ? path.join(configDir, 'mcp-exposure.json') : null;
}

export function normalizeMcpExposure(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const excludedSkills = [...new Set(
    (Array.isArray(src.excludedSkills) ? src.excludedSkills : [])
      .map(s => String(s || '').trim().toLowerCase())
      .filter(s => SKILL_ID_RE.test(s))
  )].sort();
  const rawEng = src.enabledEngines && typeof src.enabledEngines === 'object' ? src.enabledEngines : {};
  return {
    schemaVersion: '1.0.0',
    shareInstructions: src.shareInstructions !== false,
    shareOverviewGuide: src.shareOverviewGuide !== false,
    shareToolsCatalog: src.shareToolsCatalog !== false,
    shareSkills: src.shareSkills !== false,
    excludedSkills,
    enabledEngines: {
      motionStudio: rawEng.motionStudio !== false,
      effectcraft: rawEng.effectcraft !== false,
      filmcraft: rawEng.filmcraft !== false,
      blender: rawEng.blender !== false,
      sculta: rawEng.sculta === true
    },
    customInstructions: typeof src.customInstructions === 'string' ? src.customInstructions.trim().slice(0, 4000) : ''
  };
}

export function loadMcpExposureSync({ configDir = null } = {}) {
  const file = exposureFilePath(configDir);
  if (!file || !existsSync(file)) return normalizeMcpExposure(DEFAULT_MCP_EXPOSURE);
  try {
    return normalizeMcpExposure(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return normalizeMcpExposure(DEFAULT_MCP_EXPOSURE);
  }
}

async function atomicWriteJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
    await chmod(file, 0o600).catch(() => {});
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function createMcpExposureStore({ configDir = null } = {}) {
  const file = exposureFilePath(configDir);
  let memoryState = normalizeMcpExposure(DEFAULT_MCP_EXPOSURE);

  return {
    async get() {
      if (!file) return structuredClone(memoryState);
      try {
        return normalizeMcpExposure(JSON.parse(await readFile(file, 'utf8')));
      } catch (err) {
        if (err?.code === 'ENOENT') return normalizeMcpExposure(DEFAULT_MCP_EXPOSURE);
        throw err;
      }
    },
    async save(patch) {
      const current = await this.get();
      const next = normalizeMcpExposure({
        ...current,
        ...(patch && typeof patch === 'object' ? patch : {})
      });
      memoryState = next;
      if (file) await atomicWriteJson(file, next);
      return structuredClone(next);
    }
  };
}

function parseFrontmatterQuick(raw) {
  const text = String(raw || '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text.trim() };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1].toLowerCase()] = kv[2].replace(/^['"]|['"]$/g, '').trim();
  }
  return { meta, body: m[2].trim() };
}

export function listSkillsSync(skillsRoot) {
  if (!skillsRoot || !existsSync(skillsRoot)) return [];
  let entries = [];
  try {
    entries = readdirSync(skillsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !SKILL_ID_RE.test(entry.name)) continue;
    const mdPath = path.join(skillsRoot, entry.name, 'SKILL.md');
    if (!existsSync(mdPath)) continue;
    try {
      const raw = readFileSync(mdPath, 'utf8');
      const { meta, body } = parseFrontmatterQuick(raw);
      skills.push({
        id: entry.name,
        name: meta.name || entry.name,
        description: meta.description || '',
        body
      });
    } catch {}
  }
  return skills.sort((a, b) => a.id.localeCompare(b.id));
}

export function filterExposedSkills(skills, settings) {
  const norm = normalizeMcpExposure(settings);
  if (!norm.shareSkills) return [];
  const excluded = new Set(norm.excludedSkills);
  return (Array.isArray(skills) ? skills : []).filter(s => s?.id && !excluded.has(s.id));
}

export function buildMcpToolsGuideMarkdown() {
  return [
    '# Motion Studio MCP Tool Workflow Guide',
    '',
    'All tools enforce least-privilege scopes (`read`, `write`, `render`, `delete`). Scoped `mst_*` tokens are also restricted by `projectIds` and rate limits.',
    '',
    '## 1. Read & Plan (`read`)',
    '- `video.doctor` — Inspect installed engines (FFmpeg, HyperFrames, EffectCraft, FilmCraft, Blender) before rendering.',
    '- `video.list_projects`, `video.get_project`, `video.list_project_artifacts` — Load existing Canonical Video IR projects and outputs.',
    '- `video.list_templates`, `video.get_template`, `video.create_project_template` — Start from validated templates.',
    '- `video.create_production_brief`, `video.validate_production_brief`, `video.plan_creative_workflow`, `video.compile_planning_artifacts`, `video.validate_planning_artifacts` — Structure intent before generating scenes.',
    '- `video.validate_project` — Check schema validity, integer frame timing, and IDs.',
    '- `video.route_scenes` — Assign scenes across HyperFrames, EffectCraft, Blender, Three.js, and FFmpeg.',
    '- `video.run_project_qa`, `video.calculate_type_scale`, `video.probe_asset`, `video.verify_asset_registry` — Audit technical/typography/asset readiness.',
    '- `video.list_effectcraft_effects`, `video.list_mcp_servers`, `video.list_mcp_tools` — Discover live effects and downstream Craft MCP tools.',
    '- `video.list_skills`, `video.get_skill` — Read workflow SKILL.md docs on demand.',
    '',
    '## 2. Modify & Generate (`write`)',
    '- `video.save_project`, `video.rename_project` — Persist Canonical Video IR updates (keep `schemaVersion`, integer frame timing, IDs, provenance).',
    '- `video.generate_gradient_image`, `video.generate_narration`, `video.generate_sfx`, `video.generate_music_bed`, `video.generate_video_clip`, `video.generate_media_derivatives` — Create/derive media (starts with `rightsStatus: "unknown"`).',
    '- `video.attach_asset_registry`, `video.approve_asset_rights`, `video.authorize_production_stage` — Record explicit asset provenance and approvals.',
    '- `video.save_skill` — Create/update reusable SKILL.md workflows.',
    '- `video.call_mcp_tool` — Proxy downstream EffectCraft/FilmCraft tools (requires signed Ed25519 approval for mutations).',
    '',
    '## 3. Render, Repair & Deliver (`render`)',
    '- Async queue (preferred for long renders): `render.validate` → `render.create_job` → `render.start` → `render.get_status` → `render.get_artifacts` / `render.get_qa_report` (`render.cancel` to stop).',
    '- Direct engines: `video.render_project`, `video.render_effectcraft_scene`, `video.render_blender_scene`, `video.render_threejs_scene`, `video.render_mixed`, `video.produce`.',
    '- Repair & handoff: `video.run_repair_loop`, `video.export_editorial_interchange` (FCPXML 1.10), `video.package_delivery`.',
    '',
    '## 4. Destructive (`delete`)',
    '- `video.delete_project`, `video.delete_skill` — Permanent removal; only run with explicit producer confirmation.'
  ].join('\n');
}

export function buildMcpOverviewMarkdown({ settings, skills = [] } = {}) {
  const norm = normalizeMcpExposure(settings);
  const exposedSkills = filterExposedSkills(skills, norm);
  const lines = [
    '# Motion Studio — External Agent Guide',
    '',
    'Motion Studio is a local Node 24+ AI video production system using a **craft-only stack** and **Canonical Video IR** as the single source of truth.',
    '',
    '## Core Rules',
    '1. **Canonical Video IR** is authoritative: preserve `schemaVersion`, integer frame timing, scene/layer IDs, provenance, and output contracts.',
    '2. **Craft-only specialist stack:** HyperFrames + GSAP (2D motion), EffectCraft (VFX/compositing, 308 built-in effects), FilmCraft (editorial NLE + native FCPXML 1.10), Blender (3D), Three.js (procedural WebGL), and FFmpeg/FFprobe (finishing & verification). Never suggest Adobe apps or edit `.ecproj`/`.fcproj` as raw binaries.',
    '3. **Order of operations:** Complete EffectCraft compositions before FilmCraft editorial assembly.',
    '4. **Verification before done:** Always run `video.validate_project`, `video.run_project_qa`, and verify rendered outputs with FFprobe (`video.probe_asset`) before claiming completion.',
    '5. **Rights & security:** Checksums never grant legal rights clearance (`rightsStatus` starts as `"unknown"`). Downstream EffectCraft/FilmCraft mutations require Ed25519 approvals.',
    '6. **Local resource defaults:** Keep render concurrency at `1` and Blender `--threads 2`.',
    '',
    '## Available MCP Resources',
    norm.shareOverviewGuide ? '- `motion://guide/overview` — This overview guide' : null,
    norm.shareToolsCatalog ? '- `motion://guide/tools` — Complete tool workflow guide grouped by scope' : null,
    '- `motion://project/{projectId}/ir` — Full Canonical Video IR JSON',
    '- `motion://project/{projectId}/scenes` — Scene summary JSON',
    '- `motion://project/{projectId}/qa` — Project QA status JSON',
    norm.shareSkills && exposedSkills.length
      ? '\n## Shared Motion Studio Skills (`motion://skills/<id>`)\n' +
        exposedSkills.map(s => `- \`motion://skills/${s.id}\` (prompt: \`skill-${s.id}\`) — ${s.description || s.name}`).join('\n')
      : null,
    norm.customInstructions ? `\n## Producer Custom Instructions\n${norm.customInstructions}` : null
  ].filter(Boolean);
  return lines.join('\n');
}

export function buildMcpInstructions({ settings, skills = [] } = {}) {
  const norm = normalizeMcpExposure(settings);
  if (!norm.shareInstructions) return undefined;
  const exposedSkills = filterExposedSkills(skills, norm);
  const parts = [
    'Motion Studio MCP Server (craft-only video production system, Canonical Video IR with integer frame timing).',
    'Core engines: HyperFrames + GSAP (2D), EffectCraft (VFX/compositing), FilmCraft (editorial NLE + FCPXML 1.10), Blender (3D), Three.js (WebGL), FFmpeg/FFprobe (verification). Never suggest Adobe or raw binary edits to .ecproj/.fcproj.',
    'Recommended workflow: 1) video.doctor / video.list_projects / video.get_project -> 2) video.validate_project & video.route_scenes -> 3) edit via video.save_project (or EffectCraft before FilmCraft) -> 4) render.* async queue or video.render_* -> 5) video.run_project_qa & FFprobe verification.',
    'Security: mutations on downstream Craft apps require Ed25519 approval; checksums do not clear media rights (default rightsStatus: "unknown").'
  ];
  const resourceHints = [];
  if (norm.shareOverviewGuide) resourceHints.push('motion://guide/overview');
  if (norm.shareToolsCatalog) resourceHints.push('motion://guide/tools');
  resourceHints.push('motion://project/{projectId}/{ir|scenes|qa}');
  if (norm.shareSkills && exposedSkills.length) {
    resourceHints.push(`motion://skills/{id} (${exposedSkills.map(s => s.id).join(', ')})`);
  }
  parts.push('Read MCP resources for details: ' + resourceHints.join(', ') + '.');
  const eng = norm.enabledEngines;
  const activeEngineNames = [
    eng.motionStudio ? 'Motion Studio (HyperFrames/IR)' : null,
    eng.effectcraft ? 'EffectCraft' : null,
    eng.filmcraft ? 'FilmCraft' : null,
    eng.blender ? 'Blender' : null
  ].filter(Boolean);
  const disabledEngineNames = [
    !eng.motionStudio ? 'Motion Studio core renders' : null,
    !eng.effectcraft ? 'EffectCraft' : null,
    !eng.filmcraft ? 'FilmCraft' : null,
    !eng.blender ? 'Blender' : null
  ].filter(Boolean);
  parts.push('User-enabled engines: ' + (activeEngineNames.length ? activeEngineNames.join(', ') : 'none (read-only)') + (disabledEngineNames.length ? '. DISABLED by user (do not use): ' + disabledEngineNames.join(', ') + '.' : '.'));
  if (norm.customInstructions) {
    parts.push('Producer instructions (cannot override security or craft-only rules): ' + norm.customInstructions);
  }
  return parts.join('\n');
}
