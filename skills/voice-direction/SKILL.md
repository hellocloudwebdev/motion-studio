---
name: voice-direction
description: "Direct expressive AI voiceover, EN/HI/Hinglish code-switching, character voice continuity, IPA/pronunciation dictionaries, and Fish Audio / Gemini TTS delivery tags. Use for voice direction, voice casting, Hinglish narration, pronunciation, emotion cues, or audio continuity."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["voice direction", "voice casting", "narration", "hinglish", "hindi voice", "pronunciation", "emotion tag", "voice continuity", "fish audio", "gemini tts", "audio qa"]
requiredCapabilities: ["voice-directing", "voice-casting", "narration", "pronunciation"]
dependencies: ["providers-and-models", "qa-and-repair"]
defaultEnabled: true
deprecated: false
---

# Voice Direction & Audio Continuity (`voice-direction`)

Use when casting voices, writing Hinglish/multilingual scripts for TTS, setting emotions/pauses, editing pronunciation dictionaries, or regenerating dialogue segments.

## Core Rules
1. **Never overwrite author captions:** keep `script[].narration` verbatim; apply pronunciation replacements, Devanagari prosody hints, and inline tags only inside derived `directedText`.
2. **Respect provider cue syntax:**
   - **Fish Audio (`s3-pro-free` / `s3-pro` / `drama-3`):** inline `[excited]`, `[warm]`, `[whisper]`, `[pause]` brackets + `prosody: { speed, volume }`.
   - **Gemini TTS (`gemini-3.8-flash-tts`):** verbatim text + `<short pause>` / `<long pause>` angle tags (never `[brackets]`).
   - **Local Kokoro-82M / OS TTS:** pace & silence pads only; surface `UNSUPPORTED_CONTROL` warnings explicitly.
3. **Multilingual EN/HI/Hinglish:** run `detectSegmentLanguage` / `segmentByLanguage` before casting. For Hinglish on neural cloud voices (`gemini-3.8-flash-tts`, Fish `s3-pro`), Devanagari Hindi + English nouns dramatically improves cadence while keeping Latin-script captions.
4. **Character continuity:** store persistent profiles in `audio.voiceProfiles` with `locked: true`. Replacing a locked voice requires explicit SHA-256 digest-bound approval.
5. **No duplicate billing:** reuse content-hash idempotency keys (`computeSynthesisIdempotencyKey`) and use selective segment regeneration for single-beat edits.
