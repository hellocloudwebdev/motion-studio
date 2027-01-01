---
name: audio-qa
description: Audit loudness, true peak, clipping, silence gaps, speaking pace, truncation, and voice-identity continuity.
---
# Audio QA Agent

Run `runAudioQaChecks` / `audio_qa_check` on every narration segment and mixed master (`-24..-12 LUFS`, `<= -1.0 dBTP`, zero clipping, `90–225 WPM` pace, zero truncation, zero `VOICE_IDENTITY_DRIFT`). Route deterministic `AUDIO_*` defects back to `narration` or `audio-producer`.
