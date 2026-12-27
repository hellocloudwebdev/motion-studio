import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// UTF-8-safe head+tail tool output truncation inspired by OpenCode's
// tool-output.ts. Keeps FFmpeg/Blender/CLI outputs bounded in model context
// while spilling the full text to a 0600 file inside sessionsDir/tool-output/.

const DEFAULT_MAX_LINES = 2000;
const DEFAULT_MAX_BYTES = 50 * 1024;

function sliceUtf8Start(str, maxBytes) {
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8');
}

function sliceUtf8End(str, maxBytes) {
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString('utf8');
}

function safeSpillName(rawId) {
  const clean = String(rawId || 'call').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return 'tool_' + (clean || 'call') + '_' + Date.now() + '.txt';
}

export async function truncateToolOutput(
  value,
  { maxLines = DEFAULT_MAX_LINES, maxBytes = DEFAULT_MAX_BYTES, sessionsDir = null, toolCallId = 'call' } = {}
) {
  const full = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  const lines = full.split(/\r?\n/);
  const byteLen = Buffer.byteLength(full, 'utf8');
  if (lines.length <= maxLines && byteLen <= maxBytes) {
    return { text: full, truncated: false, byteLen, lineCount: lines.length, spillFile: null };
  }

  let spillFile = null;
  if (sessionsDir) {
    try {
      const outDir = path.join(sessionsDir, 'tool-output');
      await mkdir(outDir, { recursive: true, mode: 0o700 });
      const target = path.join(outDir, safeSpillName(toolCallId));
      await writeFile(target, full, { encoding: 'utf8', mode: 0o600 });
      await chmod(target, 0o600).catch(() => {});
      spillFile = target;
    } catch {
      spillFile = null;
    }
  }

  const halfBytes = Math.max(512, Math.floor((maxBytes - 512) / 2));
  let head;
  let tail;
  if (lines.length > maxLines) {
    const keepHead = Math.floor(maxLines * 0.6);
    const keepTail = Math.max(10, maxLines - keepHead);
    head = sliceUtf8Start(lines.slice(0, keepHead).join('\n'), halfBytes);
    tail = sliceUtf8End(lines.slice(-keepTail).join('\n'), halfBytes);
  } else {
    head = sliceUtf8Start(full, halfBytes);
    tail = sliceUtf8End(full, halfBytes);
  }

  const marker = [
    '',
    `... [output truncated: ${lines.length} lines, ${byteLen} bytes` +
      (spillFile ? `; full output saved to ${spillFile}` : '') +
      '] ...',
    ''
  ].join('\n');

  return {
    text: head + marker + tail,
    truncated: true,
    byteLen,
    lineCount: lines.length,
    spillFile
  };
}
