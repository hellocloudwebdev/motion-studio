---
name: local-tts
description: "Configure and run opt-in offline neural speech synthesis with Kokoro-82M (~334 MB CPU-fast) and Qwen3-TTS (0.6B/1.7B Apache-2.0 GPU-recommended). Use for offline TTS, Kokoro, Qwen3-TTS, local hardware probing, or custom local voice weights."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["local tts", "offline tts", "kokoro", "qwen3-tts", "qwen3", "kokoro-onnx", "local voice", "local speech", "hardware probe"]
requiredCapabilities: ["local-tts", "narration"]
dependencies: ["providers-and-models", "voice-direction"]
defaultEnabled: true
deprecated: false
---

# Local Neural TTS (`local-tts`)

Local voice models are **strictly opt-in** (never downloaded automatically on install).

| Engine | Size | License | Recommended Hardware |
|---|---|---|---|
| **Kokoro-82M** (`kokoro-82m-filmcraft`, `hexgrad/Kokoro-82M`) | ~334 MB | Apache-2.0 | Direct HF download (`config.json`, `kokoro-v1_0.pth`, 9 EN + 4 HI voice `.pt` files) |
| **Kokoro-82M ONNX** (custom PC upload) | ~335 MB | Apache-2.0 + BSD CMUdict | Fast on CPU (`< 2 GB` RAM); `kokoro-v1.0.onnx` + `voices-v1.0.bin` |
| **Qwen3-TTS 0.6B / 1.7B** (custom PC upload) | ~2.52 / ~4.54 GB | Apache-2.0 | ~4–8+ GB VRAM GPU (slow CPU possible) |

## Setup (User Opt-In Only)
1. Run `local_tts_status` (or `probeComputeHardware()`) to inspect CPU/RAM/CUDA/MPS headroom.
2. Download Kokoro-82M directly in Settings → **Audio & Voice Models** (streams from `https://huggingface.co/hexgrad/Kokoro-82M` with real progress and SHA-256 manifest), or upload/import custom local weights from PC.
3. For Python ONNX inference via `scripts/local-tts-worker.py` (fixed argv, `shell: false`), install optional packages in your local venv (`pip install kokoro-onnx soundfile` or `pip install qwen-tts soundfile`) and note that `kokoro-onnx` expects `kokoro-v1.0.onnx` + `voices-v1.0.bin` rather than PyTorch `kokoro-v1_0.pth`.
4. Verify generated WAV output with FFprobe inside the project workspace before timeline placement.
