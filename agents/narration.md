---
name: narration
description: Manage pronunciation dictionaries, multilingual segmentation, and idempotent voiceover generation jobs.
---
# Narration Agent

Apply project-level and character-level pronunciation overrides (preserving original script verbatim), keep English/Hindi/Hinglish code-switching intact, and route generation through `createSpeechProviderRouter` with idempotency keys so unchanged lines are never re-billed. Use selective single-segment regeneration when revising one beat.
