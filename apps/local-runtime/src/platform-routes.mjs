import { spawnSync } from 'node:child_process';
import { createAdapterRegistry } from '../../../packages/adapter-registry/src/index.mjs';
import { getCreativeAdapters } from '../../../packages/creative-adapters/src/index.mjs';
import { createAgentProfileStore, createSkillsRegistry } from '../../../packages/agent-harness/src/index.mjs';
import { resolveCraftCommand } from '../../../packages/craft-mcp-client/src/index.mjs';
import { resolveBlenderCommand } from '../../../scripts/software-detect.mjs';
import { probeMediaExecutableVersion } from '../../../packages/ffmpeg/src/resolve.mjs';
import { MOTION_RENDER_NAME, MOTION_RENDER_VERSION, resolveChromiumExecutable } from '../../../packages/render-manager/src/motion-render.mjs';

// Phase 5 modular route handler for Integrations, Scoped Skills Registry, and
// Agent Profiles. Extracted from server.mjs to avoid bloating the runtime file.

function probeBinaryVersion(executable, args = ['-version']) {
  const res = spawnSync(executable, args, { shell: false, windowsHide: true, encoding: 'utf8', timeout: 5000 });
  if (res.error || res.status !== 0) return null;
  return (String(res.stdout || res.stderr || '').split(/\r?\n/)[0] || '').trim() || 'available';
}

function makeHealthProbes() {
  return {
    'motion.hyperframes': async () => {
      const browser = await resolveChromiumExecutable();
      return browser
        ? { healthy: true, version: `${MOTION_RENDER_NAME}@${MOTION_RENDER_VERSION}`, details: `${browser.source}: ${browser.path}` }
        : { healthy: false, missingDependency: true, details: 'No Chromium/Chrome/Edge executable found for motion-render.' };
    },
    'motion.gsap': async () => ({ healthy: true, details: 'GSAP npm package bundled in workspace.' }),
    'motion.threejs': async () => ({ healthy: true, details: 'Three.js npm package bundled in workspace.' }),
    'motion.ffmpeg': async () => {
      const ff = probeMediaExecutableVersion('ffmpeg');
      const fp = probeMediaExecutableVersion('ffprobe');
      if (ff.available && fp.available) {
        return { healthy: true, version: ff.version, details: `${ff.executable} (${ff.source}); ffprobe: ${fp.executable} (${fp.source})` };
      }
      const missing = [!ff.available && (ff.hint || 'ffmpeg missing'), !fp.available && (fp.hint || 'ffprobe missing')].filter(Boolean).join(' ');
      return { healthy: false, missingDependency: true, details: missing };
    },
    'motion.blender': async () => {
      const cmd = resolveBlenderCommand();
      if (!cmd) return { healthy: false, missingDependency: true, details: 'Blender not found.' };
      const version = probeBinaryVersion(cmd, ['--version']);
      return version
        ? { healthy: true, version, details: cmd }
        : { healthy: false, missingDependency: true, details: 'Blender binary failed version probe: ' + cmd };
    },
    'motion.effectcraft': async () => {
      const resolved = resolveCraftCommand({ app: 'effectcraft' });
      if (resolved) return { healthy: true, version: resolved.version || undefined, details: resolved.path || resolved.command || 'Found' };
      return { healthy: false, missingDependency: true, details: 'effectcraft-cli not found.' };
    },
    'motion.filmcraft': async () => {
      const resolved = resolveCraftCommand({ app: 'filmcraft' });
      if (resolved) return { healthy: true, version: resolved.version || undefined, details: resolved.path || resolved.command || 'Found' };
      return { healthy: false, missingDependency: true, details: 'filmcraft-cli not found.' };
    }
  };
}

export function createPlatformRoutes({ configDir, skillsRoot, send, readJson }) {
  const adapterRegistry = createAdapterRegistry({
    ...(configDir ? { configDir } : {}),
    healthProbes: makeHealthProbes()
  });
  for (const adapter of getCreativeAdapters()) {
    adapterRegistry.register(adapter, { overwrite: true });
  }
  const skillsRegistry = createSkillsRegistry({
    skillsRoot,
    ...(configDir ? { configDir } : {})
  });
  const profileStore = createAgentProfileStore({ ...(configDir ? { configDir } : {}) });
  let initialized = false;

  async function ensureInit() {
    if (initialized) return;
    await Promise.all([
      adapterRegistry.loadSettings().catch(() => {}),
      skillsRegistry.loadSettings().catch(() => {})
    ]);
    initialized = true;
  }

  return {
    adapterRegistry,
    skillsRegistry,
    profileStore,
    async handle(req, res, pathname, url) {
      if (
        !pathname.startsWith('/api/integrations') &&
        !pathname.startsWith('/api/agent-profiles') &&
        !pathname.startsWith('/api/skills/registry') &&
        !pathname.startsWith('/api/skills/preview-selection') &&
        !/^\/api\/skills\/[a-z0-9][a-z0-9-]{1,63}\/(toggle|instructions|override)$/.test(pathname)
      ) {
        return false;
      }

      await ensureInit();
      const projectId = url.searchParams.get('projectId') || null;
      const threadId = url.searchParams.get('threadId') || null;

      // ---- Integrations (Adapter Registry) ----
      if (req.method === 'GET' && pathname === '/api/integrations') {
        return send(res, 200, {
          adapters: adapterRegistry.list({ projectId, threadId }),
          capabilities: adapterRegistry.listCapabilities({ projectId, threadId }),
          extensionCatalog: adapterRegistry.listExtensionCatalog()
        }), true;
      }
      const intActionMatch = /^\/api\/integrations\/([a-z0-9][a-z0-9.-]{1,63})\/(toggle|config|health|override)$/.exec(pathname);
      if (intActionMatch && req.method === 'POST') {
        const [, id, action] = intActionMatch;
        const body = await readJson(req).catch(() => ({}));
        if (action === 'toggle') {
          const adapter = await adapterRegistry.setEnabled(id, Boolean(body.enabled), { scope: body.scope || 'global', scopeId: body.scopeId || null });
          return send(res, 200, { adapter, adapters: adapterRegistry.list({ projectId: body.projectId || projectId, threadId: body.threadId || threadId }) }), true;
        }
        if (action === 'override') {
          const adapter = await adapterRegistry.clearOverride(id, { scope: body.scope || 'project', scopeId: body.scopeId || null });
          return send(res, 200, { adapter }), true;
        }
        if (action === 'config') {
          const adapter = await adapterRegistry.setConfig(id, body.config || {});
          return send(res, 200, { adapter }), true;
        }
        if (action === 'health') {
          const health = await adapterRegistry.checkHealth(id);
          return send(res, 200, { id, health, adapter: adapterRegistry.get(id, { projectId, threadId }) }), true;
        }
      }
      if (req.method === 'POST' && pathname === '/api/integrations/health-all') {
        const results = await adapterRegistry.checkAllHealth();
        return send(res, 200, { results, adapters: adapterRegistry.list({ projectId, threadId }) }), true;
      }

      // ---- Skills Registry (3-scope toggles, custom instructions, dynamic selection preview) ----
      if (req.method === 'GET' && pathname === '/api/skills/registry') {
        return send(res, 200, {
          skills: await skillsRegistry.list({ projectId, threadId }),
          executionLog: skillsRegistry.getExecutionLog()
        }), true;
      }
      if (req.method === 'POST' && pathname === '/api/skills/preview-selection') {
        const body = await readJson(req).catch(() => ({}));
        const enabledAdapters = adapterRegistry.list({ projectId: body.projectId || projectId, threadId: body.threadId || threadId, onlyEnabled: true }).map(a => a.id);
        const selection = await skillsRegistry.selectSkillsForTask({
          task: String(body.task || ''),
          projectId: body.projectId || projectId,
          threadId: body.threadId || threadId,
          explicitSkills: Array.isArray(body.explicitSkills) ? body.explicitSkills : [],
          excludedSkills: Array.isArray(body.excludedSkills) ? body.excludedSkills : [],
          enabledAdapters
        });
        return send(res, 200, { ...selection, enabledAdapters }), true;
      }
      const skillExtMatch = /^\/api\/skills\/([a-z0-9][a-z0-9-]{1,63})\/(toggle|instructions|override)$/.exec(pathname);
      if (skillExtMatch) {
        const [, id, action] = skillExtMatch;
        const body = await readJson(req).catch(() => ({}));
        if (action === 'toggle' && req.method === 'POST') {
          const skill = await skillsRegistry.setEnabled(id, Boolean(body.enabled), { scope: body.scope || 'global', scopeId: body.scopeId || null });
          return send(res, 200, { skill }), true;
        }
        if (action === 'override' && req.method === 'POST') {
          const skill = await skillsRegistry.clearOverride(id, { scope: body.scope || 'project', scopeId: body.scopeId || null });
          return send(res, 200, { skill }), true;
        }
        if (action === 'instructions' && (req.method === 'PUT' || req.method === 'POST')) {
          const custom = await skillsRegistry.setCustomInstructions(id, body.text ?? '', { scope: body.scope || 'global', scopeId: body.scopeId || null });
          return send(res, 200, { id, customInstructions: custom }), true;
        }
      }

      // ---- Agent Profiles ----
      if (req.method === 'GET' && pathname === '/api/agent-profiles') {
        return send(res, 200, { profiles: await profileStore.list() }), true;
      }
      if (req.method === 'POST' && pathname === '/api/agent-profiles') {
        const body = await readJson(req);
        const profile = await profileStore.save(body);
        return send(res, 201, { profile, profiles: await profileStore.list() }), true;
      }
      const profMatch = /^\/api\/agent-profiles\/([a-z0-9][a-z0-9-]{1,63})$/.exec(pathname);
      if (profMatch && req.method === 'PUT') {
        const body = await readJson(req);
        const profile = await profileStore.save({ ...body, id: profMatch[1] });
        return send(res, 200, { profile, profiles: await profileStore.list() }), true;
      }
      if (profMatch && req.method === 'DELETE') {
        const resDel = await profileStore.remove(profMatch[1]);
        return send(res, 200, { ...resDel, profiles: await profileStore.list() }), true;
      }

      return false;
    }
  };
}
