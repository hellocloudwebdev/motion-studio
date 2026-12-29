import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const cli = path.resolve('apps/cli/src/index.mjs');

function envWithoutFishCredentials(isolatedHome = null) {
  const env = { ...process.env };
  delete env.FISH_AUDIO_API_KEY;
  delete env.FISH_API_KEY;
  delete env.FISH_AUDIO_AUTH_TOKEN;
  delete env.FISH_AUDIO_MODEL;
  delete env.FISH_AUDIO_BASE_URL;
  delete env.FISH_AUDIO_TRANSPORT;
  delete env.FISH_AUDIO_MCP_URL;
  delete env.FISH_AUDIO_MCP_TOOL;
  delete env.FISH_AUDIO_AUTH_MODE;
  delete env.MOTION_STUDIO_VAULT_KEY;
  if (isolatedHome) {
    env.HOME = isolatedHome;
    env.USERPROFILE = isolatedHome;
    const parsed = path.parse(isolatedHome);
    if (parsed.root) {
      env.HOMEDRIVE = parsed.root.replace(/[\\/]$/, '');
      env.HOMEPATH = isolatedHome.slice(parsed.root.length - 1);
    }
  }
  return env;
}

async function writeSmokeProject(dir) {
  const projectFile = path.join(dir, 'project.json');
  await writeFile(projectFile, JSON.stringify({ project: { id: 'narration-cli-smoke' }, production: { script: [{ narration: 'A short narration line.' }] } }, null, 2) + '\n');
  return projectFile;
}

test('narration-generate rejects an unknown speech provider before touching the workspace', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-studio-narration-'));
  try {
    const projectFile = await writeSmokeProject(dir);
    const result = spawnSync(process.execPath, [cli, 'narration-generate', projectFile, '--speech-provider', 'openai'], { encoding: 'utf8', env: envWithoutFishCredentials(dir), cwd: dir, shell: false });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--speech-provider must be "local" or "fish-audio"/);
    assert.equal(existsSync(path.join(dir, 'projects')), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('narration-generate only accepts Fish Audio flags together with fish-audio', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-studio-narration-'));
  try {
    const projectFile = await writeSmokeProject(dir);
    const modelResult = spawnSync(process.execPath, [cli, 'narration-generate', projectFile, '--speech-provider', 'local', '--speech-model', 's2.1-pro-free'], { encoding: 'utf8', env: envWithoutFishCredentials(dir), cwd: dir, shell: false });
    assert.equal(modelResult.status, 1);
    assert.match(modelResult.stderr, /--speech-model only applies when --speech-provider is fish-audio/);
    const urlResult = spawnSync(process.execPath, [cli, 'narration-generate', projectFile, '--speech-provider', 'local', '--speech-base-url', 'http://127.0.0.1:8080'], { encoding: 'utf8', env: envWithoutFishCredentials(dir), cwd: dir, shell: false });
    assert.equal(urlResult.status, 1);
    assert.match(urlResult.stderr, /--speech-base-url.*only apply when --speech-provider is fish-audio/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('narration-generate defaults to fish-audio (direct https://api.fish.audio) and fails safely without credentials', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-studio-narration-'));
  try {
    const projectFile = await writeSmokeProject(dir);
    const result = spawnSync(process.execPath, [cli, 'narration-generate', projectFile], { encoding: 'utf8', env: envWithoutFishCredentials(dir), cwd: dir, shell: false });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /FISH_AUDIO_API_KEY \(or FISH_API_KEY\) is required/);
    assert.doesNotMatch(result.stderr, /Bearer |sk-or-v1-|apiKey/);
    assert.equal(existsSync(path.join(dir, 'projects')), false, 'the project workspace must not be created without credentials');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('narration-generate refuses authMode none on the default Fish Audio endpoint and refuses secret CLI flags', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-studio-narration-'));
  try {
    const projectFile = await writeSmokeProject(dir);
    const noneResult = spawnSync(process.execPath, [cli, 'narration-generate', projectFile, '--speech-auth-mode', 'none'], { encoding: 'utf8', env: envWithoutFishCredentials(dir), cwd: dir, shell: false });
    assert.equal(noneResult.status, 1);
    assert.match(noneResult.stderr, /authMode "none" is not allowed against the default Fish Audio endpoint/);
    for (const secretFlag of ['--api-key', '--speech-api-key', '--auth-token', '--speech-auth-token']) {
      const secretResult = spawnSync(process.execPath, [cli, 'narration-generate', projectFile, secretFlag, 'nope'], { encoding: 'utf8', env: envWithoutFishCredentials(dir), cwd: dir, shell: false });
      assert.equal(secretResult.status, 1);
      assert.match(secretResult.stderr, /Do not pass secrets via/);
    }
    assert.equal(existsSync(path.join(dir, 'projects')), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('narration-generate with --speech-provider local does not consult Fish Audio credentials', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'motion-studio-narration-'));
  try {
    const result = spawnSync(process.execPath, [cli, 'narration-generate', path.join(dir, 'missing.json'), '--speech-provider', 'local'], { encoding: 'utf8', env: envWithoutFishCredentials(dir), cwd: dir, shell: false });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ENOENT/);
    assert.doesNotMatch(result.stderr, /FISH_AUDIO_API_KEY/, 'the local fallback must not consult Fish Audio credentials');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
