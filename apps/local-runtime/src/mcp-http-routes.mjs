// Phase 1 Task 1.4: Extracted stateless Streamable HTTP /mcp route handler
// with explicit TOOL_SCOPE_MAP (replaces regex inferMcpOperation) and
// jobId -> projectId governance resolution prior to authorizeOperation().

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMotionStudioMcpServer } from '../../../servers/mcp-server/src/register-tools.mjs';

export const TOOL_SCOPE_MAP = Object.freeze({
  // ---- Read-only planning, inspection, validation & listing (video.*) ----
  'video.analyze_reference_video': 'read',
  'video.build_design_component': 'read',
  'video.build_execution_graph': 'read',
  'video.calculate_type_scale': 'read',
  'video.capture_learning': 'read',
  'video.compare_delivery_packages': 'read',
  'video.compile_planning_artifacts': 'read',
  'video.create_production_brief': 'read',
  'video.create_project_template': 'read',
  'video.doctor': 'read',
  'video.evaluate_host_readiness': 'read',
  'video.get_project': 'read',
  'video.get_skill': 'read',
  'video.get_template': 'read',
  'video.list_effectcraft_effects': 'read',
  'video.list_mcp_servers': 'read',
  'video.list_mcp_tools': 'read',
  'video.list_project_artifacts': 'read',
  'video.list_projects': 'read',
  'video.list_skills': 'read',
  'video.list_templates': 'read',
  'video.plan_creative_workflow': 'read',
  'video.plan_editorial_assembly': 'read',
  'video.probe_asset': 'read',
  'video.route_scenes': 'read',
  'video.run_project_qa': 'read',
  'video.scan_asset_directory': 'read',
  'video.validate_editorial_assembly': 'read',
  'video.validate_planning_artifacts': 'read',
  'video.validate_production_brief': 'read',
  'video.validate_project': 'read',
  'video.verify_asset_registry': 'read',

  // ---- Project, skill, governance & asset mutation tools (video.*) ----
  'video.approve_asset_rights': 'write',
  'video.attach_asset_registry': 'write',
  'video.authorize_production_stage': 'write',
  'video.call_mcp_tool': 'write',
  'video.generate_gradient_image': 'write',
  'video.generate_media_derivatives': 'write',
  'video.generate_music_bed': 'write',
  'video.generate_narration': 'write',
  'video.generate_sfx': 'write',
  'video.generate_video_clip': 'write',
  'video.rename_project': 'write',
  'video.save_project': 'write',
  'video.save_skill': 'write',

  // ---- Synchronous rendering, repair, interchange & delivery tools (video.*) ----
  'video.export_editorial_interchange': 'render',
  'video.package_delivery': 'render',
  'video.produce': 'render',
  'video.render_blender_scene': 'render',
  'video.render_effectcraft_scene': 'render',
  'video.render_mixed': 'render',
  'video.render_project': 'render',
  'video.render_threejs_scene': 'render',
  'video.run_repair_loop': 'render',

  // ---- Destructive delete tools (video.*) ----
  'video.delete_project': 'delete',
  'video.delete_skill': 'delete',

  // ---- Async render queue tools (render.*, wired in Phase 2 Task 2.1) ----
  'render.validate': 'read',
  'render.get_status': 'read',
  'render.get_artifacts': 'read',
  'render.get_qa_report': 'read',
  'render.create_job': 'render',
  'render.start': 'render',
  'render.cancel': 'render'
});

const MCP_META_METHODS = new Set([
  'initialize',
  'notifications/initialized',
  'ping',
  'tools/list',
  'resources/list',
  'resources/read',
  'resources/templates/list',
  'prompts/list',
  'prompts/get'
]);

export function scopeForTool(toolName) {
  if (Object.prototype.hasOwnProperty.call(TOOL_SCOPE_MAP, toolName)) {
    return TOOL_SCOPE_MAP[toolName];
  }
  return 'admin'; // fail closed for unmapped tools
}

export async function resolveMcpOperation(body, { resolveJobProjectId = null } = {}) {
  const method = String(body?.method || 'unknown');
  if (method === 'tools/call') {
    const toolName = String(body?.params?.name || 'tools/call');
    const args = body?.params?.arguments && typeof body.params.arguments === 'object' ? body.params.arguments : {};
    const scope = scopeForTool(toolName);
    let projectId = typeof args.projectId === 'string' && args.projectId.trim()
      ? args.projectId.trim()
      : (typeof args.project?.project?.id === 'string' && args.project.project.id.trim()
        ? args.project.project.id.trim()
        : null);
    let unknownJob = false;
    const jobId = typeof args.jobId === 'string' && args.jobId.trim() ? args.jobId.trim() : null;
    if (!projectId && jobId && typeof resolveJobProjectId === 'function') {
      const resolved = await resolveJobProjectId(jobId);
      if (resolved) projectId = resolved;
      else unknownJob = true;
    }
    return { toolName, scope, projectId, jobId, unknownJob };
  }
  if (method === 'resources/read') {
    const uri = String(body?.params?.uri || '');
    const projUriMatch = /^motion:\/\/project\/([a-zA-Z0-9_-]{1,80})\/(ir|scenes|qa)$/.exec(uri);
    return { toolName: uri || 'resources/read', scope: 'read', projectId: projUriMatch ? projUriMatch[1] : null, jobId: null, unknownJob: false };
  }
  const scope = MCP_META_METHODS.has(method) ? 'read' : 'read';
  return { toolName: method, scope, projectId: null, jobId: null, unknownJob: false };
}

export function createMcpHttpRoutes({
  governance,
  mcpAuthorized,
  safeEqualStr,
  adminToken,
  send,
  readJson,
  errorStatus,
  projectsRoot,
  skillsRoot,
  configDir,
  repoRoot,
  approvalPublicKey,
  consumedApprovals,
  renderJobQueue = null,
  renderSupportedEngines = null,
  createServer = createMotionStudioMcpServer
}) {
  const resolveJobProjectId = renderJobQueue
    ? async jobId => {
      const job = await renderJobQueue.get(jobId);
      return job?.projectId || null;
    }
    : null;

  return {
    resolveJobProjectId,
    async handle(req, res, pathname) {
      if (pathname !== '/mcp') return false;

      const authHeader = req.headers.authorization;
      const presented = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
      const isScopedToken = presented.startsWith('mst_');
      if (!isScopedToken && !mcpAuthorized(authHeader)) {
        return send(res, 401, { error: 'Unauthorized' }), true;
      }
      if (req.method !== 'POST') {
        return send(res, 405, {
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Method not allowed in stateless HTTP MCP mode.' },
          id: null
        }, { allow: 'POST' }), true;
      }
      try {
        const body = await readJson(req);
        const op = await resolveMcpOperation(body, { resolveJobProjectId });
        if (isScopedToken) {
          if (op.unknownJob) {
            await governance.recordAudit({
              clientName: 'scoped-token',
              toolName: op.toolName,
              scope: op.scope,
              projectId: null,
              allowed: false,
              reason: 'unknown-job'
            });
            return send(res, 403, {
              jsonrpc: '2.0',
              error: { code: -32001, message: 'Forbidden: unknown-job' },
              id: body?.id ?? null
            }), true;
          }
          const decision = await governance.authorizeOperation({
            plaintextToken: presented,
            scope: op.scope,
            projectId: op.projectId,
            toolName: op.toolName
          });
          if (!decision.allowed) {
            return send(res, decision.status, {
              jsonrpc: '2.0',
              error: { code: -32001, message: `Forbidden: ${decision.reason}` },
              id: body?.id ?? null
            }), true;
          }
        } else {
          await governance.recordAudit({
            clientName: safeEqualStr(presented, adminToken) ? 'local-admin' : 'global-mcp-token',
            toolName: op.toolName,
            scope: op.scope,
            projectId: op.projectId,
            allowed: true,
            reason: 'ok'
          });
        }
        const mcpServer = createServer({
          projectsRoot,
          skillsRoot,
          configDir,
          repoRoot,
          approvalPublicKey,
          consumedApprovals,
          ...(renderJobQueue ? { renderJobQueue } : {}),
          ...(renderSupportedEngines ? { renderSupportedEngines } : {})
        });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        const cleanup = () => {
          transport.close().catch(() => {});
          mcpServer.close().catch(() => {});
        };
        res.once('close', cleanup);
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, body);
        return true;
      } catch (error) {
        if (res.headersSent) { if (!res.writableEnded) res.end(); return true; }
        return send(res, errorStatus(error), { error: error?.message || 'MCP request failed.' }), true;
      }
    }
  };
}
