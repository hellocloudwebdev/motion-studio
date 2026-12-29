import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';

// Server-signed, human-issued approval records (Ed25519).
// The Studio UI server generates and retains the private key exclusively in
// memory; verifiers (craft-mcp-client, studio MCP servers, policy engine) only
// ever receive the public key. Even a compromised child process or an agent
// that can compute SHA-256 digests cannot forge an approval signature.

const CRAFT_APPS = new Set(['effectcraft', 'filmcraft']);
const APP_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const APPROVAL_VERSION = 2;
const MAX_EXPIRY_MS = 3600000;
const HEX_SIG_PATTERN = /^[0-9a-f]+$/i;
const DEFAULT_ISSUER = 'human-ui';

export function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function argumentDigest(args) {
  return createHash('sha256').update(stableStringify(args ?? {})).digest('hex');
}

export function generateApprovalKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  };
}

function asPrivateKey(key) {
  if (!key) throw new Error('A server-held Ed25519 privateKey is required to sign approvals.');
  if (typeof key === 'string') return createPrivateKey(key);
  if (typeof key === 'object' && key.type === 'private') return key;
  throw new Error('privateKey must be an Ed25519 PEM string or KeyObject.');
}

function asPublicKey(key) {
  if (!key) return null;
  if (typeof key === 'string') {
    const trimmed = key.trim();
    if (!trimmed) return null;
    // Allow single-line escaped newlines when passed through env vars.
    return createPublicKey(trimmed.replace(/\\n/g, '\n'));
  }
  if (typeof key === 'object' && key.type === 'public') return key;
  return null;
}

export function resolveApprovalPublicKey(explicitKey = null, env = process.env) {
  const candidate = explicitKey ?? env?.MOTION_STUDIO_APPROVAL_PUBLIC_KEY ?? null;
  if (!candidate) return null;
  try { return asPublicKey(candidate); } catch { return null; }
}

export function canonicalApprovalPayload(record) {
  return stableStringify({
    v: APPROVAL_VERSION,
    approvalId: record.approvalId,
    approved: true,
    projectId: record.projectId,
    runId: record.runId,
    app: record.app,
    toolName: record.toolName,
    argumentsSha256: record.argumentsSha256,
    approvedBy: record.approvedBy,
    issuedBy: record.issuedBy,
    approvedAt: record.approvedAt,
    expiresAt: record.expiresAt,
    singleUse: record.singleUse !== false
  });
}

function createSignedApprovalRecord({
  projectId,
  runId,
  app,
  toolName,
  args = {},
  approvedBy,
  issuedBy = DEFAULT_ISSUER,
  privateKey,
  singleUse = true,
  now = Date.now(),
  expiresInMs = 600000,
  requireCraftApp = false
} = {}) {
  const validApp = requireCraftApp ? CRAFT_APPS.has(app) : (typeof app === 'string' && APP_ID_PATTERN.test(app));
  if (!projectId || !runId || !validApp || !toolName || !approvedBy?.trim()) {
    throw new Error(requireCraftApp
      ? 'Project, run, craft app, tool name and approving actor are required.'
      : 'Project, run, app/server id, tool name and approving actor are required.');
  }
  if (!Number.isFinite(expiresInMs) || expiresInMs <= 0 || expiresInMs > MAX_EXPIRY_MS) {
    throw new Error('Approval expiry must be between 1 ms and 1 hour.');
  }
  if (issuedBy !== DEFAULT_ISSUER) {
    throw new Error('Approvals may only be issued by a human UI interaction (' + DEFAULT_ISSUER + ').');
  }
  const keyObj = asPrivateKey(privateKey);
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error('Approval signing key must be Ed25519.');
  }
  const record = {
    v: APPROVAL_VERSION,
    approvalId: randomUUID(),
    approved: true,
    projectId,
    runId,
    app,
    toolName,
    argumentsSha256: argumentDigest(args),
    approvedBy: approvedBy.trim(),
    issuedBy: DEFAULT_ISSUER,
    approvedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + expiresInMs).toISOString(),
    singleUse: singleUse !== false
  };
  const signature = sign(null, Buffer.from(canonicalApprovalPayload(record), 'utf8'), keyObj).toString('hex');
  return { ...record, signature };
}

export function createCraftOperationApproval(options = {}) {
  return createSignedApprovalRecord({ ...options, requireCraftApp: true });
}

export function createSignedToolApproval(options = {}) {
  return createSignedApprovalRecord({ ...options, requireCraftApp: false });
}

export function validateSignedToolApproval({
  approval,
  projectId,
  runId,
  app,
  toolName,
  args = {},
  publicKey,
  env = process.env,
  now = Date.now(),
  consumedApprovals = null,
  consume = false
} = {}) {
  if (!approval || typeof approval !== 'object' || approval.approved !== true) {
    return { valid: false, reason: 'Human-signed approval is required for this operation.' };
  }
  if (approval.v !== APPROVAL_VERSION || approval.issuedBy !== DEFAULT_ISSUER || typeof approval.signature !== 'string' || !HEX_SIG_PATTERN.test(approval.signature) || approval.signature.length !== 128) {
    return { valid: false, reason: 'Approval must be signed by the Studio UI server (unsigned or self-issued approvals are rejected).' };
  }
  const keyObj = resolveApprovalPublicKey(publicKey, env);
  if (!keyObj) {
    return { valid: false, reason: 'Approval verification public key is not configured; denying mutation by default.' };
  }
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    return { valid: false, reason: 'Approval verification public key must be Ed25519.' };
  }
  if (approval.projectId !== projectId || approval.runId !== runId || approval.app !== app || approval.toolName !== toolName) {
    return { valid: false, reason: 'Approval scope does not match this project, run, target app and tool.' };
  }
  if (approval.argumentsSha256 !== argumentDigest(args)) {
    return { valid: false, reason: 'Tool arguments differ from the approved operation.' };
  }
  const approvedAt = Date.parse(approval.approvedAt);
  const expiresAt = Date.parse(approval.expiresAt);
  if (!approval.approvalId || !approval.approvedBy?.trim() || !Number.isFinite(approvedAt) || !Number.isFinite(expiresAt) || expiresAt <= approvedAt || expiresAt - approvedAt > MAX_EXPIRY_MS) {
    return { valid: false, reason: 'Approval record is incomplete or has invalid timestamps.' };
  }
  if (approvedAt > now || expiresAt <= now) {
    return { valid: false, reason: 'Approval has expired or is not yet valid.' };
  }
  let signatureValid = false;
  try {
    signatureValid = verify(
      null,
      Buffer.from(canonicalApprovalPayload(approval), 'utf8'),
      keyObj,
      Buffer.from(approval.signature, 'hex')
    );
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    return { valid: false, reason: 'Approval signature verification failed.' };
  }
  const isSingleUse = approval.singleUse !== false;
  if (isSingleUse && consumedApprovals) {
    if (consumedApprovals.has(approval.approvalId)) {
      return { valid: false, reason: 'Approval has already been used (single-use replay rejected).' };
    }
    if (consume) consumedApprovals.add(approval.approvalId);
  }
  return { valid: true, approvalId: approval.approvalId, approvedBy: approval.approvedBy };
}

export function validateCraftOperationApproval(options = {}) {
  return validateSignedToolApproval(options);
}
