# Motion Studio — Design System

Mode: **Operate** (professional video production & AI agent desktop studio).
Aesthetic: Calibrated neutral carbon grading suite — color-accurate dark neutrals, single-pixel translucent dividers, restrained white primary actions, and a single surgical sky accent strictly for the playhead, focus ring, and active selection.

## Color Tokens
- `--bg`: `#09090b` (stage surroundings, deep canvas)
- `--rail`: `#0e0e11` (titlebar, sidebar, settings nav, agent panel)
- `--surface`: `#141417` (cards, inputs, composer dock, dialogs)
- `--surface-2`: `#1c1c20` (hover fills, user messages, subtle buttons)
- `--surface-3`: `#26262b` (active segments, pressed fills)
- `--line`: `rgba(255, 255, 255, 0.07)` (structural hairlines)
- `--line-strong`: `rgba(255, 255, 255, 0.13)` (focused borders, popovers)
- `--text`: `#f4f4f5` (primary text, primary button fill with `#09090b` ink)
- `--text-2`: `#a1a1aa` (secondary labels)
- `--text-3`: `#82828c` (tertiary hints & placeholders, ≥ 4.8:1 contrast)
- `--accent`: `#38bdf8` (playhead needle, focus ring, active timeline clip indicator only)
- Semantic dots/badges: `--ok` `#34d399`, `--warn` `#fbbf24`, `--err` `#f87171`

## Layout Grammar
- `44px` seamless desktop titlebar (`motion-studio` mark + 4 primary tabs: `Studio`, `Projects`, `IR`, `Settings` + `Ctrl K` search pill).
- **`Studio` view:** Left collapsible rail (`240px`, search + chats + project swatches) | Center hero **Canvas Preview Stage + Transport Bar + Multi-Track Timeline / Files / QA Dock** | Right drag-resizable **Agent Copilot** (`380px`, range `300–560px`).
- **`Projects` view:** Searchable aspect-ratio **Grid** (default) / **Table** toggle with real `brand.colors` preview frames.
- **`Settings` view:** Two-pane master-detail (`Providers`, `Audio Models`, `Engines & System`) — one focused slot visible at a time.
- **`IR` view:** Split editor + tabbed output (`Validation`, `Routing`, `QA`).

## Typography & Interaction
- UI: `'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, sans-serif` (fixed scale, `-0.012em` headings).
- Code/Timecode/Hashes/IDs only: `'Cascadia Code', ui-monospace, Consolas, monospace`, `tabular-nums`.
- Keyboard-first: `Ctrl+K` command palette, `Ctrl+N` new chat, `Space` play/pause preview (outside inputs), IME-safe `Enter` submit, `Esc` closes native `<dialog>`.
