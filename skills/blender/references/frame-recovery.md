# Frame recovery and render integrity

## Recovery identity
A resumable sequence is valid only when its canonical scene specification hash, Blender version, render engine, samples, dimensions, rational FPS, alpha mode, frame range, relevant assets and color settings match the previous attempt. A changed input invalidates affected cached frames.

## Frame validation
For each expected frame: require exact filename/index; regular file; non-zero bytes; full PNG decode (not signature-only); expected width/height; expected RGB/RGBA; valid alpha semantics; no truncated chunks/CRC errors; and checksum. For EXR, verify it through a decoder appropriate to the pipeline.

**Current adapter caveat:** the recovery path's optional PNG check validates a signature/minimum header but does not fully decode the image or validate all dimensions/CRC. Perform independent full decode before trusting recovered files.

## Recovery sequence
1. Load previous manifest and compare canonical spec hash and tool versions.
2. Enumerate all output files and classify recovered, missing, invalid and unexpected frames.
3. Re-render only missing/invalid frames into a staging directory.
4. Decode and verify every candidate frame. Preserve known-good siblings unchanged.
5. Confirm contiguous expected sequence, alpha and dimensions; create fresh SHA-256 manifest.
6. Atomically promote the completed sequence and receipt only after all gates pass.

## Media assembly
Encode from a verified sequence at the exact rational FPS. FFprobe dimensions, codec, pixel format, duration, frame count where available, audio streams and sync. Sample first/middle/last and scene-transition frames. Maintain logs and provenance. Never publish partial output as final.
