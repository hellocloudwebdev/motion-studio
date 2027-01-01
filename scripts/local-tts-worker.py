#!/usr/bin/env python3
"""Opt-in fixed-argv local TTS worker for Motion Studio (Kokoro-82M & Qwen3-TTS).
Never auto-installs packages or downloads weights. Invoked strictly with shell: false.
"""
import argparse
from pathlib import Path


def run_kokoro(args):
    try:
        import soundfile as sf  # type: ignore
        from kokoro_onnx import Kokoro  # type: ignore
    except ImportError as exc:
        raise SystemExit(f"Missing optional Kokoro dependency ({exc}). Install kokoro-onnx + soundfile in your local venv.")
    model_dir = Path(args.model_dir)
    onnx_file = model_dir / "kokoro-v1.0.onnx"
    voices_file = model_dir / "voices-v1.0.bin"
    if not onnx_file.is_file() or not voices_file.is_file():
        raise SystemExit(f"Kokoro model files not found under {model_dir} (expected kokoro-v1.0.onnx & voices-v1.0.bin).")
    text = Path(args.text_file).read_text(encoding="utf-8").strip()
    kokoro = Kokoro(str(onnx_file), str(voices_file))
    samples, sample_rate = kokoro.create(text, voice=args.voice, speed=float(args.speed))
    sf.write(args.output, samples, sample_rate)


def run_qwen3(args):
    try:
        import soundfile as sf  # type: ignore
        from qwen_tts import Qwen3TTSModel  # type: ignore
    except ImportError as exc:
        raise SystemExit(f"Missing optional Qwen3-TTS dependency ({exc}). Install qwen-tts + soundfile in your local venv.")
    model_dir = Path(args.model_dir)
    if not model_dir.is_dir():
        raise SystemExit(f"Qwen3-TTS model directory not found: {model_dir}")
    text = Path(args.text_file).read_text(encoding="utf-8").strip()
    model = Qwen3TTSModel.from_pretrained(str(model_dir), device_map=args.device)
    kwargs = {"text": text}
    if args.style:
        kwargs["instruct"] = args.style
    wavs, sample_rate = model.generate_custom_voice(**kwargs) if hasattr(model, "generate_custom_voice") else model.generate(**kwargs)
    sf.write(args.output, wavs[0], sample_rate)


def main():
    p = argparse.ArgumentParser(description="Motion Studio opt-in local TTS worker")
    p.add_argument("--engine", required=True, choices=["kokoro", "qwen3"])
    p.add_argument("--model-dir", required=True)
    p.add_argument("--voice", default="af_heart")
    p.add_argument("--speed", type=float, default=1.0)
    p.add_argument("--device", default="cpu")
    p.add_argument("--style", default="")
    p.add_argument("--text-file", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    if args.engine == "kokoro":
        run_kokoro(args)
    else:
        run_qwen3(args)


if __name__ == "__main__":
    main()
