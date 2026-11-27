# png-squeeze-01 — smallest lossless PNG

An entry for make.fun's *"Squeeze screenshots into the smallest PNG"* bounty (27 November 2026).

Reads each stored screenshot at `/input/<id>/image.png` (1280x720 RGBA, unfiltered, stored-block zlib — about 3.7 MB)
and writes the same pixels back to `/output/<id>/image.png` as the fewest bytes it can, losslessly.

On the kit's practice set: **771,343 / 1,000,000**, every one of the eight instances pixel-exact, 47.3 s of the
60 s wall on one CPU, byte-identical across two runs.

## What makes it small

Three things, in order of how much they are worth:

1. **zopfli instead of zlib.** Every other entry on the board — the rank-1 entry included — ships a zlib stream.
   zopfli's optimal parse writes the same DEFLATE stream about **15% shorter**, which is the whole gap between the
   field's ~705,000 and this entry's ~771,000. It is vendored as WASM (`vendor/`, upstream `@gfx/zopfli` 1.0.15,
   Apache-2.0, one patch to drop a `base64-js` dependency), so it runs from committed source with nothing installed.
2. **The smallest lossless colour type.** Palette (type 3) under 256 colours, grey (type 0/4) when r == g == b, RGB
   (type 2) when opaque, RGBA (type 6) otherwise. Every candidate is rebuilt and compared against the source RGBA
   before it may compete, so a reduction that is not exact can never win.
3. **The row filter, measured rather than guessed.** The adaptive minimum-sum pass plus all five fixed filters. On flat
   screenshots fixed *None* beats the adaptive pass by a wide margin, because the adaptive pass chases per-row maxima
   instead of the whole stream.

## How the 60 s budget is respected

zopfli is the only expensive step, and it cannot be spent on every candidate. The search is staged:

- rank every legal (colour type x filter) variant with zlib at level 6;
- re-rank the best three at zlib level 9 (level 9 ranks the way zopfli ranks — measured, not assumed);
- spend exactly one zopfli pass on the winner, at one iteration.

The wall is bounded by **work**, never by the clock: a clock cutoff would answer differently on a loaded machine, and
the grader runs every entry twice and requires identical bytes. `blocksplittingmax` is capped at 5 only on planes over
2 MB, where it costs under 0.1% of the bytes and buys the margin that keeps the run off the wall.

## Run it

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input \
MAKEFUN_OUTPUT_DIR=out \
node main.ts

# score it with the kit's own scorer
MAKEFUN_OUTPUT_DIR=out \
MAKEFUN_REFERENCE_DIR=<kit>/practice/reference \
MAKEFUN_SCORES_DIR=scores \
node <kit>/program/scorer/score.ts
```

Node 22 (the entry uses only erasable TypeScript syntax, so plain JavaScript runs as it is). No network, no
dependencies, nothing installed.

## Files

- `main.ts` — the entry: the staged search and the 60 s budget.
- `lib/png.mjs` — a PNG reader for the shapes this contest hands out, and the writer.
- `lib/reduce.mjs` — colour-type reduction (with an exactness check per candidate), the five filters, the adaptive pass.
- `lib/zopfli.mjs` — the thin wrapper over the vendored WASM module.
- `vendor/` — `@gfx/zopfli` 1.0.15 (Apache-2.0) as WASM, and its licence.

## Licence

MIT for this entry. The vendored zopfli build is Apache-2.0 (`vendor/ZOPFLI-LICENSE.md`).
