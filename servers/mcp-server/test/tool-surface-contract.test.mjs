import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMotionStudioMcpServer } from '../src/register-tools.mjs';

// Frozen Phase 0 contract snapshot of all 56 video.* tools registered by
// servers/mcp-server/src/register-tools.mjs. Keep these tool names, property
// names, JSON schema types, and required flags backward compatible when adding
// new async render.* tools in Phase 2.
const FROZEN_VIDEO_TOOL_CONTRACT = Object.freeze({
  'video.analyze_reference_video': {
    required: ['videoPath'],
    properties: { sceneThreshold: 'number', sourceRoot: 'string', videoPath: 'string' }
  },
  'video.approve_asset_rights': {
    required: ['actor', 'assetId', 'license', 'registry', 'usageScope'],
    properties: {
      actor: 'string', assetId: 'string', attribution: 'null|string', expiresAt: 'null|string',
      license: 'string', note: 'string', registry: 'object', usageScope: 'string'
    }
  },
  'video.attach_asset_registry': {
    required: ['project', 'registry'],
    properties: { project: 'object', registry: 'object' }
  },
  'video.authorize_production_stage': {
    required: ['approval', 'hostReadiness', 'projectId', 'runId', 'stage'],
    properties: {
      approval: 'object', hostReadiness: 'object', now: 'number',
      projectId: 'string', runId: 'string', stage: 'string'
    }
  },
  'video.build_design_component': {
    required: ['component', 'props'],
    properties: { component: 'string', props: 'object' }
  },
  'video.build_execution_graph': {
    required: ['project'],
    properties: { availableEngines: 'array', project: 'object' }
  },
  'video.calculate_type_scale': {
    required: ['height', 'width'],
    properties: { height: 'integer', width: 'integer' }
  },
  'video.call_mcp_tool': {
    required: ['serverId', 'toolName'],
    properties: {
      approval: 'object', arguments: 'object', projectId: 'string',
      runId: 'string', serverId: 'string', toolName: 'string'
    }
  },
  'video.capture_learning': {
    required: ['project'],
    properties: { project: 'object' }
  },
  'video.compare_delivery_packages': {
    required: ['packageDirA', 'packageDirB'],
    properties: { packageDirA: 'string', packageDirB: 'string' }
  },
  'video.compile_planning_artifacts': {
    required: ['planning'],
    properties: { planning: 'object' }
  },
  'video.create_production_brief': {
    required: ['intake'],
    properties: { intake: 'object' }
  },
  'video.create_project_template': {
    required: ['name'],
    properties: {
      durationSeconds: 'integer', fps: 'number', height: 'integer', name: 'string', width: 'integer'
    }
  },
  'video.delete_project': {
    required: ['projectId'],
    properties: { approval: 'object', projectId: 'string', runId: 'string' }
  },
  'video.delete_skill': {
    required: ['id'],
    properties: { id: 'string' }
  },
  'video.doctor': {
    required: [],
    properties: {}
  },
  'video.evaluate_host_readiness': {
    required: ['hostChecks', 'routePlan'],
    properties: { hostChecks: 'object', routePlan: 'object' }
  },
  'video.export_editorial_interchange': {
    required: ['assembly'],
    properties: {
      allowUnsupportedClips: 'boolean', assembly: 'object', assetRoot: 'string',
      height: 'integer', sequenceName: 'string', width: 'integer'
    }
  },
  'video.generate_gradient_image': {
    required: ['outputName', 'projectId'],
    properties: {
      height: 'integer', outputName: 'string', palette: 'array',
      projectId: 'string', seed: 'integer', width: 'integer'
    }
  },
  'video.generate_media_derivatives': {
    required: ['outputDirectory', 'sourcePath'],
    properties: {
      ffmpegPath: 'string', ffprobePath: 'string', outputDirectory: 'string',
      overwrite: 'boolean', profile: 'string', sourcePath: 'string',
      thumbnailAtSeconds: 'number', timeoutMs: 'integer'
    }
  },
  'video.generate_music_bed': {
    required: ['durationSeconds', 'outputName', 'projectId'],
    properties: {
      bpm: 'integer', durationSeconds: 'number', key: 'string',
      mood: 'string', outputName: 'string', projectId: 'string'
    }
  },
  'video.generate_narration': {
    required: ['projectId'],
    properties: {
      authMode: 'string', baseUrl: 'string', gain: 'number', locale: 'string',
      mcpTool: 'string', mcpUrl: 'string', model: 'string', projectId: 'string',
      pronunciation: 'array', provider: 'string', speed: 'number',
      timeoutMs: 'integer', transport: 'string', voiceId: 'string'
    }
  },
  'video.generate_sfx': {
    required: ['kind', 'outputName', 'projectId'],
    properties: { durationSeconds: 'number', kind: 'string', outputName: 'string', projectId: 'string' }
  },
  'video.generate_video_clip': {
    required: ['outputName', 'projectId'],
    properties: {
      durationFrames: 'integer', fps: 'number', height: 'integer', outputName: 'string',
      palette: 'array', projectId: 'string', seed: 'integer', width: 'integer'
    }
  },
  'video.get_project': {
    required: ['projectId'],
    properties: { projectId: 'string' }
  },
  'video.get_skill': {
    required: ['id'],
    properties: { id: 'string' }
  },
  'video.get_template': {
    required: ['name', 'registryPath'],
    properties: { name: 'string', registryPath: 'string', runningVersion: 'string', version: 'string' }
  },
  'video.list_effectcraft_effects': {
    required: [],
    properties: { category: 'string', gpuOnly: 'boolean', query: 'string' }
  },
  'video.list_mcp_servers': {
    required: [],
    properties: {}
  },
  'video.list_mcp_tools': {
    required: ['serverId'],
    properties: { serverId: 'string' }
  },
  'video.list_project_artifacts': {
    required: ['projectId'],
    properties: { projectId: 'string' }
  },
  'video.list_projects': {
    required: [],
    properties: {}
  },
  'video.list_skills': {
    required: [],
    properties: {}
  },
  'video.list_templates': {
    required: [],
    properties: { registryPath: 'string', status: 'string' }
  },
  'video.package_delivery': {
    required: ['projectId'],
    properties: {
      burnSubtitles: 'boolean', colorGrade: 'object', exportStems: 'boolean',
      includeEngineProjects: 'boolean', projectId: 'string', quality: 'string',
      subtitleLanguage: 'string'
    }
  },
  'video.plan_creative_workflow': {
    required: ['brief'],
    properties: { brief: 'object' }
  },
  'video.plan_editorial_assembly': {
    required: ['project'],
    properties: { project: 'object', sequenceName: 'string' }
  },
  'video.probe_asset': {
    required: ['filePath'],
    properties: { filePath: 'string', timeoutMs: 'integer' }
  },
  'video.produce': {
    required: ['projectId'],
    properties: { autoRepair: 'boolean', exportStems: 'boolean', projectId: 'string', quality: 'string' }
  },
  'video.rename_project': {
    required: ['projectId'],
    properties: { name: 'string', objective: 'string', projectId: 'string' }
  },
  'video.render_blender_scene': {
    required: ['projectId', 'sceneId'],
    properties: { projectId: 'string', sceneId: 'string' }
  },
  'video.render_effectcraft_scene': {
    required: ['projectId', 'sceneId'],
    properties: { projectId: 'string', quality: 'string', sceneId: 'string' }
  },
  'video.render_mixed': {
    required: ['projectId'],
    properties: { allowGaps: 'boolean', projectId: 'string', quality: 'string', threads: 'integer' }
  },
  'video.render_project': {
    required: ['project'],
    properties: { project: 'object', quality: 'string' }
  },
  'video.render_threejs_scene': {
    required: ['projectId', 'sceneId'],
    properties: { projectId: 'string', quality: 'string', sceneId: 'string' }
  },
  'video.route_scenes': {
    required: ['project'],
    properties: { availableEngines: 'array', project: 'object' }
  },
  'video.run_project_qa': {
    required: ['project'],
    properties: { availableEngines: 'array', project: 'object' }
  },
  'video.run_repair_loop': {
    required: ['projectId'],
    properties: { dryRun: 'boolean', maxCycles: 'integer', projectId: 'string', quality: 'string' }
  },
  'video.save_project': {
    required: ['project', 'projectId'],
    properties: { expectedRevision: 'integer', project: 'object', projectId: 'string' }
  },
  'video.save_skill': {
    required: ['body', 'id'],
    properties: { body: 'string', description: 'string', id: 'string', name: 'string' }
  },
  'video.scan_asset_directory': {
    required: ['rootPath'],
    properties: { includeHidden: 'boolean', maxFiles: 'integer', recursive: 'boolean', rootPath: 'string' }
  },
  'video.validate_editorial_assembly': {
    required: ['assembly'],
    properties: { assembly: 'object' }
  },
  'video.validate_planning_artifacts': {
    required: ['planning'],
    properties: { planning: 'object' }
  },
  'video.validate_production_brief': {
    required: ['brief'],
    properties: { brief: 'object' }
  },
  'video.validate_project': {
    required: ['project'],
    properties: { project: 'object' }
  },
  'video.verify_asset_registry': {
    required: ['registry'],
    properties: { registry: 'object', rootPath: 'string' }
  }
});

function summarizeToolSchema(tool) {
  const props = tool.inputSchema?.properties || {};
  const properties = Object.fromEntries(
    Object.keys(props).sort().map(key => {
      const prop = props[key];
      const type = Array.isArray(prop.type)
        ? [...prop.type].sort().join('|')
        : (prop.type || (Array.isArray(prop.anyOf) ? prop.anyOf.map(item => item.type).sort().join('|') : 'unknown'));
      return [key, type];
    })
  );
  return {
    required: [...(tool.inputSchema?.required || [])].sort(),
    properties
  };
}

async function withInMemoryClient(fn) {
  const projectsRoot = await mkdtemp(path.join(os.tmpdir(), 'ms-mcp-contract-proj-'));
  const skillsRoot = await mkdtemp(path.join(os.tmpdir(), 'ms-mcp-contract-skills-'));
  const server = createMotionStudioMcpServer({ projectsRoot, skillsRoot });
  const client = new Client({ name: 'tool-surface-contract-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    await fn({ client, projectsRoot, skillsRoot });
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
    await rm(projectsRoot, { recursive: true, force: true });
    await rm(skillsRoot, { recursive: true, force: true });
  }
}

test('all 56 video.* MCP tool names, schema properties, types, and required flags match Phase 0 snapshot', async () => {
  await withInMemoryClient(async ({ client }) => {
    const { tools } = await client.listTools();
    const videoTools = tools.filter(tool => tool.name.startsWith('video.'));
    assert.equal(videoTools.length, 56);

    const actual = Object.fromEntries(
      videoTools
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(tool => [tool.name, summarizeToolSchema(tool)])
    );
    assert.deepEqual(actual, FROZEN_VIDEO_TOOL_CONTRACT);
  });
});

test('representative video.* MCP tool error shapes remain stable', async () => {
  await withInMemoryClient(async ({ client }) => {
    const invalidValidation = await client.callTool({ name: 'video.validate_project', arguments: { project: {} } });
    assert.notEqual(invalidValidation.isError, true);
    const valBody = JSON.parse(invalidValidation.content[0].text);
    assert.equal(valBody.valid, false);
    assert.ok(Array.isArray(valBody.issues) && valBody.issues.length > 0);

    const invalidRender = await client.callTool({ name: 'video.render_project', arguments: { project: {} } });
    assert.equal(invalidRender.isError, true);
    const renderBody = JSON.parse(invalidRender.content[0].text);
    assert.equal(renderBody.valid, false);
    assert.ok(Array.isArray(renderBody.issues) && renderBody.issues.length > 0);

    const invalidSave = await client.callTool({ name: 'video.save_project', arguments: { projectId: 'bad-save', project: {} } });
    assert.equal(invalidSave.isError, true);
    const saveBody = JSON.parse(invalidSave.content[0].text);
    assert.equal(saveBody.saved, false);
    assert.equal(saveBody.validation?.valid, false);

    const templateRes = await client.callTool({ name: 'video.create_project_template', arguments: { name: 'Conflict Test', durationSeconds: 2 } });
    const template = JSON.parse(templateRes.content[0].text);
    template.project.id = 'conflict-proj';
    const firstSave = await client.callTool({ name: 'video.save_project', arguments: { projectId: 'conflict-proj', project: template } });
    assert.notEqual(firstSave.isError, true);
    const conflictSave = await client.callTool({ name: 'video.save_project', arguments: { projectId: 'conflict-proj', project: template, expectedRevision: 99 } });
    assert.equal(conflictSave.isError, true);
    const conflictBody = JSON.parse(conflictSave.content[0].text);
    assert.equal(conflictBody.saved, false);
    assert.equal(conflictBody.conflict, true);
    assert.equal(conflictBody.currentRevision, 1);
    assert.equal(conflictBody.expectedRevision, 99);

    const deleteDenied = await client.callTool({ name: 'video.delete_project', arguments: { projectId: 'conflict-proj' } });
    assert.equal(deleteDenied.isError, true);
    const deleteBody = JSON.parse(deleteDenied.content[0].text);
    assert.equal(deleteBody.ok, false);
    assert.equal(deleteBody.governanceGate, 'motion-studio');
    assert.equal(deleteBody.toolName, 'video.delete_project');
    assert.equal(typeof deleteBody.reason, 'string');
    assert.equal(typeof deleteBody.guidance, 'string');

    const missingProject = await client.callTool({ name: 'video.get_project', arguments: { projectId: 'does-not-exist' } });
    assert.equal(missingProject.isError, true);
    assert.ok(missingProject.content?.[0]?.text);

    const templatesRes = await client.callTool({ name: 'video.list_templates', arguments: {} });
    assert.notEqual(templatesRes.isError, true);
    const templatesBody = JSON.parse(templatesRes.content[0].text);
    assert.equal(templatesBody.source, 'shipped-templates');
    assert.equal(templatesBody.count, templatesBody.templates.length);
    assert.ok(templatesBody.templates.length >= 6);
    assert.ok(templatesBody.templates.some(t => t.id === 'startup-ad'));
    assert.ok(templatesBody.templates.some(t => t.id === 'acceptance/narrated-explainer'));
    const retiredRes = await client.callTool({ name: 'video.list_templates', arguments: { status: 'retired' } });
    assert.notEqual(retiredRes.isError, true);
    assert.equal(JSON.parse(retiredRes.content[0].text).count, 0);
  });
});
