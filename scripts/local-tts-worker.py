#!/usr/bin/env python3
"""Opt-in fixed-argv local TTS worker for Motion Studio (Kokoro-82M & Qwen3-TTS).
Never auto-installs packages or downloads weights. Invoked strictly with shell: false.
"""
import argparse
from pathlib import Path


def _pick_onnx_file(model_dir: Path):
    for name in ("kokoro-v1.0.int8.onnx", "kokoro-v1.0.fp16.onnx", "kokoro-v1.0.onnx"):
        candidate = model_dir / name
        if candidate.is_file():
            return candidate
    return None


def _kokoro_onnx_lang(voice: str) -> str:
    if voice.startswith(("hf_", "hm_")):
        return "hi"
    if voice.startswith(("bf_", "bm_")):
        return "en-gb"
    return "en-us"


def run_kokoro(args):
    model_dir = Path(args.model_dir)
    onnx_file = _pick_onnx_file(model_dir)
    voices_bin = model_dir / "voices-v1.0.bin"
    pth_file = model_dir / "kokoro-v1_0.pth"
    voices_dir = model_dir / "voices"
    fmt = args.format
    if fmt == "auto":
        if onnx_file is not None and voices_bin.is_file():
            fmt = "onnx"
        elif pth_file.is_file() and voices_dir.is_dir():
            fmt = "pytorch"
        else:
            raise SystemExit(
                f"Kokoro model files not found under {model_dir} "
                "(expected kokoro-v1.0(.int8|.fp16).onnx + voices-v1.0.bin OR kokoro-v1_0.pth + voices/)."
            )

    text = Path(args.text_file).read_text(encoding="utf-8").strip()
    if fmt == "onnx":
        try:
            import soundfile as sf  # type: ignore
            from kokoro_onnx import Kokoro  # type: ignore
        except ImportError as exc:
            raise SystemExit(f"Missing optional Kokoro ONNX dependency ({exc}). Install kokoro-onnx + soundfile in your local venv.")
        if onnx_file is None or not voices_bin.is_file():
            raise SystemExit(f"Kokoro ONNX files not found under {model_dir} (expected kokoro-v1.0(.int8|.fp16).onnx & voices-v1.0.bin).")
        kokoro = Kokoro(str(onnx_file), str(voices_bin))
        samples, sample_rate = kokoro.create(text, voice=args.voice, speed=float(args.speed), lang=_kokoro_onnx_lang(args.voice))
        sf.write(args.output, samples, sample_rate)
        return

    # PyTorch hexgrad/Kokoro-82M bundle format (matches Settings -> Audio download)
    try:
        import numpy as np  # type: ignore
        import soundfile as sf  # type: ignore
        import torch  # type: ignore
        from kokoro import KModel, KPipeline  # type: ignore
    except ImportError as exc:
        raise SystemExit(f"Missing optional Kokoro PyTorch dependency ({exc}). Install kokoro + torch + soundfile in your local venv.")
    if not pth_file.is_file():
        raise SystemExit(f"Kokoro PyTorch weights not found under {model_dir} (expected kokoro-v1_0.pth).")
    config_file = model_dir / "config.json"
    lang_code = "h" if args.voice.startswith(("hf_", "hm_")) else ("b" if args.voice.startswith(("bf_", "bm_")) else "a")
    voice_pt = voices_dir / f"{args.voice}.pt"
    voice_arg = torch.load(str(voice_pt), weights_only=True) if voice_pt.is_file() else args.voice
    model = KModel(config=str(config_file), model=str(pth_file)) if config_file.is_file() else KModel(model=str(pth_file))
    pipeline = KPipeline(lang_code=lang_code, model=model.to(args.device).eval())
    chunks = []
    for _, _, audio in pipeline(text, voice=voice_arg, speed=float(args.speed)):
        if audio is not None:
            chunks.append(audio.detach().cpu().numpy() if hasattr(audio, "detach") else np.asarray(audio))
    if not chunks:
        raise SystemExit("Kokoro PyTorch synthesis produced no audio samples.")
    sf.write(args.output, np.concatenate(chunks), 24000)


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
    p.add_argument("--format", default="auto", choices=["auto", "pytorch", "onnx"])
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
