// zopfli, vendored as WASM (vendor/zopfli.js + vendor/libzopfli.js, upstream @gfx/zopfli 1.0.15, Apache-2.0). The
// upstream module queues its own calls until the WASM runtime has initialised, so there is nothing to await here:
// `deflate()` hands the buffer over and the callback fires once the runtime is up.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const zopfli = require('../vendor/zopfli.js');

/**
 * Raw-deflate `data` with zopfli. `iterations` is zopfli's own iteration count: one is already a full optimal-parse
 * pass, and fifteen (upstream's default) buys well under a percent for several times the wall. This entry uses one,
 * because the graded wall is 60 s for the whole set of eight instances on one CPU.
 */
export function deflate(data, { iterations = 1, blockSplitting = true, blockSplittingMax = 15 } = {}) {
  return new Promise((resolve, reject) => {
    zopfli.deflate(
      data,
      { numiterations: iterations, blocksplitting: blockSplitting, blocksplittingmax: blockSplittingMax },
      (err, out) => (err ? reject(err) : resolve(Buffer.from(out))),
    );
  });
}

/** The upstream module signals readiness through its own internal queue, so this is a no-op kept for a clear call site. */
export function whenReady() {
  return Promise.resolve();
}
