# Motion Studio skill authoring guide (candidate v2)

## Directory and frontmatter contract
Each skill lives in `skills/<id>/SKILL.md`. The Agent Skills standard requires a lowercase directory-safe `name` that matches the directory ID and a clear description of what the skill does and when to use it. This pack uses `version`, `triggers`, `requiredCapabilities`, `dependencies`, `defaultEnabled`, `deprecated`, and an optional `adapterId`.

The current Motion Studio parser in `skills-registry.mjs` is a flat, line-based frontmatter reader—not a general YAML parser. It recognizes JSON arrays on a single line for `triggers`, `requiredCapabilities`, `requiredTools`, `dependencies`, and `permissions`. Keep these fields as JSON array syntax until the parser is deliberately upgraded and tested. Do not add nested YAML maps, multi-line arrays, or an `adapters` key that the current parser does not read.

For skills with no dedicated adapter, omit `adapterId`; the registry will fall back to the built-in metadata table. Do not write `adapterId: null` because the current parser treats the literal word `null` as a string.

## Trigger design
Descriptions should name the task class and common user language. Triggers should be distinctive phrases, not broad tokens likely to match unrelated prompts. Include paraphrases from real usage and negative controls in `evals/`. Avoid synonym sprawl that causes every skill to activate.

## Dependency design
Use dependencies only for genuinely required companion procedures. Keep the graph acyclic. Related or optional skills should be selected by task intent rather than hard dependencies. Validate that every dependency exists, is enabled and adapter-compatible. The current selector needs additional hardening for dependency gates; see `INTEGRATION-NOTES.md`.

## Evaluation and release
Test realistic positive, negative, paraphrased and multi-intent prompts. Check correct skill/profile/role selection, false positives, missed triggers, context cost and unsupported capability claims. Version changes, add changelog notes, preserve rollback and run repository tests. A package static check alone does not prove runtime behavior.
