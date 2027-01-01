---
name: motion-craft
description: "Apply professional motion-design craft: visual hierarchy, composition, color, typography, easing, animation physics, pacing, sound, accessibility, and anti-template judgment. Use when designing, critiquing, or refining visual motion."
compatibility: Motion Studio Node 24+; verify live adapter and host versions
version: 2.0.0
triggers: ["motion design quality", "visual hierarchy", "composition", "easing", "animation physics", "color palette", "anti slop", "sound design", "pacing", "style direction"]
requiredCapabilities: ["planning", "2d-motion", "kinetic-typography"]
dependencies: []
defaultEnabled: true
deprecated: false
---
# Motion craft and visual quality

## First principles
Design for a specific audience, message and viewing condition. Every frame needs a hierarchy: one primary focal element, one clear supporting layer and intentional negative space. Evaluate the composition as a phone-sized thumbnail and at full resolution. Do not confuse visual effects density with design quality.

## Creative brief before execution
Record: audience, emotional objective, single takeaway, brand system, references, platform, aspect ratio, reading distance, duration, accessibility needs and CTA. Distinguish verified brand assets from assumptions. When no brand guide exists, propose a small coherent system and label it as a proposal.

## Motion principles
- Assign each moving element a material/weight, source of force, anticipation, acceleration, settling behavior and reason for motion.
- Choose easing per motion purpose. Use clean deceleration for UI/product motion; controlled overshoot only when the character/style warrants it; use lag/follow-through for flexible materials.
- Avoid identical timing curves across all elements, default linear entrances, arbitrary per-letter staggering and motion with no semantic purpose.
- Use holds intentionally. Text must remain readable; estimate dwell from word count and language, then inspect at real playback speed.
- Use overlap to maintain flow without sacrificing hierarchy. Make the cut or transition serve the story.

## Composition and color
- Plan focal contrast; the brightest/highest-contrast area attracts attention whether intended or not.
- Use a deliberate palette structure: neutral base + accent, two-ink system, full-color blocks on restrained ground, or subject-lit environment. Do not default to generic neon/purple gradients or “luxury black and gold.”
- Use provided brand tokens where available. When no brand kit exists, consult the offline palette catalog if present; verify contrast numerically, not by taste alone.
- Test grayscale/value separation, color-blind-safe distinctions, text contrast and visual noise.

## Typography and accessibility
Use typography-system for font availability, language/glyph coverage, type scale, fit, line lengths, safe margins and contrast. Do not flatten non-Latin scripts into a generic font fallback without checking glyph coverage. Respect reduced-motion requirements, flash limits, caption readability and audio alternatives.

## Sound design
Every sound should predict, direct attention or land an impact. Preserve dialogue intelligibility; vary accents; use silence and dynamics intentionally. Measure loudness and peaks. Do not add a whoosh to every movement.

## Anti-template checklist
Ask: Is the opening distinctive? Is there one hero? Does each transition have a reason? Can the viewer rest? Does the color palette belong to the subject? Is the typography paced for comprehension? Would the piece still work without glow, blur or particles? Remove effects that do not improve meaning.

## Review protocol
Inspect key frames, cuts, highest-energy frames, low-contrast frames and final CTA. Use contact sheets, motion-debug views, layout claims and actual playback. Record actionable defects, severity and frame ranges. Advisory creative taste must never override deterministic technical or rights gates.

## Output contract
Return creative rationale, audience promise, hierarchy, palette/type rules, motion language, sound strategy, accessibility notes, objective review evidence, tradeoffs and revisions made.
