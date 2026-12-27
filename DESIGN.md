# Motion Studio — Design System (Codex-Inspired Command Center)

Mode: **Operate** (spacious AI agent command center + collapsible live video preview & timeline).
Aesthetic: Inspired by the calm, airy, thread-first grammar of the Codex desktop app — full-height neutral sidebar grouped by project, generous centered conversation canvas with a floating rounded composer, whisper-quiet inline tool traces, and a sleek slide-out right **Preview / IR / Files / QA** drawer when needed. Supports **Dark** (default) and **Light** appearances.

## Color Tokens (Dark Default)
- `--canvas`: `#0d0d0f` (main thread & drag header)
- `--sidebar`: `#121215` (full-height left navigation & project tree)
- `--elevated`: `#18181b` (floating composer, dialogs, preview drawer)
- `--hover`: `#202025` (active nav item, user prompt pill, subtle controls)
- `--line`: `rgba(255, 255, 255, 0.065)` (single-pixel hairlines)
- `--line-strong`: `rgba(255, 255, 255, 0.12)` (composer edge, popovers)
- `--text`: `#f4f4f5` (primary text & circular send / primary button fill with `#0d0d0f` ink)
- `--text-2`: `#a1a1aa` (secondary labels, tool summaries)
- `--text-3`: `#83838d` (hints & placeholders, ≥ 4.8:1 contrast)
- `--accent`: `#38bdf8` (playhead needle & active selection highlight only)
- Semantic dots: `--ok` `#34d399`, `--warn` `#fbbf24`, `--err` `#f87171`

## Light Tokens (`[data-theme="light"]`)
- `--canvas`: `#fbfbfb`, `--sidebar`: `#f3f3f4`, `--elevated`: `#ffffff`, `--hover`: `#e8e8ec`, `--line`: `rgba(0,0,0,0.08)`, `--text`: `#111113`, `--text-2`: `#52525b`, `--text-3`: `#686872`.

## Structural Grammar
- **Full-height left sidebar (`256px`):** Brand + collapse button, top actions (`New thread`, `Projects`, `IR editor`, `Settings`), **Projects** accordion grouping threads directly under each project folder with inline `+`, bottom status pill (engines + theme toggle).
- **No heavy full-width topbar:** Contextual `40px` drag header spans the main area only (thread title + right segmented pills: `Preview`, `IR`, `Files`, `QA` + `Ctrl+K`).
- **Empty thread hero (Codex pattern):** Centered mark + `"What shall we build?"` + inline active project pill + floating `18px`-radius composer centered in open space (docks smoothly to bottom once messages exist).
- **Collapsible right inspector (`440px`, drag-resizable `340–720px`):** Live `<canvas>` / Range `<video>` stage, transport, proportional `V1 Scenes` + `Layers` timeline, inline IR editor, artifacts, and QA defects.
