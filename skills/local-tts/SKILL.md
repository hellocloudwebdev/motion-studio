---
name: local-tts
description: "Configure and run opt-in offline neural speech synthesis with Kokoro-82M ONNX int8 (~115 MB CPU-fast, English + Hindi). Local models never auto-start with the app — start only on demand and stop immediately after work."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["local tts", "offline tts", "kokoro", "kokoro-onnx", "local voice", "local speech", "hardware probe", "start model", "stop model"]
requiredCapabilities: ["local-tts", "narration"]
dependencies: ["providers-and-models", "voice-direction"]
defaultEnabled: true
deprecated: false
---

# Local Neural TTS (`local-tts`)

Local voice models are **strictly opt-in** and **never auto-start when Motion Studio launches**.

| Engine | Size | License | Recommended Hardware |
|---|---|---|---|
| **Kokoro-82M ONNX (`int8`)** (`kokoro-82m-filmcraft`, `thewh1teagle/kokoro-onnx`) | ~115 MB (`88 MB` model + `27 MB` voices) | Apache-2.0 | Fast on CPU (`< 1 GB` RAM); English + Hindi (`hf_alpha`, `hm_omega`, etc.) |
| **Custom local weights** (PC upload) | User-supplied | Verify license | Supports PyTorch `.pth` + `voices/` or ONNX `.onnx` + `voices-v1.0.bin` |

## On-Demand Lifecycle Rule (Mandatory)
1. **Never keep local models idling in memory.** Do not load or warm a model unless you are actively about to run generation.
2. Check readiness with `local_tts_status` or `local_model_control(action="status")`.
3. Call `local_model_control(action="start", target="...")` only immediately before inference (for Kokoro-82M, synthesis is one-shot and exits immediately when audio finishes).
4. **Always** call `local_model_control(action="stop", target="...")` immediately after finishing your batch so RAM/CPU/VRAM are released.

## Setup (User-Initiated Install)
1. Click **Install** on **Kokoro-82M ONNX (int8)** in Settings → **Audio & Narration (TTS)**. It downloads the ~115 MB weights, creates an isolated `.venv` inside the model folder, installs `kokoro-onnx` + `soundfile`, and checks/installs `espeak-ng` via `winget` on Windows for Hindi voices.
2. Uninstalling Kokoro removes both the weights and `.venv`.
3. Verify generated WAV output with FFprobe inside the project workspace before timeline placement.
