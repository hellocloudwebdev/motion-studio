---
name: local-tts
description: Configure and run opt-in offline neural speech synthesis with Kokoro-82M (~335 MB CPU-fast) and Qwen3-TTS (0.6B/1.7B Apache-2.0 GPU-recommended).
---

# Local Neural TTS (`local-tts`)

Both engines are **strictly opt-in** (never downloaded automatically on install).

| Engine | Size | License | Recommended Hardware |
|---|---|---|---|
| **Kokoro-82M** (`kokoro-82m-local`) | ~335 MB | Apache-2.0 + BSD CMUdict | Fast on CPU (`< 2 GB` RAM); reuse FilmCraft pack when present |
| **Qwen3-TTS 0.6B** (`qwen3-tts-0.6b`) | ~2.52 GB | Apache-2.0 | ~4 GB VRAM GPU (slow CPU possible) |
| **Qwen3-TTS 1.7B** (`qwen3-tts-1.7b`) | ~4.54 GB | Apache-2.0 | ~6–8+ GB VRAM GPU (supports expressive style prompts) |

## Setup (User Opt-In Only)
1. Run `local_tts_status` (or `probeComputeHardware()`) to inspect CPU/RAM/CUDA/MPS headroom.
2. Install optional Python dependencies in your local venv:
   - Kokoro: `pip install kokoro-onnx soundfile`
   - Qwen3-TTS: `pip install qwen-tts soundfile`
3. Place verified weights under `~/.motion-studio-models/<model-id>/` (or upload/import a local model file in Settings → Audio & Voice Models).
4. Motion Studio executes `scripts/local-tts-worker.py` strictly with `shell: false`, reading text from a temp file and writing FFprobe-verified WAV output inside the project workspace.
