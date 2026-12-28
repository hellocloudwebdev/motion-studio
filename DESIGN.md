# Motion Studio — Design System (Codex-Inspired Command Center)

Mode: **Operate** (spacious AI agent command center + collapsible live video preview & timeline).
Aesthetic: Inspired by the calm, airy, thread-first grammar of the Codex desktop app — full-height neutral sidebar grouped by project, generous centered conversation canvas with a floating rounded composer, whisper-quiet inline tool traces, and a sleek slide-out right **Preview / Files / QA** drawer when needed. Supports **Dark** (default) and **Light** appearances.

## Color Tokens (Dark Default)
- `--canvas`: `#0d0d0f` (main thread & drag header)
- `--sidebar`: `#121215` (full-height left navigation, preview drawer, cards)
- `--elevated`: `#18181b` (floating composer, dialogs, settings cards)
- `--surface-2`: `#1f1f24` (user prompt pill, hover fills, tags)
- `--hover`: `#24242a` (active nav item, pressed pills, segmented controls)
- `--line`: `rgba(255, 255, 255, 0.068)` (single-pixel hairlines)
- `--line-strong`: `rgba(255, 255, 255, 0.13)` (composer edge, popovers, inputs)
- `--text`: `#f4f4f5` (primary text & circular send / primary button fill with `#0d0d0f` ink)
- `--text-2`: `#a1a1aa` (secondary labels, tool summaries)
- `--text-3`: `#94949e` (hints, placeholders, timestamps; ≥ 4.5:1 on canvas/sidebar/elevated)
- `--accent`: `#38bdf8` (playhead needle, focus rings, active selection; `--accent-soft` `rgba(56, 189, 248, 0.13)`)
- Semantic: `--ok` `#34d399`, `--warn` `#fbbf24`, `--err` `#f87171` with matching 12% soft fills
- `--shadow-composer`: soft 32px ambient shadow plus 1px contact shadow for the floating composer

## Light Tokens (`[data-theme="light"]`)
- Surfaces: `--canvas` `#fbfbfc`, `--sidebar` `#f3f3f5`, `--elevated` `#ffffff`, `--surface-2` `#ebebef`, `--hover` `#e2e2e7`
- Lines: `--line` `rgba(0, 0, 0, 0.075)`, `--line-strong` `rgba(0, 0, 0, 0.13)`
- Text: `--text` `#111113`, `--text-2` `#52525b`, `--text-3` `#62626b`
- Status (darkened so tag/status text meets WCAG AA on elevated and 10% tinted surfaces): `--accent` `#0369a1`, `--ok` `#065f46`, `--warn` `#92400e`, `--err` `#b91c1c`; soft fills at 10% alpha.

## Structural Grammar
- **Full-height left sidebar (`--sidebar-w`, default `256px`):** Brand + collapse button, top actions (`New thread`, `Projects`, `IR editor`, `Settings`), **Projects** accordion grouping threads directly under each project row with separate `+` (new thread) and per-thread delete buttons, bottom status pill (engines + theme toggle). Drag-resizable `200–420px` via the separator handle (`role="separator"`, Arrow keys step 16px / Shift 48px, Home/End) and persisted in `localStorage` (`ms_sidebar_w`). Collapses to `display: none` on desktop (`Ctrl+B` toggles).
- **Contextual `40px` drag header:** Spans the main column only — thread title, active project pill (once the thread has messages), and right segmented pills (`Preview`, `Files`, `QA`) plus `Ctrl+K` command palette. Window controls reserve space on Windows/macOS desktop shells.
- **Thread workspace (`codex-split`):** Centered `720px` conversation column. Empty threads show the hero greeting with inline project selector and hero chip actions; once messages exist the `18px`-radius floating composer docks to the bottom. The composer holds a combobox-wired textarea with slash-command listbox (`role="listbox"` / `role="option"`, IME-safe arrow/Enter/Tab/Escape handling), model/mode/permission pills, and a circular Send button that becomes a Stop button while streaming. Drafts persist per thread (`state.composerDrafts`) and are restored after failed sends or thread switches.
- **Streaming & turn feedback:** Live turn nodes repaint at ~20 fps (disabled under reduced motion), render reasoning and tool-call traces, preserve `<details>` state across updates, and keep the view pinned to the bottom when near it. Approvals render as described action buttons that disable while a turn is running. Errors render as `role="alert"` error cards; user cancellation shows a neutral "Generation stopped before completion." notice (no error toast). If the server transcript is missing the local message or reply, the UI marks it `Not delivered` (`localOnly`) or `interrupted` (`localInterrupted`) with an explanatory note.
- **Collapsible right inspector (`--drawer-w`, default `450px`, capped at `46vw` / `42vw` under `1180px`):** Drag/keyboard resizable `320–720px`, persisted in `localStorage` (`ms_drawer_w`). **Preview** defaults to a live Canonical Video IR `<canvas>` renderer (aspect-preserving backing bitmap, rational-fps timecode, rAF transport, Space to play/pause) with a timeline of proportionally positioned scene clips; rendered artifacts are selectable through source chips (video artifacts sync `play`/`pause`/`timeupdate`/`ended`/scrubber). The scrubber fill is driven by a `--pct` custom property (WebKit + Firefox track/thumb rules, no experimental `attr()`/`progress()`). **Files** lists artifacts and **QA** runs validation/routing/QA; the full JSON editor lives in the top-level **IR Editor** view.
- **Pages:** Projects grid/list (search, safe hex brand colors only), IR Workbench (JSON editor with validation, `expectedRevision` optimistic save, conflict toast, dirty-state guard), Settings (Providers & Keys with secret redaction, Models, Engines/doctor) with labeled tabs and `aria-busy` disabled states during async actions.
- **Destructive confirmations:** Thread delete, model remove/delete, and clearing secrets route through the shared `#confirm-dialog` (`<dialog>`, cancel focused by default, danger styling on confirm).

## Responsive Layout
- `≤ 1180px`: drawer width capped at `42vw`.
- `≤ 900px`: sidebar becomes a fixed off-canvas overlay (`min(var(--sidebar-w), 84vw)`, shadow, `z-index: 40`) that starts closed; the scrim closes it and the closed sidebar is `inert` and hidden (`visibility: hidden`, translated off-canvas). Sidebar resizer hides. The drawer stacks under the thread at 44% height. Settings nav and the IR editor/output panes collapse to single-column layouts.
- `≤ 760px`: the drawer becomes a full overlay above the thread; header, hero, grids, forms, and settings footers collapse to single-column with tighter padding; inputs use `16px` text to prevent mobile zoom; dialogs fit within the viewport.

## Motion & Accessibility
- `prefers-reduced-motion: reduce` collapses animation/transition durations and disables the thinking pulse, shimmer, stream cursor, and hover transforms.
- Focus-visible outlines use `--accent` at 2px; all custom interactive controls (palette rows, slash options, scene clips, source chips, drawer pills, resizers) expose ARIA roles/states (`aria-selected`, `aria-pressed`, `aria-current`, `aria-valuenow/min/max`).
- Full re-renders capture and restore focus plus text selection via element ids or `data-focus-key`; async buttons use `aria-busy="true"` and disabled states to prevent double submits.
