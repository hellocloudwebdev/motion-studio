import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  generateFishAudioSpeech,
  listFishAudioVoices,
  listFishAudioMcpTools,
  resolveFishAudioOptions,
  resolveFishAudioConfig,
  normalizeFishAudioEndpointUrl,
  extractMcpAudioBytes,
  FISH_AUDIO_DEFAULT_BASE_URL,
  FISH_AUDIO_DEFAULT_MCP_URL,
  FISH_AUDIO_DEFAULT_MODEL,
  FISH_AUDIO_MODELS,
  FISH_AUDIO_DEFAULT_MCP_TOOL,
  FISH_AUDIO_TERMS_NOTE
} from './fish-audio.mjs';
import { generateProjectNarration } from './narration.mjs';

const TEST_API_KEY = 'fish-test-key-not-a-real-credential';

function ffmpegAvailable() {
  try { return spawnSync('ffprobe', ['-version'], { stdio: 'ignore', shell: false }).status === 0; }
  catch { return false; }
}

// Synthesizes a valid 16-bit PCM wav: a constant tone followed by trailing silence,
// so the shared FFmpeg silence trim has something measurable to remove.
function wavBytes({ durationSeconds = 1, trailingSilenceSeconds = 0.5, sampleRate = 44100, channels = 1, frequency = 440 } = {}) {
  const toneSamples = Math.floor(durationSeconds * sampleRate), silentSamples = Math.floor(trailingSilenceSeconds * sampleRate);
  const dataLength = (toneSamples + silentSamples) * channels * 2;
  const buffer = Buffer.alloc(44 + dataLength);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataLength, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataLength, 40);
  for (let index = 0; index < toneSamples * channels; index++) buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * Math.floor(index / channels)) / sampleRate) * 12000), 44 + index * 2);
  return buffer;
}

function audioResponse(bytes) {
  return new Response(bytes, { status: 200, headers: { 'content-type': 'audio/wav' } });
}

function errorResponse(status, message) {
  return new Response(JSON.stringify({ message, status }), { status, headers: { 'content-type': 'application/json' } });
}

test('resolves Fish Audio credentials from the environment and requires a key', () => {
  assert.equal(FISH_AUDIO_DEFAULT_MODEL, 's3-pro-free');
  assert.ok(FISH_AUDIO_MODELS.includes('s3-pro') && FISH_AUDIO_MODELS.includes('drama-3') && FISH_AUDIO_MODELS.includes('s2-pro') && FISH_AUDIO_MODELS.includes('s1'));
  assert.throws(() => resolveFishAudioOptions({}), /FISH_AUDIO_API_KEY \(or FISH_API_KEY\) is required/);
  assert.throws(() => resolveFishAudioOptions({ FISH_API_KEY: ' ' }), /FISH_AUDIO_API_KEY \(or FISH_API_KEY\) is required/);
  assert.deepEqual(resolveFishAudioOptions({ FISH_AUDIO_API_KEY: TEST_API_KEY }), { apiKey: TEST_API_KEY, model: FISH_AUDIO_DEFAULT_MODEL, voiceId: undefined });
  assert.deepEqual(resolveFishAudioOptions({ FISH_API_KEY: TEST_API_KEY, FISH_AUDIO_MODEL: 's1' }), { apiKey: TEST_API_KEY, model: 's1', voiceId: undefined });
  assert.deepEqual(resolveFishAudioOptions({ FISH_AUDIO_API_KEY: TEST_API_KEY, FISH_AUDIO_MODEL: 'env-model' }, { model: 'flag-model' }), { apiKey: TEST_API_KEY, model: 'flag-model', voiceId: undefined });
  assert.equal(resolveFishAudioOptions({ FISH_AUDIO_API_KEY: TEST_API_KEY, FISH_AUDIO_VOICE_ID: '  voice-from-env  ' }).voiceId, 'voice-from-env');
  assert.equal(resolveFishAudioOptions({ FISH_AUDIO_API_KEY: TEST_API_KEY }, { voiceId: 'flag-voice' }).voiceId, 'flag-voice');
});

test('rejects speech generation before any network call when no key is configured', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-speech-fish-'));
  try {
    let fetchCalled = false;
    await assert.rejects(generateFishAudioSpeech('Hello.', { projectRoot: root, outputPath: path.join(root, 'out.wav'), env: {}, fetchImpl: async () => { fetchCalled = true; return audioResponse(wavBytes()); } }), /FISH_AUDIO_API_KEY \(or FISH_API_KEY\) is required/);
    assert.equal(fetchCalled, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('maps Fish Audio HTTP errors to clear messages without echoing the key', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-speech-fish-'));
  try {
    for (const [status, message] of [[401, 'Invalid API key'], [429, 'Rate limit exceeded, retry later']]) {
      await assert.rejects(
        generateFishAudioSpeech('Hello.', { projectRoot: root, outputPath: path.join(root, 'assets', 'narration', 'segment-001.wav'), apiKey: TEST_API_KEY, fetchImpl: async () => errorResponse(status, message) }),
        new RegExp('Fish Audio TTS API returned ' + status + ': ' + message)
      );
    }
    await assert.rejects(
      generateFishAudioSpeech('Hello.', { projectRoot: root, outputPath: path.join(root, 'out.wav'), apiKey: TEST_API_KEY, fetchImpl: async () => errorResponse(500, 'provider exploded') }),
      /Fish Audio TTS API returned 500: provider exploded/
    );
    const listing = await readdir(path.join(root, 'assets', 'narration'));
    assert.equal(listing.filter(name => name.startsWith('.speech-fish-')).length, 0, 'failed requests must not leave temp files behind');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects output paths that escape the project workspace before contacting the provider', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-speech-fish-'));
  try {
    let fetchCalled = false;
    await assert.rejects(generateFishAudioSpeech('Unsafe output path.', { projectRoot: root, outputPath: path.join(root, '..', 'outside.wav'), apiKey: TEST_API_KEY, fetchImpl: async () => { fetchCalled = true; return audioResponse(wavBytes()); } }), /must remain inside/);
    assert.equal(fetchCalled, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('generates verified, silence-trimmed wav output through the Fish Audio contract', async t => {
  if (!ffmpegAvailable()) { t.skip('This runner does not have its platform FFmpeg tools installed.'); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-speech-fish-'));
  try {
    const requests = [];
    const fetchImpl = async (url, options) => { requests.push({ url, options }); return audioResponse(wavBytes({ durationSeconds: 2, trailingSilenceSeconds: 0.5 })); };
    const output = path.join(root, 'assets', 'narration', 'segment-001.wav');
    const receipt = await generateFishAudioSpeech('Hello from Fish Audio.', { projectRoot: root, outputPath: output, apiKey: TEST_API_KEY, fetchImpl, timeoutMs: 30_000 });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://api.fish.audio/v1/tts');
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].options.headers.model, FISH_AUDIO_DEFAULT_MODEL, 'the model id travels in the model header');
    assert.equal(requests[0].options.headers.Authorization, 'Bearer ' + TEST_API_KEY);
    assert.deepEqual(JSON.parse(requests[0].options.body), { text: 'Hello from Fish Audio.', format: 'wav', sample_rate: 44100 });
    assert.equal(receipt.provider, 'fish-audio');
    assert.equal(receipt.model, FISH_AUDIO_DEFAULT_MODEL);
    assert.equal(receipt.verified, true);
    assert.equal(receipt.output, output);
    assert.equal(receipt.sha256, createHash('sha256').update(await readFile(output)).digest('hex'));
    assert.equal(receipt.byteSize, (await stat(output)).size);
    assert.ok(receipt.byteSize > 0);
    assert.equal(receipt.audio.sampleRate, 44100);
    assert.equal(receipt.audio.channels, 1);
    assert.ok(receipt.audio.durationSeconds > receipt.sourceAudioDurationSeconds * 0.5, 'the narration body must survive the trim');
    assert.ok(receipt.sourceAudioDurationSeconds > receipt.audio.durationSeconds, 'trailing silence must be trimmed');
    assert.ok(receipt.trailingSilenceTrimmed > 0);
    assert.deepEqual(receipt.providerTerms, { free: true, noTTFA_or_DPA: true, note: FISH_AUDIO_TERMS_NOTE });
    const listing = await readdir(root);
    assert.equal(listing.filter(name => name.startsWith('.speech-fish-')).length, 0, 'temp files must be cleaned up');
    assert.equal(listing.includes('assets'), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('normalizes and validates direct and custom Fish Audio base URLs and MCP URLs', () => {
  assert.equal(normalizeFishAudioEndpointUrl('https://api.fish.audio/', { stripTtsSuffix: true }), FISH_AUDIO_DEFAULT_BASE_URL);
  assert.equal(normalizeFishAudioEndpointUrl('https://proxy.example.com/fish/v1/tts', { stripTtsSuffix: true }), 'https://proxy.example.com/fish');
  assert.equal(normalizeFishAudioEndpointUrl('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080');
  assert.equal(normalizeFishAudioEndpointUrl('http://localhost:9000/mcp'), 'http://localhost:9000/mcp');
  assert.throws(() => normalizeFishAudioEndpointUrl('http://remote.example.com'), /must use https:\/\//);
  assert.throws(() => normalizeFishAudioEndpointUrl('https://user:pass@proxy.example.com'), /embedded credentials/);
  assert.throws(() => normalizeFishAudioEndpointUrl('https://proxy.example.com?token=1'), /query strings or fragments/);
  assert.throws(() => normalizeFishAudioEndpointUrl('https://proxy.example.com#frag'), /query strings or fragments/);
});

test('resolves Fish Audio config across api/mcp transports and auto/api-key/bearer/none auth modes', () => {
  const defaultCfg = resolveFishAudioConfig({ FISH_AUDIO_API_KEY: TEST_API_KEY });
  assert.equal(defaultCfg.transport, 'api');
  assert.equal(defaultCfg.baseUrl, FISH_AUDIO_DEFAULT_BASE_URL);
  assert.equal(defaultCfg.ttsUrl, 'https://api.fish.audio/v1/tts');
  assert.equal(defaultCfg.authMode, 'api-key');
  assert.equal(defaultCfg.authorizationHeader, 'Bearer ' + TEST_API_KEY);

  const bearerCfg = resolveFishAudioConfig({ FISH_AUDIO_API_KEY: TEST_API_KEY, FISH_AUDIO_AUTH_TOKEN: 'oauth-token-123', FISH_AUDIO_BASE_URL: 'https://proxy.example.com/tts' });
  assert.equal(bearerCfg.authMode, 'bearer');
  assert.equal(bearerCfg.authorizationHeader, 'Bearer oauth-token-123');
  assert.equal(bearerCfg.ttsUrl, 'https://proxy.example.com/tts/v1/tts');

  assert.throws(() => resolveFishAudioConfig({}, { authMode: 'none' }), /authMode "none" is not allowed against the default Fish Audio endpoint/);
  const localNone = resolveFishAudioConfig({}, { baseUrl: 'http://127.0.0.1:8080', authMode: 'none' });
  assert.equal(localNone.authMode, 'none');
  assert.equal(localNone.authorizationHeader, undefined);

  assert.throws(() => resolveFishAudioConfig({ FISH_AUDIO_API_KEY: TEST_API_KEY }, { transport: 'mcp' }), /FISH_AUDIO_MCP_URL/);
  const mcpCfg = resolveFishAudioConfig({ FISH_AUDIO_AUTH_TOKEN: 'mcp-tok', FISH_AUDIO_MCP_URL: 'https://mcp.example.com/fish' }, { transport: 'mcp', mcpTool: 'fish_tts' });
  assert.equal(mcpCfg.transport, 'mcp');
  assert.equal(mcpCfg.mcpUrl, 'https://mcp.example.com/fish');
  assert.equal(mcpCfg.mcpTool, 'fish_tts');
  assert.equal(mcpCfg.authMode, 'bearer');
  assert.equal(mcpCfg.authorizationHeader, 'Bearer mcp-tok');
});

test('listFishAudioMcpTools defaults Fish Audio to api.fish.audio/mcp and refuses blank mcpUrl for custom baseUrl', async () => {
  const seen = [];
  const res = await listFishAudioMcpTools({
    apiKey: TEST_API_KEY,
    env: {},
    mcpClientFactory: async opts => {
      seen.push(opts);
      return {
        listTools: async () => ({ tools: [{ name: 'text_to_speech', description: 'Convert text to speech' }] }),
        close: async () => {}
      };
    }
  });
  assert.equal(res.ok, true);
  assert.equal(seen[0].mcpUrl, FISH_AUDIO_DEFAULT_MCP_URL);
  assert.equal(res.tools[0].name, 'text_to_speech');

  await assert.rejects(
    () => listFishAudioMcpTools({ apiKey: TEST_API_KEY, baseUrl: 'https://custom.example.com', env: {} }),
    /mcpUrl is required/
  );
});

test('supports custom baseUrl with authMode none, secretStore bearer fallback, and MCP transport audio generation', async t => {
  if (!ffmpegAvailable()) { t.skip('This runner does not have its platform FFmpeg tools installed.'); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-speech-fish-modes-'));
  try {
    const sampleWav = wavBytes({ durationSeconds: 1.5, trailingSilenceSeconds: 0.4 });
    const seenFetch = [];
    const customReceipt = await generateFishAudioSpeech('Custom proxy line.', {
      projectRoot: root,
      outputPath: path.join(root, 'assets', 'custom.wav'),
      env: {},
      baseUrl: 'http://127.0.0.1:8088/v1/tts',
      authMode: 'none',
      fetchImpl: async (url, options) => { seenFetch.push({ url, options }); return audioResponse(sampleWav); }
    });
    assert.equal(seenFetch[0].url, 'http://127.0.0.1:8088/v1/tts');
    assert.equal(seenFetch[0].options.headers.Authorization, undefined);
    assert.equal(customReceipt.transport, 'api');
    assert.equal(customReceipt.authMode, 'none');
    assert.equal(customReceipt.verified, true);

    const storeCalls = [];
    const fakeStore = {
      getSecret: async name => { storeCalls.push(name); return name === 'FISH_AUDIO_AUTH_TOKEN' ? 'vault-bearer-token' : null; }
    };
    const seenMcp = [];
    const mcpClientFactory = async ({ mcpUrl, authorizationHeader, model }) => ({
      callTool: async payload => {
        seenMcp.push({ mcpUrl, authorizationHeader, model, payload });
        return { content: [{ type: 'audio', mimeType: 'audio/wav', data: sampleWav.toString('base64') }] };
      },
      close: async () => {}
    });
    const mcpReceipt = await generateFishAudioSpeech('MCP narration line.', {
      projectRoot: root,
      outputPath: path.join(root, 'assets', 'mcp.wav'),
      env: {},
      transport: 'mcp',
      mcpUrl: 'https://mcp.example.com/tts',
      secretStore: fakeStore,
      mcpClientFactory
    });
    assert.deepEqual(storeCalls, ['FISH_AUDIO_API_KEY', 'FISH_AUDIO_AUTH_TOKEN']);
    assert.equal(seenMcp.length, 1);
    assert.equal(seenMcp[0].mcpUrl, 'https://mcp.example.com/tts');
    assert.equal(seenMcp[0].authorizationHeader, 'Bearer vault-bearer-token');
    assert.equal(seenMcp[0].payload.name, FISH_AUDIO_DEFAULT_MCP_TOOL);
    assert.equal(mcpReceipt.transport, 'mcp');
    assert.equal(mcpReceipt.authMode, 'bearer');
    assert.equal(mcpReceipt.mcpTool, FISH_AUDIO_DEFAULT_MCP_TOOL);
    assert.equal(mcpReceipt.verified, true);

    // extractMcpAudioBytes handles resource blobs and rejects errors/empty payloads
    const blobBytes = extractMcpAudioBytes({ content: [{ type: 'resource', resource: { blob: sampleWav.toString('base64') } }] });
    assert.equal(blobBytes.length, sampleWav.length);
    assert.throws(() => extractMcpAudioBytes({ isError: true, content: [{ type: 'text', text: 'boom' }] }), /Fish Audio MCP tool error: boom/);
    assert.throws(() => extractMcpAudioBytes({ content: [] }), /no inline audio bytes/);

    // Shared narration helper defaults to fish-audio and records non-secret provenance
    const project = {
      project: { id: 'fish-helper-smoke', frameRate: { numerator: 30, denominator: 1 }, totalDurationFrames: 180 },
      scenes: [{ id: 's1', startFrame: 0, durationFrames: 180 }],
      production: { script: [{ narration: 'Helper narration test.' }] },
      assets: [],
      audio: { tracks: [] },
      captions: []
    };
    const generated = await generateProjectNarration(project, {
      projectRoot: root,
      baseUrl: 'http://127.0.0.1:8088',
      authMode: 'none',
      env: {},
      fetchImpl: async () => audioResponse(sampleWav)
    });
    assert.equal(generated.provider, 'fish-audio');
    assert.equal(generated.assetIds.length, 1);
    assert.equal(generated.captionCount, 1);
    assert.equal(generated.project.assets[0].metadata.transport, 'api');
    assert.equal(generated.project.assets[0].metadata.endpoint, 'http://127.0.0.1:8088/v1/tts');
    assert.equal(generated.project.assets[0].metadata.authMode, 'none');
    assert.equal(generated.project.assets[0].metadata.providerFreeTier, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('supports expressive emotion tags, prosody volume, temperature, and topP with bounds checks', async t => {
  if (!ffmpegAvailable()) { t.skip('This runner does not have its platform FFmpeg tools installed.'); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-speech-fish-expr-'));
  try {
    const out = path.join(root, 'assets', 'narration', 'expr.wav');
    await assert.rejects(generateFishAudioSpeech('Bad.', { projectRoot: root, outputPath: out, apiKey: TEST_API_KEY, volume: 25, fetchImpl: async () => audioResponse(wavBytes()) }), /prosody volume/);
    await assert.rejects(generateFishAudioSpeech('Bad.', { projectRoot: root, outputPath: out, apiKey: TEST_API_KEY, temperature: 1.5, fetchImpl: async () => audioResponse(wavBytes()) }), /temperature/);
    await assert.rejects(generateFishAudioSpeech('Bad.', { projectRoot: root, outputPath: out, apiKey: TEST_API_KEY, topP: -0.1, fetchImpl: async () => audioResponse(wavBytes()) }), /topP/);
    await assert.rejects(generateFishAudioSpeech('Bad.', { projectRoot: root, outputPath: out, apiKey: TEST_API_KEY, emotion: 'bad\n[script]', fetchImpl: async () => audioResponse(wavBytes()) }), /emotion tag/);

    const sent = [];
    const receipt = await generateFishAudioSpeech('Look at this!', {
      projectRoot: root,
      outputPath: out,
      apiKey: TEST_API_KEY,
      model: 'drama-3',
      voiceId: 'voice-abc-123',
      speed: 1.1,
      volume: 2,
      emotion: 'excited',
      temperature: 0.7,
      topP: 0.85,
      fetchImpl: async (url, options) => { sent.push({ url, options }); return audioResponse(wavBytes()); }
    });
    assert.equal(sent[0].options.headers.model, 'drama-3');
    assert.deepEqual(JSON.parse(sent[0].options.body), {
      text: '[excited] Look at this!',
      format: 'wav',
      sample_rate: 44100,
      reference_id: 'voice-abc-123',
      prosody: { speed: 1.1, volume: 2 },
      temperature: 0.7,
      top_p: 0.85
    });
    assert.equal(receipt.emotion, 'excited');
    assert.equal(receipt.volume, 2);
    assert.equal(receipt.temperature, 0.7);
    assert.equal(receipt.topP, 0.85);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('listFishAudioVoices queries GET /model cleanly and sanitizes voice records', async () => {
  await assert.rejects(listFishAudioVoices({ env: {}, fetchImpl: async () => { throw new Error('must not call'); } }), /FISH_AUDIO_API_KEY/);
  const calls = [];
  const res = await listFishAudioVoices({
    query: 'Hindi narrator',
    language: 'hi',
    self: true,
    sortBy: 'task_count',
    pageSize: 5,
    apiKey: TEST_API_KEY,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({
        total: 1,
        items: [{
          _id: 'abc123',
          title: 'Warm Hindi Storyteller',
          languages: ['hi', 'en'],
          tags: ['narration', 'warm'],
          author: { nickname: 'Creator' },
          like_count: 42,
          task_count: 900,
          visibility: 'private'
        }]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  const parsed = new URL(calls[0].url);
  assert.equal(parsed.origin + parsed.pathname, 'https://api.fish.audio/model');
  assert.equal(parsed.searchParams.get('title'), 'Hindi narrator');
  assert.equal(parsed.searchParams.get('language'), 'hi');
  assert.equal(parsed.searchParams.get('self'), 'true');
  assert.equal(parsed.searchParams.get('sort_by'), 'task_count');
  assert.equal(parsed.searchParams.get('page_size'), '5');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer ' + TEST_API_KEY);
  assert.equal(res.voices.length, 1);
  assert.deepEqual(res.voices[0], {
    id: 'abc123',
    title: 'Warm Hindi Storyteller',
    languages: ['hi', 'en'],
    tags: ['narration', 'warm'],
    author: 'Creator',
    likeCount: 42,
    taskCount: 900,
    isPrivate: true
  });
  assert.ok(res.recommendedModels.includes('s3-pro-free'));
});

test('supports full /v1/tts OpenAPI params, multi-speaker reference_id, rich 402/422 errors, and JSON content-type rejection', async t => {
  if (!ffmpegAvailable()) { t.skip('This runner does not have its platform FFmpeg tools installed.'); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), 'motion-speech-fish-openapi-'));
  try {
    const sampleWav = wavBytes({ durationSeconds: 1.5, trailingSilenceSeconds: 0.4 });
    const seen = [];
    const receipt = await generateFishAudioSpeech('Namaste world.', {
      projectRoot: root,
      outputPath: path.join(root, 'assets', 'openapi.wav'),
      apiKey: TEST_API_KEY,
      model: 's2-pro',
      voiceId: ['speaker-a', 'speaker-b'],
      chunkLength: 200,
      latency: 'normal',
      normalize: true,
      repetitionPenalty: 1.2,
      normalizeLoudness: true,
      speed: 1.1,
      volume: 2,
      fetchImpl: async (url, opts) => { seen.push({ url, opts }); return audioResponse(sampleWav); }
    });
    const sent = JSON.parse(seen[0].opts.body);
    assert.deepEqual(sent.reference_id, ['speaker-a', 'speaker-b']);
    assert.equal(sent.chunk_length, 200);
    assert.equal(sent.latency, 'normal');
    assert.equal(sent.normalize, true);
    assert.equal(sent.repetition_penalty, 1.2);
    assert.deepEqual(sent.prosody, { speed: 1.1, volume: 2, normalize_loudness: true });
    assert.equal(seen[0].opts.headers.model, 's2-pro');
    assert.match(seen[0].opts.headers.Accept, /audio\/wav/);
    assert.equal(receipt.verified, true);

    await assert.rejects(
      () => generateFishAudioSpeech('Bad chunk.', { projectRoot: root, outputPath: path.join(root, 'x.wav'), apiKey: TEST_API_KEY, chunkLength: 50, fetchImpl: async () => audioResponse(sampleWav) }),
      /chunkLength must be an integer between 100 and 300/
    );
    await assert.rejects(
      () => generateFishAudioSpeech('Bad latency.', { projectRoot: root, outputPath: path.join(root, 'x.wav'), apiKey: TEST_API_KEY, latency: 'turbo', fetchImpl: async () => audioResponse(sampleWav) }),
      /latency must be/
    );

    // 402 with x-fish-error-code includes actionable s3-pro-free hint and redacts any echoed key
    await assert.rejects(
      () => generateFishAudioSpeech('Credit check.', {
        projectRoot: root, outputPath: path.join(root, 'x.wav'), apiKey: TEST_API_KEY,
        fetchImpl: async () => new Response(JSON.stringify({ detail: 'No balance for key ' + TEST_API_KEY }), {
          status: 402, headers: { 'content-type': 'application/json', 'x-fish-error-code': 'api_key_spend_limit_exceeded' }
        })
      }),
      err => {
        assert.match(err.message, /402.*api_key_spend_limit_exceeded.*s3-pro-free/i);
        assert.ok(!err.message.includes(TEST_API_KEY));
        return true;
      }
    );

    // 422 FastAPI validation array detail
    await assert.rejects(
      () => generateFishAudioSpeech('Validation check.', {
        projectRoot: root, outputPath: path.join(root, 'x.wav'), apiKey: TEST_API_KEY,
        fetchImpl: async () => new Response(JSON.stringify({ detail: [{ loc: ['body', 'chunk_length'], msg: 'Input should be <= 300' }] }), {
          status: 422, headers: { 'content-type': 'application/json' }
        })
      }),
      /422: body\.chunk_length: Input should be <= 300/
    );

    // Reject HTTP 200 JSON disguised as audio bytes
    await assert.rejects(
      () => generateFishAudioSpeech('Bad CT.', {
        projectRoot: root, outputPath: path.join(root, 'x.wav'), apiKey: TEST_API_KEY,
        fetchImpl: async () => new Response('{"error":"not audio"}', { status: 200, headers: { 'content-type': 'application/json' } })
      }),
      /unexpected content-type/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
