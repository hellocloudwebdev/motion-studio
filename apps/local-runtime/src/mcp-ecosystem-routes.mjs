// Phase 12 modular runtime routes for scoped MCP tokens, rate-limit/audit log,
// motion://project/... resources, prompt templates, and client verification snippets.

import {
  MCP_PROMPT_TEMPLATES,
  createMcpGovernance,
  listMcpResources,
  readMcpResource,
  renderMcpPrompt
} from '../../../packages/orchestrator/src/mcp-governance.mjs';

export function createMcpEcosystemRoutes({ configDir, projectsRoot, runtimeBaseUrl = 'http://127.0.0.1:47831', send, readJson }) {
  const governance = createMcpGovernance({ configDir });

  return {
    governance,
    async handle(req, res, pathname, url) {
      if (
        !pathname.startsWith('/api/mcp/tokens') &&
        !pathname.startsWith('/api/mcp/audit') &&
        !pathname.startsWith('/api/mcp/resources') &&
        !pathname.startsWith('/api/mcp/prompts') &&
        pathname !== '/api/mcp/client-guides'
      ) {
        return false;
      }

      if (req.method === 'GET' && pathname === '/api/mcp/tokens') {
        return send(res, 200, { tokens: await governance.listTokens() }), true;
      }
      if (req.method === 'POST' && pathname === '/api/mcp/tokens') {
        const body = await readJson(req).catch(() => ({}));
        const created = await governance.createToken(body);
        return send(res, 201, created), true;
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
        return send(res, 200, { resources: await listMcpResources(projectsRoot) }), true;
      }
      if (req.method === 'POST' && pathname === '/api/mcp/resources/read') {
        const body = await readJson(req).catch(() => ({}));
        return send(res, 200, await readMcpResource(body.uri, { projectsRoot })), true;
      }

      if (req.method === 'GET' && pathname === '/api/mcp/prompts') {
        return send(res, 200, {
          prompts: MCP_PROMPT_TEMPLATES.map(({ name, description, arguments: args }) => ({ name, description, arguments: args }))
        }), true;
      }
      if (req.method === 'POST' && pathname === '/api/mcp/prompts/render') {
        const body = await readJson(req).catch(() => ({}));
        return send(res, 200, renderMcpPrompt(body.name, body.arguments || {})), true;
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
