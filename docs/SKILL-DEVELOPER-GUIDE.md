# Motion Studio — Skill Developer Guide

Skills live under `skills/<skill-id>/SKILL.md` and are managed dynamically by `packages/agent-harness/src/skills-registry.mjs`.

## Creating a Skill
1. Create `skills/<kebab-id>/SKILL.md` with YAML frontmatter:
   ```yaml
   ---
   name: my-skill
   description: Short summary of when this skill applies.
   license: MIT
   compatibility: Motion Studio Node 24+
   adapters:
     - motion.hyperframes
   tags:
     - motion
   ---
   ```
2. Optionally register trigger keywords and capability links in `BUILTIN_SKILL_METADATA` (`packages/agent-harness/src/skills-registry.mjs`) for dynamic task-intent packing.
3. Keep instructions concise, deterministic, and grounded in Canonical Video IR contracts.

## Scoping & Independence
- Enabling an adapter does **not** force-enable all its skills; users control `global` < `project` < `thread` overrides.
- Disabling an adapter blocks skills that explicitly require that adapter during task packing (`adapter-disabled:<id>`).
- Current repo skill count: **12** (incl. Phase 10 `skills/blender/SKILL.md`; `opencode-desktop` deprecated).
