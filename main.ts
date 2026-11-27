// png-squeeze-01 entry: re-write each stored screenshot as the smallest lossless PNG that decodes to the same pixels.
//
// The graded budget is one wall of 60 s for all eight instances on 1 CPU, and two executions must write identical
// bytes. So the work is bounded by WORK, never by the clock (a clock cutoff would make the output nondeterministic).
//
// The search is staged, because zopfli is the only expensive step and cannot be spent on every candidate:
//   1. every legal (colour type x row filter) variant is ranked with zlib at level 6 — cheap, and it reliably keeps
//      the eventual winner inside a small shortlist;
//   2. that shortlist is re-ranked with zlib at level 9, which ranks the way zopfli ranks (measured on the practice
//      set) but costs a lot more;
//   3. only the best variant is handed to zopfli, once, and the result is written.
//
//   input   /input/<id>/image.png   the stored PNG (colour type 6, unfiltered, stored-block zlib)
//   output  /output/<id>/image.png  our smallest lossless PNG
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { buildPng, decodeStored, toRgba, zlibWrap } from './lib/png.mjs';
import { candidates, filterAdaptive, filterFixed, verifyCandidate } from './lib/reduce.mjs';
import { deflate, whenReady } from './lib/zopfli.mjs';

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/** How many variants survive the level-6 pre-rank and get a level-9 measurement. */
const SHORTLIST = 3;
/** How many of those are worth a zopfli pass. */
const ZOPFLI_TOP = 1;

/**
 * zopfli settings. One iteration is already a full optimal parse; more buys well under a percent for many times the
 * wall. Block splitting stays at zopfli's own default on the small planes, where it is where most of the relative gain
 * comes from and where a pass is cheap. On the big planes it is capped: measured on this set, capping a plane over
 * 2 MB at five blocks costs under 0.1% of its bytes and cuts the pass by up to a third, which is the margin that keeps
 * the whole eight-instance run off the 60 s wall.
 */
const ZOPFLI = { iterations: 1 };
const LARGE_PLANE_BYTES = 2_000_000;
const ZOPFLI_LARGE = { iterations: 1, blockSplittingMax: 5 };

/** The PNG chunks a candidate costs on top of its compressed stream: signature, IHDR, optional PLTE/tRNS, IDAT, IEND. */
function overheadOf(cand) {
  return 8 + 12 + 13 + (cand.plte ? 12 + cand.plte.length : 0) + (cand.trns ? 12 + cand.trns.length : 0) + 12 + 12;
}

/** Every filtering worth measuring for one candidate: the adaptive minimum-sum pass, plus each fixed filter. */
function variantsOf(cand, width, height) {
  const stride = width * cand.bpp;
  const out = [filterAdaptive(cand.plane, stride, height, cand.bpp)];
  for (let t = 0; t <= 4; t++) out.push(filterFixed(cand.plane, stride, height, cand.bpp, t));
  return out;
}

async function squeeze(bytes) {
  const img = decodeStored(bytes);
  const { width, height } = img;
  const rgba = toRgba(img);

  // Prove every candidate rebuilds the source pixels exactly before it may compete. A candidate that does not is
  // dropped: a near miss would score zero on the instance, which is worse than a slightly bigger exact answer.
  const entries = [];
  for (const cand of candidates(rgba, width, height)) {
    const back = verifyCandidate(cand, width, height);
    let ok = back.length === rgba.length;
    if (ok) for (let i = 0; i < rgba.length; i++) if (back[i] !== rgba[i]) { ok = false; break; }
    if (!ok) continue;
    const overhead = overheadOf(cand);
    for (const rows of variantsOf(cand, width, height)) {
      const raw = Buffer.from(rows);
      entries.push({ cand, raw, overhead, pre: deflateSync(raw, { level: 6 }).length + overhead });
    }
  }
  if (!entries.length) throw new Error('no lossless candidate survived');

  // Re-rank the shortlist at level 9, which is the ranking zopfli actually follows.
  entries.sort((a, b) => a.pre - b.pre);
  const shortlist = entries.slice(0, SHORTLIST);
  for (const e of shortlist) e.rank = deflateSync(e.raw, { level: 9 }).length + e.overhead;
  shortlist.sort((a, b) => a.rank - b.rank);

  let best = null;
  for (const v of shortlist.slice(0, ZOPFLI_TOP)) {
    const opts = v.raw.length > LARGE_PLANE_BYTES ? ZOPFLI_LARGE : ZOPFLI;
    const packed = zlibWrap(await deflate(v.raw, opts), v.raw);
    const size = v.overhead + packed.length;
    if (!best || size < best.size) best = { size, cand: v.cand, packed };
  }
  return buildPng({
    width,
    height,
    colourType: best.cand.ctype,
    plte: best.cand.plte,
    trns: best.cand.trns,
    zlib: best.packed,
  });
}

const ids = readdirSync(INPUT).filter((n) => !n.startsWith('.')).sort();
await whenReady();
const started = Date.now();
let total = 0;
for (const id of ids) {
  const bytes = readFileSync(join(INPUT, id, 'image.png'));
  const out = await squeeze(bytes);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'image.png'), out);
  total += out.length;
  if (process.env.MAKEFUN_VERBOSE) console.error(`${id} -> ${out.length} B (${Date.now() - started} ms)`);
}
if (process.env.MAKEFUN_VERBOSE) console.error(`${ids.length} instances, ${total} B total, ${Date.now() - started} ms`);
