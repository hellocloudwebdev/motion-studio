import { createHash, randomUUID } from 'node:crypto';

// Runtime authorization layer modeled after OpenCode's permission boundary:
// hiding a tool from the prompt is NEVER treated as authorization. Every tool
// call passes through evaluateToolPermission() before execution.

export const AGENT_MODES = new Set(['plan', 'build']);
export const PERMISSION_MODES = new Set(['ask', 'allow-workspace']);
export const TOOL_RISK_LEVELS = new Set(['read', 'write', 'render', 'external-paid', 'mcp-write']);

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

export function evaluateToolPermission({ mode = 'build', permissionMode = 'ask', toolName, risk = 'read', args = {} } = {}) {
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

  if (permissionMode === 'allow-workspace' && (effectiveRisk === 'write' || effectiveRisk === 'render')) {
    return { decision: 'allow', risk: effectiveRisk };
  }

  return {
    decision: 'ask',
    risk: effectiveRisk,
    pendingApproval: {
      approvalId: randomUUID(),
      toolName,
      risk: effectiveRisk,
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
