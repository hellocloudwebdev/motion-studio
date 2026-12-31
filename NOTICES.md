# Third-Party Notices

Motion Studio incorporates ideas, adapted algorithms, and curated reference data from the following open-source project:

## Jatraa (`Phantom-Con-Artist/jatraa`)
- **Repository:** https://github.com/Phantom-Con-Artist/jatraa
- **License:** MIT License (Copyright (c) Subhradeep Sarkar / Jatraa contributors)
- **Adapted / Inspired Components:**
  - `references/wada-palettes.json` — Sanzo Wada printed color combinations (1933–1934) measured for screens (`src/film/library/data/wada.json`).
  - `packages/render-manager/src/scopes.mjs` — Waveform, RGB Parade, Vectorscope (Rec.709 skin-tone line), Histogram, shadow/highlight RGB cast, and clipping metrics adapted from `src/film/draw/scopes.ts`.
  - `packages/render-manager/src/claims.mjs` — Frame-range invariant assertion model inspired by `src/film/draw/expect.ts` (re-implemented with a strict zero-`eval` recursive-descent parser).
  - `packages/render-manager/src/motion-render.mjs` — Deterministic PRNG/clock seed injection before document scripts (`src/film/web/time.ts`), `onion` / `slice` / `before-after` debug views (`checking.md`), and optional 180° shutter motion-blur accumulation.
  - `packages/core/src/history-stack.mjs` — Selective single-step undo inspired by `src/film/history.ts`.
  - `skills/motion-craft/SKILL.md` — Tier 0/1 craft rules, motion physics, kinetic typography, color structure, composition, and sound design guidelines distilled from `src/film/library/guides/{bans,motion-physics,kinetic-type,color,sound,composition}.md`.
