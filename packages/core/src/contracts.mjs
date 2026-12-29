// Phase 1 canonical runtime contracts for Motion Studio (zero external deps).
// Follows the exact validator shape of validate-project.mjs:
//   { valid: boolean, issues: Array<{code, path, message, severity}>, summary: {errors, warnings} }
// All boundaries (adapters, AI providers, agent tools, skills, render jobs,
// MCP operations, scoped configs, namespaced extensions) validate here so
// Phases 2-15 share one source of truth.

export const CONTRACT_SCHEMA_VERSION = '1.0.0';

export const ADAPTER_CATEGORIES = Object.freeze([
  'renderer', 'animation', '3d', 'asset', 'editorial', 'media'
]);

export const ADAPTER_STATES = Object.freeze([
  'installed', 'enabled', 'disabled', 'missing-dependency', 'incompatible', 'error', 'updating'
]);

export const SUPPORTED_PLATFORMS = Object.freeze(['win32', 'darwin', 'linux']);
export const CONFIG_SCOPES = Object.freeze(['global', 'project', 'thread']);
export const TOOL_RISK_TIERS = Object.freeze(['read', 'write', 'render', 'external-paid', 'mcp-write']);
export const MCP_PERMISSION_SCOPES = Object.freeze(['read', 'write', 'render', 'delete', 'admin']);
export const SKILL_SELECTION_SOURCES = Object.freeze(['user', 'project', 'thread', 'intent', 'capability', 'dependency']);

export const RENDER_JOB_STATUSES = Object.freeze([
  'created', 'validating', 'queued', 'preparing', 'rendering',
  'encoding', 'verifying', 'completed', 'failed', 'cancelled'
]);

export const RENDER_JOB_TRANSITIONS = Object.freeze({
  created: new Set(['validating', 'cancelled', 'failed']),
  validating: new Set(['queued', 'failed', 'cancelled']),
  queued: new Set(['preparing', 'cancelled', 'failed']),
  preparing: new Set(['rendering', 'failed', 'cancelled']),
  rendering: new Set(['encoding', 'verifying', 'failed', 'cancelled']),
  encoding: new Set(['verifying', 'failed', 'cancelled']),
  verifying: new Set(['completed', 'failed', 'cancelled']),
  completed: new Set(),
  failed: new Set(['queued', 'cancelled']),
  cancelled: new Set(['queued'])
});

export const REQUIRED_ADAPTER_METHODS = Object.freeze({
  renderer: Object.freeze(['validate', 'prepare', 'render', 'cancel', 'dispose']),
  animation: Object.freeze(['validate', 'compile', 'evaluateAtFrame']),
  '3d': Object.freeze(['validate', 'prepare', 'render', 'cancel']),
  asset: Object.freeze(['inspect', 'importAsset']),
  editorial: Object.freeze(['plan', 'exportInterchange']),
  media: Object.freeze(['probe', 'execute'])
});

const RESERVED_IR_NAMESPACES = new Set([
  'schemaVersion', 'project', 'creative', 'brand', 'assets',
  'scenes', 'audio', 'delivery', 'qa', 'production', 'planning'
]);

const ADAPTER_ID_PATTERN = /^[a-z0-9][a-z0-9.-]{1,63}$/;
const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const TOOL_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,99}$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const SAFE_REL_ENTRY_PATTERN = /^\.?\/?[a-zA-Z0-9_./-]+$/;

const issue = (code, path, message, severity = 'error') => ({ code, path, message, severity });

function finalize(issues) {
  const errors = issues.filter(item => item.severity === 'error').length;
  return { valid: errors === 0, issues, summary: { errors, warnings: issues.length - errors } };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSafeRelativePath(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.includes('\\')) return false;
  if (!SAFE_REL_ENTRY_PATTERN.test(value)) return false;
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return false;
  return value.split('/').every(part => part !== '..');
}

function validateStringArray(value, path, issues, { allowEmpty = true, pattern = null, label = 'entries' } = {}) {
  if (!Array.isArray(value)) {
    issues.push(issue('INVALID_ARRAY', path, `${label} must be an array.`));
    return;
  }
  if (!allowEmpty && value.length === 0) {
    issues.push(issue('EMPTY_ARRAY', path, `${label} must not be empty.`));
  }
  value.forEach((item, index) => {
    if (typeof item !== 'string' || !item.trim()) {
      issues.push(issue('INVALID_STRING_ENTRY', `${path}[${index}]`, `Each entry in ${label} must be a non-empty string.`));
    } else if (pattern && !pattern.test(item)) {
      issues.push(issue('INVALID_ENTRY_FORMAT', `${path}[${index}]`, `Invalid format in ${label}: "${item}".`));
    }
  });
}

export function validateAdapterManifest(manifest) {
  const issues = [];
  if (!isPlainObject(manifest)) {
    return finalize([issue('MANIFEST_NOT_OBJECT', '$', 'Adapter manifest must be an object.')]);
  }
  if (manifest.schemaVersion !== CONTRACT_SCHEMA_VERSION) {
    issues.push(issue('UNSUPPORTED_SCHEMA_VERSION', '$.schemaVersion', `Expected schemaVersion ${CONTRACT_SCHEMA_VERSION}.`));
  }
  if (typeof manifest.id !== 'string' || !ADAPTER_ID_PATTERN.test(manifest.id)) {
    issues.push(issue('INVALID_ADAPTER_ID', '$.id', 'Adapter id must be 2-64 lowercase chars [a-z0-9.-].'));
  }
  for (const field of ['name', 'description']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      issues.push(issue('REQUIRED_FIELD', `$.${field}`, `${field} must be a non-empty string.`));
    }
  }
  if (typeof manifest.version !== 'string' || !SEMVER_PATTERN.test(manifest.version)) {
    issues.push(issue('INVALID_VERSION', '$.version', 'Adapter version must be semver (e.g. 1.0.0).'));
  }
  if (!ADAPTER_CATEGORIES.includes(manifest.category)) {
    issues.push(issue('INVALID_ADAPTER_CATEGORY', '$.category', `category must be one of: ${ADAPTER_CATEGORIES.join(', ')}.`));
  }
  validateStringArray(manifest.capabilities, '$.capabilities', issues, { allowEmpty: false, label: 'capabilities' });

  if (manifest.platforms !== undefined) {
    if (!Array.isArray(manifest.platforms) || manifest.platforms.length === 0) {
      issues.push(issue('INVALID_PLATFORMS', '$.platforms', 'platforms must be a non-empty array when provided.'));
    } else {
      manifest.platforms.forEach((platform, idx) => {
        if (!SUPPORTED_PLATFORMS.includes(platform)) {
          issues.push(issue('UNSUPPORTED_PLATFORM', `$.platforms[${idx}]`, `Unsupported platform: ${String(platform)}.`));
        }
      });
    }
  }
  if (manifest.dependencies !== undefined) {
    validateStringArray(manifest.dependencies, '$.dependencies', issues, { label: 'dependencies' });
  }
  if (manifest.permissions !== undefined) {
    validateStringArray(manifest.permissions, '$.permissions', issues, { label: 'permissions' });
  }
  if (manifest.skills !== undefined) {
    validateStringArray(manifest.skills, '$.skills', issues, { pattern: SKILL_ID_PATTERN, label: 'skills' });
  }
  if (manifest.tools !== undefined) {
    validateStringArray(manifest.tools, '$.tools', issues, { pattern: TOOL_NAME_PATTERN, label: 'tools' });
  }
  if (manifest.runtimeRequirements !== undefined && !isPlainObject(manifest.runtimeRequirements)) {
    issues.push(issue('INVALID_RUNTIME_REQUIREMENTS', '$.runtimeRequirements', 'runtimeRequirements must be an object.'));
  }
  if (manifest.configSchema !== undefined && !isPlainObject(manifest.configSchema)) {
    issues.push(issue('INVALID_CONFIG_SCHEMA', '$.configSchema', 'configSchema must be a JSON schema object.'));
  }
  if (manifest.entry !== undefined && !isSafeRelativePath(manifest.entry)) {
    issues.push(issue('UNSAFE_ENTRY_PATH', '$.entry', 'entry must be a safe relative path without traversal or backslashes.'));
  }
  if (manifest.documentation !== undefined && typeof manifest.documentation !== 'string') {
    issues.push(issue('INVALID_DOCUMENTATION', '$.documentation', 'documentation must be a string path or URL when provided.'));
  }
  if (manifest.license !== undefined && (typeof manifest.license !== 'string' || !manifest.license.trim())) {
    issues.push(issue('INVALID_LICENSE', '$.license', 'license must be a non-empty string when provided.'));
  }
  if (manifest.builtin !== undefined && typeof manifest.builtin !== 'boolean') {
    issues.push(issue('INVALID_BUILTIN_FLAG', '$.builtin', 'builtin must be boolean when provided.'));
  }
  if (manifest.defaultEnabled !== undefined && typeof manifest.defaultEnabled !== 'boolean') {
    issues.push(issue('INVALID_DEFAULT_ENABLED', '$.defaultEnabled', 'defaultEnabled must be boolean when provided.'));
  }
  return finalize(issues);
}

function validateAdapterInterface(kind, adapter) {
  const issues = [];
  if (!isPlainObject(adapter)) {
    return finalize([issue('ADAPTER_NOT_OBJECT', '$', `${kind} adapter must be an object.`)]);
  }
  if (typeof adapter.id !== 'string' || !ADAPTER_ID_PATTERN.test(adapter.id)) {
    issues.push(issue('INVALID_ADAPTER_ID', '$.id', 'Adapter id must be 2-64 lowercase chars [a-z0-9.-].'));
  }
  if (adapter.category !== undefined && adapter.category !== kind) {
    issues.push(issue('ADAPTER_CATEGORY_MISMATCH', '$.category', `Expected category "${kind}", received "${String(adapter.category)}".`));
  }
  const requiredMethods = REQUIRED_ADAPTER_METHODS[kind] || [];
  for (const method of requiredMethods) {
    if (typeof adapter[method] !== 'function') {
      issues.push(issue('MISSING_ADAPTER_METHOD', `$.${method}`, `${kind} adapter must implement function ${method}().`));
    }
  }
  if (adapter.healthCheck !== undefined && typeof adapter.healthCheck !== 'function') {
    issues.push(issue('INVALID_HEALTH_CHECK', '$.healthCheck', 'healthCheck must be a function when provided.'));
  }
  return finalize(issues);
}

export const validateRendererAdapter = adapter => validateAdapterInterface('renderer', adapter);
export const validateAnimationAdapter = adapter => validateAdapterInterface('animation', adapter);
export const validate3dAdapter = adapter => validateAdapterInterface('3d', adapter);
export const validateAssetAdapter = adapter => validateAdapterInterface('asset', adapter);

export function validateAiProviderContract(provider) {
  const issues = [];
  if (!isPlainObject(provider)) {
    return finalize([issue('PROVIDER_NOT_OBJECT', '$', 'AI provider contract must be an object.')]);
  }
  if (typeof provider.id !== 'string' || !ADAPTER_ID_PATTERN.test(provider.id)) {
    issues.push(issue('INVALID_PROVIDER_ID', '$.id', 'Provider id must be 2-64 lowercase chars [a-z0-9.-].'));
  }
  if (typeof provider.name !== 'string' || !provider.name.trim()) {
    issues.push(issue('REQUIRED_FIELD', '$.name', 'Provider name must be a non-empty string.'));
  }
  if (!Array.isArray(provider.models)) {
    issues.push(issue('INVALID_MODELS', '$.models', 'Provider models must be an array.'));
  } else {
    provider.models.forEach((model, idx) => {
      if (!isPlainObject(model) || typeof model.id !== 'string' || !model.id.trim()) {
        issues.push(issue('INVALID_MODEL_DEFINITION', `$.models[${idx}]`, 'Each model must be an object with a non-empty id.'));
      }
    });
  }
  for (const method of ['validateCredentials', 'generate', 'stream']) {
    if (typeof provider[method] !== 'function') {
      issues.push(issue('MISSING_PROVIDER_METHOD', `$.${method}`, `AI provider must implement function ${method}().`));
    }
  }
  return finalize(issues);
}

export function validateAgentToolContract(tool) {
  const issues = [];
  if (!isPlainObject(tool)) {
    return finalize([issue('TOOL_NOT_OBJECT', '$', 'Agent tool must be an object.')]);
  }
  if (typeof tool.name !== 'string' || !TOOL_NAME_PATTERN.test(tool.name)) {
    issues.push(issue('INVALID_TOOL_NAME', '$.name', 'Tool name must match /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,99}$/.'));
  }
  if (!TOOL_RISK_TIERS.includes(tool.risk)) {
    issues.push(issue('INVALID_TOOL_RISK', '$.risk', `Tool risk must be one of: ${TOOL_RISK_TIERS.join(', ')}.`));
  }
  if (typeof tool.description !== 'string' || !tool.description.trim()) {
    issues.push(issue('REQUIRED_FIELD', '$.description', 'Tool description must be a non-empty string.'));
  }
  if (!isPlainObject(tool.parameters) || tool.parameters.type !== 'object') {
    issues.push(issue('INVALID_TOOL_PARAMETERS', '$.parameters', 'Tool parameters must be a JSON Schema object with type: "object".'));
  }
  if (typeof tool.execute !== 'function') {
    issues.push(issue('MISSING_TOOL_EXECUTE', '$.execute', 'Tool must implement an execute() function.'));
  }
  return finalize(issues);
}

export function validateSkillManifest(manifest) {
  const issues = [];
  if (!isPlainObject(manifest)) {
    return finalize([issue('SKILL_NOT_OBJECT', '$', 'Skill manifest must be an object.')]);
  }
  if (typeof manifest.id !== 'string' || !SKILL_ID_PATTERN.test(manifest.id)) {
    issues.push(issue('INVALID_SKILL_ID', '$.id', 'Skill id must be 2-64 lowercase chars [a-z0-9-].'));
  }
  for (const field of ['name', 'description']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      issues.push(issue('REQUIRED_FIELD', `$.${field}`, `${field} must be a non-empty string.`));
    }
  }
  if (manifest.version !== undefined && (typeof manifest.version !== 'string' || !SEMVER_PATTERN.test(manifest.version))) {
    issues.push(issue('INVALID_VERSION', '$.version', 'Skill version must be semver when provided.'));
  }
  if (manifest.adapterId !== undefined && manifest.adapterId !== null && (typeof manifest.adapterId !== 'string' || !ADAPTER_ID_PATTERN.test(manifest.adapterId))) {
    issues.push(issue('INVALID_ADAPTER_ID', '$.adapterId', 'adapterId must be a valid adapter id or null.'));
  }
  for (const field of ['triggers', 'requiredCapabilities', 'requiredTools', 'dependencies', 'permissions']) {
    if (manifest[field] !== undefined) {
      validateStringArray(manifest[field], `$.${field}`, issues, { label: field });
    }
  }
  if (manifest.defaultEnabled !== undefined && typeof manifest.defaultEnabled !== 'boolean') {
    issues.push(issue('INVALID_DEFAULT_ENABLED', '$.defaultEnabled', 'defaultEnabled must be boolean when provided.'));
  }
  if (manifest.deprecated !== undefined && typeof manifest.deprecated !== 'boolean') {
    issues.push(issue('INVALID_DEPRECATED', '$.deprecated', 'deprecated must be boolean when provided.'));
  }
  return finalize(issues);
}

export function canTransitionRenderJob(fromStatus, toStatus) {
  const allowed = RENDER_JOB_TRANSITIONS[fromStatus];
  return Boolean(allowed && allowed.has(toStatus));
}

export function validateRenderJob(job) {
  const issues = [];
  if (!isPlainObject(job)) {
    return finalize([issue('JOB_NOT_OBJECT', '$', 'Render job must be an object.')]);
  }
  for (const field of ['id', 'projectId', 'idempotencyKey', 'currentStage']) {
    if (typeof job[field] !== 'string' || !job[field].trim()) {
      issues.push(issue('REQUIRED_FIELD', `$.${field}`, `${field} must be a non-empty string.`));
    }
  }
  if (!RENDER_JOB_STATUSES.includes(job.status)) {
    issues.push(issue('INVALID_JOB_STATUS', '$.status', `status must be one of: ${RENDER_JOB_STATUSES.join(', ')}.`));
  }
  if (typeof job.progress !== 'number' || !Number.isFinite(job.progress) || job.progress < 0 || job.progress > 100) {
    issues.push(issue('INVALID_JOB_PROGRESS', '$.progress', 'progress must be a finite number between 0 and 100.'));
  }
  if (job.projectIrSha256 !== undefined && (typeof job.projectIrSha256 !== 'string' || !SHA256_PATTERN.test(job.projectIrSha256))) {
    issues.push(issue('INVALID_IR_HASH', '$.projectIrSha256', 'projectIrSha256 must be a 64-hex SHA-256 digest.'));
  }
  if (job.error !== undefined && job.error !== null) {
    if (!isPlainObject(job.error) || typeof job.error.code !== 'string' || typeof job.error.message !== 'string' || typeof job.error.retryable !== 'boolean') {
      issues.push(issue('INVALID_JOB_ERROR', '$.error', 'error must contain {code, message, retryable}.'));
    }
  }
  if (job.createdAt !== undefined && Number.isNaN(Date.parse(job.createdAt))) {
    issues.push(issue('INVALID_TIMESTAMP', '$.createdAt', 'createdAt must be an ISO timestamp string.'));
  }
  return finalize(issues);
}

export function validateMcpOperationContract(op) {
  const issues = [];
  if (!isPlainObject(op)) {
    return finalize([issue('MCP_OP_NOT_OBJECT', '$', 'MCP operation contract must be an object.')]);
  }
  if (typeof op.serverId !== 'string' || !ADAPTER_ID_PATTERN.test(op.serverId)) {
    issues.push(issue('INVALID_SERVER_ID', '$.serverId', 'serverId must be 2-64 lowercase chars [a-z0-9.-].'));
  }
  if (typeof op.toolName !== 'string' || !TOOL_NAME_PATTERN.test(op.toolName)) {
    issues.push(issue('INVALID_TOOL_NAME', '$.toolName', 'toolName must be a valid MCP tool identifier.'));
  }
  if (!MCP_PERMISSION_SCOPES.includes(op.permissionScope)) {
    issues.push(issue('INVALID_PERMISSION_SCOPE', '$.permissionScope', `permissionScope must be one of: ${MCP_PERMISSION_SCOPES.join(', ')}.`));
  }
  if (!TOOL_RISK_TIERS.includes(op.risk)) {
    issues.push(issue('INVALID_TOOL_RISK', '$.risk', `risk must be one of: ${TOOL_RISK_TIERS.join(', ')}.`));
  }
  if (typeof op.requiresApproval !== 'boolean') {
    issues.push(issue('INVALID_APPROVAL_FLAG', '$.requiresApproval', 'requiresApproval must be boolean.'));
  }
  if (op.projectScoped !== undefined && typeof op.projectScoped !== 'boolean') {
    issues.push(issue('INVALID_PROJECT_SCOPED', '$.projectScoped', 'projectScoped must be boolean when provided.'));
  }
  if (op.inputSchema !== undefined && (!isPlainObject(op.inputSchema) || op.inputSchema.type !== 'object')) {
    issues.push(issue('INVALID_INPUT_SCHEMA', '$.inputSchema', 'inputSchema must be a JSON Schema object when provided.'));
  }
  return finalize(issues);
}

// Deterministic 3-scope configuration inheritance: global < project < thread.
// Returns both the resolved map and the exact scope that won per key.
export function resolveScopedConfig({ global = {}, project = {}, thread = {} } = {}) {
  const layers = [
    ['global', isPlainObject(global) ? global : {}],
    ['project', isPlainObject(project) ? project : {}],
    ['thread', isPlainObject(thread) ? thread : {}]
  ];
  const resolved = {};
  const sources = {};
  for (const [scope, data] of layers) {
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) continue;
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      resolved[key] = structuredClone(value);
      sources[key] = scope;
    }
  }
  return { resolved, sources };
}

export function validateExtensionNamespace(namespace, payload) {
  const issues = [];
  if (typeof namespace !== 'string' || !ADAPTER_ID_PATTERN.test(namespace)) {
    issues.push(issue('INVALID_EXTENSION_NAMESPACE', '$', 'Extension namespace must be a valid adapter id [a-z0-9.-].'));
  } else if (RESERVED_IR_NAMESPACES.has(namespace)) {
    issues.push(issue('RESERVED_EXTENSION_NAMESPACE', '$', `"${namespace}" is a reserved Canonical Video IR key.`));
  }
  if (!isPlainObject(payload)) {
    issues.push(issue('INVALID_EXTENSION_PAYLOAD', '$.payload', 'Extension namespace payload must be a plain object.'));
  }
  return finalize(issues);
}
