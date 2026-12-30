import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMotionStudioMcpServer } from '../src/register-tools.mjs';

test('video.capture_learning passes { project } to captureProductionLearning (TD-BUG-01)', async () => {
  const server = createMotionStudioMcpServer();
  const client = new Client({ name: 'capture-learning-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const project = {
      schemaVersion: '1.0.0',
      project: { id: 'learn-demo', name: 'Learn Demo' },
      brand: { colors: { primary: '#38bdf8' }, fonts: { body: 'Inter' } },
      provenance: {
        decisions: [{ type: 'concept', selectedConcept: 'Bold minimal opener', rationale: 'Clarity' }]
      },
      scenes: [{ id: 'scene-01', durationFrames: 90, layers: [] }],
      qa: {
        repairHistory: [{
          runId: 'run-1',
          attempt: 1,
          status: 'applied',
          retestResult: 'passed',
          patch: { defectIds: ['TEXT_OVERFLOW#1'], ops: [{ type: 'set_typography' }] }
        }]
      }
    };

    const res = await client.callTool({ name: 'video.capture_learning', arguments: { project } });
    assert.notEqual(res.isError, true);
    const body = JSON.parse(res.content[0].text);
    assert.equal(body.projectId, 'learn-demo');
    assert.equal(body.counts.decisions, 1);
    assert.equal(body.counts.repairOutcomes, 1);
    assert.equal(body.counts.candidatePatterns, 1);
    assert.deepEqual(body.scopes.user.colors, { primary: '#38bdf8' });
    assert.equal(body.scopes.patterns[0].kind, 'workflow-documentation');

    const badRes = await client.callTool({ name: 'video.capture_learning', arguments: { project: {} } });
    assert.equal(badRes.isError, true);
    assert.match(badRes.content[0].text, /project\.id/);
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
});
