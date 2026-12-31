// Phase 12 modular runtime routes for scoped MCP tokens, rate-limit/audit log,
// external agent skill/guide exposure settings, motion:// resources, prompt
// templates, and client verification snippets.

import {
  MCP_PROMPT_TEMPLATES,
  createMcpGovernance,
  listMcpResources,
  readMcpResource,
  renderMcpPrompt
} from '../../../packages/orchestrator/src/mcp-governance.mjs';
import {
  buildMcpInstructions,
  buildMcpOverviewMarkdown,
  buildMcpToolsGuideMarkdown,
  createMcpExposureStore,
  filterExposedSkills,
  listSkillsSync
} from '../../../packages/orchestrator/src/mcp-exposure.mjs';

export function createMcpEcosystemRoutes({ configDir, projectsRoot, skillsRoot = null, runtimeBaseUrl = 'http://127.0.0.1:47831', send, readJson }) {
  const governance = createMcpGovernance({ configDir });
  const exposureStore = createMcpExposureStore({ configDir });

  return {
    governance,
    exposureStore,
    async handle(req, res, pathname, url) {
      if (
        !pathname.startsWith('/api/mcp/tokens') &&
        !pathname.startsWith('/api/mcp/audit') &&
        !pathname.startsWith('/api/mcp/resources') &&
        !pathname.startsWith('/api/mcp/prompts') &&
        pathname !== '/api/mcp/exposure' &&
        pathname !== '/api/mcp/client-guides'
      ) {
        return false;
      }

      if (req.method === 'GET' && pathname === '/api/mcp/exposure') {
        const settings = await exposureStore.get();
        const skills = listSkillsSync(skillsRoot);
        return send(res, 200, {
          settings,
          availableSkills: skills.map(({ id, name, description }) => ({ id, name, description })),
          previewInstructions: buildMcpInstructions({ settings, skills }) || ''
        }), true;
      }
      if (req.method === 'PUT' && pathname === '/api/mcp/exposure') {
        const body = await readJson(req).catch(() => ({}));
        const settings = await exposureStore.save(body);
        const skills = listSkillsSync(skillsRoot);
        return send(res, 200, {
          settings,
          availableSkills: skills.map(({ id, name, description }) => ({ id, name, description })),
          previewInstructions: buildMcpInstructions({ settings, skills }) || ''
        }), true;
      }

      if (req.method === 'GET' && pathname === '/api/mcp/tokens') {
        return send(res, 200, { tokens: await governance.listTokens() }), true;
      }
      if (req.method === 'POST' && pathname === '/api/mcp/tokens') {
        const body = await readJson(req).catch(() => ({}));
        const created = await governance.createToken(body);
        return send(res, 201, created), true;
      }
      const rotMatch = /^\/api\/mcp\/tokens\/(tok-[a-z0-9-]+)\/rotate$/.exec(pathname);
      if (rotMatch && req.method === 'POST') {
        try {
          const rotated = await governance.rotateToken(rotMatch[1]);
          if (!rotated) return send(res, 404, { error: 'Token not found.' }), true;
          return send(res, 200, rotated), true;
        } catch (err) {
          return send(res, err.status || 400, { error: err.message }), true;
        }
      }
      const revMatch = /^\/api\/mcp\/tokens\/(tok-[a-z0-9-]+)$/.exec(pathname);
      if (revMatch && req.method === 'DELETE') {
        const revoked = await governance.revokeToken(revMatch[1]);
        if (!revoked) return send(res, 404, { error: 'Token not found.' }), true;
        return send(res, 200, { token: revoked }), true;
      }

      if (req.method === 'GET' && pathname === '/api/mcp/audit') {
        const entries = await governance.listAudit({
          tokenId: url.searchParams.get('tokenId') || null,
          projectId: url.searchParams.get('projectId') || null,
          limit: Number(url.searchParams.get('limit') || 100)
        });
        return send(res, 200, { entries }), true;
      }

      if (req.method === 'GET' && pathname === '/api/mcp/resources') {
        const settings = await exposureStore.get();
        const skills = listSkillsSync(skillsRoot);
        const guideResources = [
          ...(settings.shareOverviewGuide ? [{ uri: 'motion://guide/overview', name: 'Motion Studio Overview Guide', mimeType: 'text/markdown' }] : []),
          ...(settings.shareToolsCatalog ? [{ uri: 'motion://guide/tools', name: 'Motion Studio Tool Workflow Guide', mimeType: 'text/markdown' }] : []),
          ...filterExposedSkills(skills, settings).map(s => ({ uri: `motion://skills/${s.id}`, name: `Skill: ${s.name}`, mimeType: 'text/markdown' }))
        ];
        const projectResources = await listMcpResources(projectsRoot);
        return send(res, 200, { resources: [...guideResources, ...projectResources] }), true;
      }
      if (req.method === 'POST' && pathname === '/api/mcp/resources/read') {
        const body = await readJson(req).catch(() => ({}));
        const uri = String(body.uri || '');
        const settings = await exposureStore.get();
        const skills = listSkillsSync(skillsRoot);
        if (uri === 'motion://guide/overview') {
          return send(res, 200, { uri, mimeType: 'text/markdown', data: buildMcpOverviewMarkdown({ settings, skills }) }), true;
        }
        if (uri === 'motion://guide/tools') {
          return send(res, 200, { uri, mimeType: 'text/markdown', data: buildMcpToolsGuideMarkdown() }), true;
        }
        const skillResMatch = /^motion:\/\/skills\/([a-z0-9][a-z0-9-]{1,63})$/.exec(uri);
        if (skillResMatch) {
          const found = filterExposedSkills(skills, settings).find(s => s.id === skillResMatch[1]);
          if (!found) return send(res, 404, { error: `Skill resource not exposed or not found: ${uri}` }), true;
          return send(res, 200, { uri, mimeType: 'text/markdown', data: found.body || found.description }), true;
        }
        return send(res, 200, await readMcpResource(uri, { projectsRoot })), true;
      }

      if (req.method === 'GET' && pathname === '/api/mcp/prompts') {
        const settings = await exposureStore.get();
        const skills = listSkillsSync(skillsRoot);
        const skillPrompts = filterExposedSkills(skills, settings).map(s => ({
          name: `skill-${s.id}`,
          description: s.description || `Load Motion Studio skill "${s.id}"`,
          arguments: ['task']
        }));
        return send(res, 200, {
          prompts: [
            ...MCP_PROMPT_TEMPLATES.map(({ name, description, arguments: args }) => ({ name, description, arguments: args })),
            ...skillPrompts
          ]
        }), true;
      }
      if (req.method === 'POST' && pathname === '/api/mcp/prompts/render') {
        const body = await readJson(req).catch(() => ({}));
        const name = String(body.name || '');
        if (name.startsWith('skill-')) {
          const skillId = name.slice('skill-'.length);
          const settings = await exposureStore.get();
          const skills = listSkillsSync(skillsRoot);
          const found = filterExposedSkills(skills, settings).find(s => s.id === skillId);
          if (!found) return send(res, 404, { error: `Skill prompt not exposed or not found: ${name}` }), true;
          const task = body.arguments?.task ? `\n\nTask: ${String(body.arguments.task)}` : '';
          return send(res, 200, {
            name,
            description: found.description || found.name,
            text: `Apply Motion Studio skill "${found.name}" (${found.id}):\n\n${found.body || found.description}${task}`
          }), true;
        }
        return send(res, 200, renderMcpPrompt(name, body.arguments || {})), true;
      }

      if (req.method === 'GET' && pathname === '/api/mcp/client-guides') {
        return send(res, 200, {
          endpoint: `${runtimeBaseUrl}/mcp`,
          envVar: 'MOTION_STUDIO_MCP_TOKEN',
          clients: {
            claudeCode: {
              verify: `claude mcp add --transport http motion-studio ${runtimeBaseUrl}/mcp --header "Authorization: Bearer \${MOTION_STUDIO_MCP_TOKEN}"`
            },
            codex: {
              configToml: `[mcp_servers.motion_studio]\nurl = "${runtimeBaseUrl}/mcp"\nbearer_token_env_var = "MOTION_STUDIO_MCP_TOKEN"\n`
            }
          }
        }), true;
      }

      return false;
    }
  };
}
