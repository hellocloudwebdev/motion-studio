import { createHash, randomUUID } from 'node:crypto';

// Runtime authorization layer combining OpenCode's composable permission
// algebra (deny > ask > allow, session-scoped allow-always) with Motion
// Studio's stronger SHA-256 argument digest binding on every approval prompt.
// Hiding a tool from the prompt is NEVER treated as authorization.

export const AGENT_MODES = new Set(['plan', 'build']);
export const PERMISSION_MODES = new Set(['ask', 'allow-workspace']);
export const TOOL_RISK_LEVELS = new Set(['read', 'write', 'render', 'external-paid', 'mcp-write']);
const SESSION_ALLOWABLE_RISKS = new Set(['write', 'render']);

export function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function hashToolArgs(args) {
  return createHash('sha256').update(stableStringify(args ?? {})).digest('hex');
}

export function canGrantSessionAllow(risk) {
  return SESSION_ALLOWABLE_RISKS.has(risk);
}

export function evaluateToolPermission({
  mode = 'build',
  permissionMode = 'ask',
  sessionAllowTools = [],
  toolName,
  risk = 'read',
  args = {}
} = {}) {
  if (!AGENT_MODES.has(mode)) return { decision: 'deny', reason: 'Unknown agent mode: ' + String(mode) };
  if (!PERMISSION_MODES.has(permissionMode)) return { decision: 'deny', reason: 'Unknown permission mode: ' + String(permissionMode) };
  const effectiveRisk = TOOL_RISK_LEVELS.has(risk) ? risk : 'write';

  if (effectiveRisk === 'read') return { decision: 'allow', risk: effectiveRisk };

  if (mode === 'plan') {
    return {
      decision: 'deny',
      risk: effectiveRisk,
      reason: 'Mode "plan" is read-only; switch to "build" mode to execute "' + toolName + '" (' + effectiveRisk + ').'
    };
  }

  // Session-scoped "allow always" grants apply only to local write/render tools;
  // external-paid and mcp-write always stay digest-bound and explicitly approved.
  const allowSet = new Set(Array.isArray(sessionAllowTools) ? sessionAllowTools : []);
  if (canGrantSessionAllow(effectiveRisk) && allowSet.has(toolName)) {
    return { decision: 'allow', risk: effectiveRisk, via: 'session-rule' };
  }

  if (permissionMode === 'allow-workspace' && canGrantSessionAllow(effectiveRisk)) {
    return { decision: 'allow', risk: effectiveRisk, via: 'workspace-mode' };
  }

  return {
    decision: 'ask',
    risk: effectiveRisk,
    pendingApproval: {
      approvalId: randomUUID(),
      toolName,
      risk: effectiveRisk,
      canAllowSession: canGrantSessionAllow(effectiveRisk),
      args: args ?? {},
      argumentsSha256: hashToolArgs(args ?? {}),
      requestedAt: new Date().toISOString()
    }
  };
}

export function verifyApprovalMatch(pendingApproval, approvalId, args) {
  if (!pendingApproval || pendingApproval.approvalId !== approvalId) {
    return { valid: false, reason: 'Approval id does not match any pending tool call.' };
  }
  if (pendingApproval.argumentsSha256 !== hashToolArgs(args ?? pendingApproval.args ?? {})) {
    return { valid: false, reason: 'Tool arguments changed after approval was requested.' };
  }
  return { valid: true };
}
