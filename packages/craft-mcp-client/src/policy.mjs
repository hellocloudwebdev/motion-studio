import { validateSignedToolApproval } from './approval.mjs';

// Unified deny-by-default policy engine for Craft MCP calls and video.call_mcp_tool.
// Only explicitly allowlisted read-only tools (with no file-write side-effect
// parameters) run without approval. Every mutation, export, delete, overwrite,
// script execution, UI interaction, and unknown tool requires a valid
// Ed25519 human-signed approval from the Motion Studio UI server.

const EFFECTCRAFT_RAW_READ_ONLY = new Set([
  'list_commands',
  'describe_command',
  'get_project',
  'get_comp',
  'get_layer',
  'get_property',
  'list_effects',
  'list_fonts',
  'get_state',
  'command_list',
  'doc_inspect',
  'render_preview',
  'agent_folders'
]);

const FILMCRAFT_RAW_READ_ONLY = new Set([
  'command_list',
  'doc_inspect',
  'project_inspect',
  'sequence_inspect',
  'render_frame',
  'render_preview',
  'ui_elements',
  'ui_inspect',
  'ui_screenshot'
]);

const EFFECTCRAFT_STUDIO_READ_ONLY = new Set([
  'effectcraft.check_engine',
  'effectcraft.list_commands',
  'effectcraft.describe_command',
  'effectcraft.inspect_project',
  'effectcraft.get_property',
  'effectcraft.layer_props',
  'effectcraft.plan_scene',
  'effectcraft.list_effects',
  'effectcraft.list_fonts'
]);

const FILMCRAFT_STUDIO_READ_ONLY = new Set([
  'filmcraft.check_engine',
  'filmcraft.list_commands',
  'filmcraft.describe_command',
  'filmcraft.inspect_project',
  'filmcraft.inspect_sequence',
  'filmcraft.probe_media',
  'filmcraft.plan_editorial_assembly',
  'filmcraft.inspect_mixer',
  'filmcraft.list_tts_voices',
  'filmcraft.list_export_presets'
]);

const EXPORT_TOOL_PATTERN = /(?:^|[._])(export|render_comp|render_queue|render_template|render_scene|package_delivery)(?:$|[._])/i;
const DELETE_TOOL_PATTERN = /(?:^|[._])(delete|remove|clear|purge|drop|destroy)(?:$|[._])/i;
const SCRIPT_TOOL_PATTERN = /(?:^|[._])(run_script|script_ui|eval)(?:$|[._])/i;

function isConditionalEffectCraftReadOnly(toolName, args) {
  if (toolName === 'render_frame') {
    // Only inline preview renders are read-only; passing `path` writes a file.
    return !args || args.path === undefined || args.path === null || args.path === '';
  }
  if (toolName === 'history') {
    // `history` with `goto` mutates the project state.
    return !args || args.goto === undefined || args.goto === null;
  }
  return false;
}

export function isReadOnlyMcpTool(serverId, toolName, args = {}) {
  const id = String(serverId || '').toLowerCase();
  const tool = String(toolName || '');
  if (!id || !tool) return false;

  if (id === 'effectcraft') {
    if (EFFECTCRAFT_RAW_READ_ONLY.has(tool)) return true;
    if (EFFECTCRAFT_STUDIO_READ_ONLY.has(tool)) return true;
    return isConditionalEffectCraftReadOnly(tool, args);
  }
  if (id === 'motion-studio-effectcraft') {
    return EFFECTCRAFT_STUDIO_READ_ONLY.has(tool);
  }
  if (id === 'filmcraft') {
    if (FILMCRAFT_RAW_READ_ONLY.has(tool)) return true;
    if (FILMCRAFT_STUDIO_READ_ONLY.has(tool)) return true;
    return false;
  }
  if (id === 'motion-studio-filmcraft') {
    return FILMCRAFT_STUDIO_READ_ONLY.has(tool);
  }
  // Unknown / custom MCP servers are never assumed read-only.
  return false;
}

export function classifyMcpToolCall({ serverId, toolName, args = {} } = {}) {
  if (isReadOnlyMcpTool(serverId, toolName, args)) {
    return { risk: 'read', requiresApproval: false, reason: 'Allowlisted read-only tool.' };
  }
  const tool = String(toolName || '');
  if (SCRIPT_TOOL_PATTERN.test(tool)) {
    return { risk: 'script', requiresApproval: true, reason: 'Arbitrary script execution requires human-signed approval.' };
  }
  if (DELETE_TOOL_PATTERN.test(tool)) {
    return { risk: 'delete', requiresApproval: true, reason: 'Destructive delete/clear operation requires human-signed approval.' };
  }
  if (EXPORT_TOOL_PATTERN.test(tool) || (tool === 'render_frame' && args?.path)) {
    return { risk: 'export', requiresApproval: true, reason: 'Export or file-writing render requires human-signed approval.' };
  }
  return { risk: 'mutate', requiresApproval: true, reason: 'Non-read-only tool call requires human-signed approval (deny by default).' };
}

export function authorizeMcpToolCall({
  serverId,
  toolName,
  args = {},
  approval = null,
  projectId = null,
  runId = null,
  publicKey = null,
  env = process.env,
  now = Date.now(),
  consumedApprovals = null,
  consume = true,
  readOnly = false
} = {}) {
  const classification = classifyMcpToolCall({ serverId, toolName, args });
  if (!classification.requiresApproval) {
    return { allowed: true, risk: 'read', reason: classification.reason, approvedBy: null, approvalId: null };
  }
  if (readOnly) {
    return {
      allowed: false,
      risk: classification.risk,
      reason: 'Connection is read-only; refusing non-read-only tool "' + toolName + '".'
    };
  }
  // Note: for Studio MCP server tools (effectcraft.* / filmcraft.*), callers
  // pass { projectId, runId, ... } inside tool arguments; for raw Craft MCP
  // tools, projectId/runId arrive as explicit authorization scope parameters.
  const effectiveProjectId = projectId ?? (typeof args?.projectId === 'string' ? args.projectId : null);
  const effectiveRunId = runId ?? (typeof args?.runId === 'string' ? args.runId : null);
  const check = validateSignedToolApproval({
    approval,
    projectId: effectiveProjectId,
    runId: effectiveRunId,
    app: serverId,
    toolName,
    args,
    publicKey,
    env,
    now,
    consumedApprovals,
    consume
  });
  if (!check.valid) {
    return {
      allowed: false,
      risk: classification.risk,
      reason: check.reason,
      guidance: 'Human-signed approval is required. Approve this operation in the Motion Studio UI (POST /api/approvals/issue); unsigned or self-issued approvals are rejected.'
    };
  }
  return {
    allowed: true,
    risk: classification.risk,
    reason: 'Authorized by human-signed approval.',
    approvedBy: check.approvedBy,
    approvalId: check.approvalId
  };
}
