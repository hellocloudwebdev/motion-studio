import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTRACT_SCHEMA_VERSION,
  canTransitionRenderJob,
  resolveScopedConfig,
  validate3dAdapter,
  validateAdapterManifest,
  validateAgentToolContract,
  validateAiProviderContract,
  validateAnimationAdapter,
  validateAssetAdapter,
  validateExtensionNamespace,
  validateMcpOperationContract,
  validateRenderJob,
  validateRendererAdapter,
  validateSkillManifest
} from './contracts.mjs';

test('validateAdapterManifest accepts valid manifests and rejects traversal or invalid categories', () => {
  const valid = validateAdapterManifest({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    id: 'motion.hyperframes',
    name: 'HyperFrames',
    description: 'Primary HTML/GSAP 2D renderer',
    version: '0.8.86',
    category: 'renderer',
    capabilities: ['2d-motion', 'kinetic-typography'],
    platforms: ['win32', 'darwin', 'linux'],
    skills: ['hyperframes-gsap'],
    entry: './adapter/index.mjs',
    builtin: true,
    defaultEnabled: true
  });
  assert.equal(valid.valid, true, JSON.stringify(valid.issues));

  const bad = validateAdapterManifest({
    schemaVersion: '9.9.9',
    id: 'BAD ID',
    name: '',
    description: 'Bad',
    version: 'not-semver',
    category: 'unknown',
    capabilities: [],
    entry: '../escape.mjs'
  });
  assert.equal(bad.valid, false);
  const codes = new Set(bad.issues.map(i => i.code));
  assert.ok(codes.has('UNSUPPORTED_SCHEMA_VERSION'));
  assert.ok(codes.has('INVALID_ADAPTER_ID'));
  assert.ok(codes.has('INVALID_ADAPTER_CATEGORY'));
  assert.ok(codes.has('EMPTY_ARRAY'));
  assert.ok(codes.has('UNSAFE_ENTRY_PATH'));
});

test('adapter interface validators enforce required methods per adapter kind', () => {
  const noop = () => {};
  assert.equal(validateRendererAdapter({ id: 'motion.hf', category: 'renderer', validate: noop, prepare: noop, render: noop, cancel: noop, dispose: noop }).valid, true);
  assert.equal(validateRendererAdapter({ id: 'motion.hf', validate: noop }).valid, false);
  assert.equal(validateAnimationAdapter({ id: 'motion.gsap', category: 'animation', validate: noop, compile: noop, evaluateAtFrame: noop }).valid, true);
  assert.equal(validate3dAdapter({ id: 'motion.blender', category: '3d', validate: noop, prepare: noop, render: noop, cancel: noop }).valid, true);
  assert.equal(validateAssetAdapter({ id: 'motion.lottie', category: 'asset', inspect: noop, importAsset: noop }).valid, true);
  assert.equal(validateAssetAdapter({ id: 'motion.lottie', category: 'renderer', inspect: noop, importAsset: noop }).valid, false);
});

test('provider, tool, skill, and MCP operation contracts enforce schemas and risk tiers', () => {
  const noop = () => {};
  assert.equal(validateAiProviderContract({ id: 'openrouter', name: 'OpenRouter', models: [{ id: 'openrouter/free' }], validateCredentials: noop, generate: noop, stream: noop }).valid, true);
  assert.equal(validateAiProviderContract({ id: 'bad', name: 'X', models: [{}] }).valid, false);

  assert.equal(validateAgentToolContract({ name: 'save_project', risk: 'write', description: 'Save IR', parameters: { type: 'object' }, execute: noop }).valid, true);
  assert.equal(validateAgentToolContract({ name: 'bad tool', risk: 'sudo', description: '', parameters: { type: 'string' } }).valid, false);

  assert.equal(validateSkillManifest({ id: 'hyperframes-gsap', name: 'HyperFrames + GSAP', description: '2D authoring', version: '1.0.0', adapterId: 'motion.hyperframes', triggers: ['kinetic typography'] }).valid, true);
  assert.equal(validateSkillManifest({ id: 'BAD', name: '', description: '', version: 'x' }).valid, false);

  assert.equal(validateMcpOperationContract({ serverId: 'motion-studio', toolName: 'video.render_project', permissionScope: 'render', risk: 'render', requiresApproval: true, projectScoped: true }).valid, true);
  assert.equal(validateMcpOperationContract({ serverId: 'motion-studio', toolName: 'video.x', permissionScope: 'root', risk: 'write', requiresApproval: 'yes' }).valid, false);
});

test('render job validation and state transitions stay fail-closed', () => {
  const job = {
    id: 'job-1',
    projectId: 'demo-proj',
    idempotencyKey: 'idem-1',
    status: 'created',
    progress: 0,
    currentStage: 'created',
    projectIrSha256: 'a'.repeat(64),
    createdAt: '2026-12-29T15:00:00.000Z'
  };
  assert.equal(validateRenderJob(job).valid, true);
  assert.equal(validateRenderJob({ ...job, status: 'bogus', progress: 150, error: { code: 'E', message: 'm' } }).valid, false);

  assert.equal(canTransitionRenderJob('created', 'validating'), true);
  assert.equal(canTransitionRenderJob('created', 'completed'), false);
  assert.equal(canTransitionRenderJob('completed', 'rendering'), false);
  assert.equal(canTransitionRenderJob('failed', 'queued'), true);
  assert.equal(canTransitionRenderJob('cancelled', 'queued'), true);
});

test('resolveScopedConfig applies global < project < thread precedence and ignores prototype keys', () => {
  const { resolved, sources } = resolveScopedConfig({
    global: { hyperframes: true, blender: false, theme: 'dark' },
    project: { blender: true },
    thread: { theme: 'light', ['__proto__']: { polluted: true } }
  });
  assert.deepEqual(resolved, { hyperframes: true, blender: true, theme: 'light' });
  assert.deepEqual(sources, { hyperframes: 'global', blender: 'project', theme: 'thread' });
  assert.equal(({}).polluted, undefined);
});

test('validateExtensionNamespace rejects reserved IR root keys and non-object payloads', () => {
  assert.equal(validateExtensionNamespace('motion.blender', { samples: 64 }).valid, true);
  assert.equal(validateExtensionNamespace('scenes', {}).valid, false);
  assert.equal(validateExtensionNamespace('motion.lottie', []).valid, false);
});
