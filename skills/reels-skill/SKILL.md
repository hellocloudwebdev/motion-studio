---
name: reels-skill
description: "Produce vertical 9:16 Instagram Reels, YouTube Shorts, and TikTok videos with hooks, story beats, captions, sound design, and platform-specific exports. Use for Reels, Shorts, TikTok, vertical video, or short-form storytime."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["reel", "reels", "youtube shorts", "shorts", "tiktok", "vertical video", "9:16", "storytime short", "short-form video", "vertical captions"]
requiredCapabilities: ["2d-motion", "kinetic-typography", "captions", "audio-assembly"]
dependencies: ["video-production", "motion-craft", "typography-system", "motion-render", "providers-and-models", "qa-and-repair"]
defaultEnabled: true
deprecated: false
---
# Short-form vertical production

## Creative target
Short-form does not mean a full script compressed into a phone frame. Define audience, promise, hook, curiosity gap, payoff, share/save/comment action, duration, platform and whether the piece is a series episode. Use one clear idea per short.

## Story architecture
1. **0–2s hook:** a surprising claim, visual question, contradiction or unresolved action. Avoid generic greetings and channel intros.
2. **Setup:** minimum context needed to understand the question.
3. **Escalation:** 2–4 distinct beats; each adds new information or stakes.
4. **Payoff:** answer or satisfying reveal; do not bury it behind a forced CTA.
5. **CTA:** one relevant action, short enough not to undermine the ending.

Draft narration and on-screen text separately. Estimate delivery using actual language and speaking rate; time each beat using the final voice sample, not assumed WPM alone.

## Visual production
- A common starting master is 1080×1920 (9:16), 30 fps, but confirm the current platform's specifications and whether the source frame rate/output requirements differ. Maintain a platform-specific safe-area overlay; UI overlays, ad surfaces and caption controls change, so do not treat hardcoded pixel bands as universal policy.
- Keep important text away from notches, progress bars, captions, buttons and edge crops. Preview in platform UI when possible.
- Dynamic captions may use short phrase chunks and selective keyword emphasis; choose chunk length from reading speed and the language. Word boundaries must match actual speech timestamps. Yellow is a stylistic option, not a universal rule; verify contrast and brand palette.
- Use character-consistent visual language, purposeful camera motion and intentional changes in scale/angle. Avoid continuous motion that competes with narration.

## Renderer choice
- Standalone HTML/Canvas/SVG + motion-render for bespoke 2D scenes without React dependencies.
- Remotion for reusable React-based series only after checking its current license and installation requirements for the intended user/commercial use.
- Blender Grease Pencil or a verified rig pipeline for hand-drawn/cutout characters; do not imply that generic 3D adapters supply complete character rigs or lip-sync.
- EffectCraft for specialist comps; FilmCraft for final editorial and audio mix.

## Audio
Generate a voice sample and confirm language, accent, pronunciation and pacing first. Keep VO dry/clear, music under speech, and SFX selective. Use actual word/phrase timestamps where available. Check loudness and clipping against the target platform's current guidance.

## Preflight and delivery
Check licensed assets, font/glyph support, captions, safe areas, hook/payoff clarity, audio sync, exact ratio/FPS/duration, codec and file size. Watch the entire video at normal speed and at phone size. Check for black frames, frozen frames, flicker and caption collisions.

## Output contract
Return hook, beat sheet, script, caption chunks/timestamps, storyboard, engine route, voice/music/SFX provenance, export preset, full-view/phone-view QA and final file verification.
