import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifyAndBuildDeliveryReceipt } from './delivery-receipt.mjs';

test('verifyAndBuildDeliveryReceipt verifies valid media and rejects missing/empty/corrupt files', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ms-receipt-'));
  try {
    await assert.rejects(() => verifyAndBuildDeliveryReceipt({ filePath: path.join(dir, 'nope.mp4') }), /missing or empty/);
    const empty = path.join(dir, 'empty.mp4');
    await writeFile(empty, Buffer.alloc(0));
    await assert.rejects(() => verifyAndBuildDeliveryReceipt({ filePath: empty }), /missing or empty/);

    const file = path.join(dir, 'clip.mp4');
    await writeFile(file, Buffer.from('fake-mp4-bytes-for-unit-test'));

    await assert.rejects(() => verifyAndBuildDeliveryReceipt({
      filePath: file,
      runCommandImpl: async () => ({ stdout: JSON.stringify({ streams: [], format: { duration: '0' } }) })
    }), /no valid video stream/);

    const calls = [];
    const receipt = await verifyAndBuildDeliveryReceipt({
      filePath: file,
      runId: 'prun-1',
      projectId: 'demo',
      qaResult: { passed: true },
      verifyDecode: true,
      runCommandImpl: async (bin, args) => {
        calls.push([bin, args]);
        if (bin === 'ffprobe') {
          return {
            stdout: JSON.stringify({
              streams: [
                { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, avg_frame_rate: '30/1' },
                { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 }
              ],
              format: { duration: '30.0', format_name: 'mov,mp4' }
            })
          };
        }
        return { stdout: '' };
      }
    });
    assert.equal(receipt.verified, true);
    assert.equal(receipt.playable, true);
    assert.equal(receipt.decodeVerified, true);
    assert.equal(receipt.width, 1080);
    assert.equal(receipt.height, 1920);
    assert.equal(receipt.fps, 30);
    assert.equal(receipt.videoCodec, 'h264');
    assert.equal(receipt.audioCodec, 'aac');
    assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
    assert.equal(calls.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
