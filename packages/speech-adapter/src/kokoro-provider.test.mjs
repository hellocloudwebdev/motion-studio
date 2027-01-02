import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createKokoroLocalProvider } from './providers/kokoro-provider.mjs';

test('kokoro-local detects both Hugging Face PyTorch (kokoro-82m-filmcraft) and ONNX (kokoro-82m-local) layouts', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-kokoro-'));
  try {
    const provider = createKokoroLocalProvider({ modelsDir: dir });
    const missing = await provider.checkHealth();
    assert.equal(missing.available, false);
    assert.match(missing.reason, /not installed/i);

    const hfDir = path.join(dir, 'kokoro-82m-filmcraft');
    await mkdir(path.join(hfDir, 'voices'), { recursive: true });
    await writeFile(path.join(hfDir, 'kokoro-v1_0.pth'), 'stub');
    const hfHealth = await provider.checkHealth();
    assert.equal(hfHealth.format, 'pytorch');
    assert.equal(hfHealth.modelDir, hfDir);

    const onnxDir = path.join(dir, 'kokoro-82m-local');
    await rm(hfDir, { recursive: true, force: true });
    await mkdir(onnxDir, { recursive: true });
    await writeFile(path.join(onnxDir, 'kokoro-v1.0.int8.onnx'), 'stub');
    await writeFile(path.join(onnxDir, 'voices-v1.0.bin'), 'stub');
    const onnxHealth = await provider.checkHealth();
    assert.equal(onnxHealth.format, 'onnx');
    assert.equal(onnxHealth.modelDir, onnxDir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
