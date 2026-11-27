// libdeflate, vendored as WASM. Upstream is https://codeberg.org/EvanHahn/libdeflate.js (package `libdeflate`
// 0.1.0, MIT, licence text alongside) which wraps libdeflate (MIT, https://github.com/ebiggers/libdeflate).
//
// libdeflate's levels 10-12 run a zopfli-class optimal parse at a small fraction of zopfli's cost: measured on this
// competition's practice planes, level 12 writes within 0.2% of zopfli's own stream while parsing a 3.7 MB plane in
// about 0.9 s instead of 17 s. That is the whole reason it is here — it makes a near-optimal parse affordable on every
// instance inside the 60 s wall, so no instance has to fall back to a plain zlib stream.
//
// Upstream's own `index.js` allocates the module lazily with `moduleInstance ??= createModule()`, which returns the
// module's *promise* on the first call and would hand a promise to the sync `_malloc` path. This wrapper waits for the
// module once, up front, and then calls the same exported C functions directly.
import createModule from '../vendor/libdeflate/libdeflate.wasm.mjs';

let mod = null;

/** Resolve the WASM module once. Safe to call repeatedly; every call after the first is a no-op. */
export async function whenReady() {
  if (!mod) mod = await createModule();
  return mod;
}

/**
 * Compress `bytes` to a zlib stream (DEFLATE with the zlib wrapper, which is what a PNG's IDAT holds) at libdeflate
 * `level` 1-12. Level 12 is the optimal parse; 1 is the fastest.
 */
export function deflateZlib(bytes, level = 12) {
  if (!mod) throw new Error('libdeflate: whenReady() was not awaited');
  if (!Number.isInteger(level) || level < 1 || level > 12) throw new RangeError('libdeflate: level must be 1-12');

  const compressor = mod._libdeflate_alloc_compressor(level);
  if (!compressor) throw new Error('libdeflate: could not allocate a compressor');
  const inPtr = mod._malloc(Math.max(1, bytes.length));
  const bound = mod._libdeflate_zlib_compress_bound(compressor, bytes.length);
  const outPtr = mod._malloc(bound);
  try {
    mod.HEAPU8.set(bytes, inPtr);
    const written = mod._libdeflate_zlib_compress(compressor, inPtr, bytes.length, outPtr, bound);
    // 0 means the bound was somehow too small; it cannot be, but shipping a truncated stream would be worse than failing.
    if (written === 0) throw new Error('libdeflate: compression failed');
    return Buffer.from(mod.HEAPU8.subarray(outPtr, outPtr + written));
  } finally {
    mod._free(inPtr);
    mod._free(outPtr);
    mod._libdeflate_free_compressor(compressor);
  }
}
