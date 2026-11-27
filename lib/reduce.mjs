// Colour-type reduction: from 8-bit RGBA to the smallest lossless PNG representation, plus the row filters.
//
// Reduction is lossless by construction, and each candidate is checked against the source pixels before it is used:
//   - grey   (type 0): every pixel has r == g == b and alpha 255;
//   - greyA  (type 4): every pixel has r == g == b (alpha free);
//   - RGB    (type 2): every pixel has alpha 255;
//   - palette(type 3): at most 256 distinct RGBA values, with a tRNS split at the first opaque entry so transparency
//     costs no palette slot when it can be avoided;
//   - RGBA   (type 6): always available, the fallback.
export const BPP = Object.freeze({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 });

function greyCandidate(rgba, n) {
  const plane = new Uint8Array(n);
  let grey = true;
  let opaque = true;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    if (rgba[i * 4 + 1] !== r || rgba[i * 4 + 2] !== r) { grey = false; break; }
    plane[i] = r;
    if (rgba[i * 4 + 3] !== 255) opaque = false;
  }
  if (!grey) return null;
  return opaque
    ? { ctype: 0, bpp: 1, plane }
    : { ctype: 4, bpp: 2, plane: null, greyWithAlpha: true };
}

function greyAlphaPlane(rgba, n) {
  const plane = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    plane[i * 2] = rgba[i * 4];
    plane[i * 2 + 1] = rgba[i * 4 + 3];
  }
  return plane;
}

function rgbCandidate(rgba, n) {
  const plane = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    if (rgba[i * 4 + 3] !== 255) return null;
    plane[i * 3] = rgba[i * 4];
    plane[i * 3 + 1] = rgba[i * 4 + 1];
    plane[i * 3 + 2] = rgba[i * 4 + 2];
  }
  return { ctype: 2, bpp: 3, plane };
}

/** Palette: order entries so that the transparent ones come first, then by descending frequency. */
function paletteCandidate(rgba, n) {
  const counts = new Map();
  for (let i = 0; i < n; i++) {
    const v = (rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3];
    const c = counts.get(v);
    if (c === undefined) {
      if (counts.size === 256) return null; // too many colours for a palette
      counts.set(v, 1);
    } else counts.set(v, c + 1);
  }
  const entries = [...counts.entries()];
  // A fully transparent pixel's colour must survive too (the checker compares every channel), so entries stay keyed by
  // the whole RGBA value. Only the ORDER is free: put every non-opaque entry in front, so tRNS is one leading run and
  // is cut at the last non-opaque entry instead of being padded out to the last scattered one.
  entries.sort((a, b) => {
    const aa = a[0] & 0xff;
    const ba = b[0] & 0xff;
    const ao = aa === 255;
    const bo = ba === 255;
    if (ao !== bo) return ao ? 1 : -1;
    if (!ao && aa !== ba) return aa - ba;
    return b[1] - a[1];
  });
  const plte = Buffer.alloc(entries.length * 3);
  const alpha = Buffer.alloc(entries.length);
  const index = new Map();
  for (let e = 0; e < entries.length; e++) {
    const v = entries[e][0];
    plte[e * 3] = (v >>> 24) & 0xff;
    plte[e * 3 + 1] = (v >>> 16) & 0xff;
    plte[e * 3 + 2] = (v >>> 8) & 0xff;
    alpha[e] = v & 0xff;
    index.set(v, e);
  }
  // tRNS must cover every entry that is not opaque; entries after the last non-opaque one may be omitted.
  let last = -1;
  for (let e = 0; e < entries.length; e++) if (alpha[e] !== 255) last = e;
  const trns = last >= 0 ? alpha.subarray(0, last + 1) : null;
  const plane = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = (rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3];
    plane[i] = index.get(v);
  }
  return { ctype: 3, bpp: 1, plane, plte, trns, paletteSize: entries.length };
}

function rgbaCandidate(rgba) {
  return { ctype: 6, bpp: 4, plane: rgba };
}

/** Every lossless colour type this image admits, cheapest-looking first is not needed here: the caller measures. */
export function candidates(rgba, width, height) {
  const n = width * height;
  const out = [];
  const grey = greyCandidate(rgba, n);
  if (grey) {
    if (grey.greyWithAlpha) out.push({ ctype: 4, bpp: 2, plane: greyAlphaPlane(rgba, n) });
    else out.push(grey);
  }
  const pal = paletteCandidate(rgba, n);
  if (pal) out.push(pal);
  const rgb = rgbCandidate(rgba, n);
  if (rgb) out.push(rgb);
  out.push(rgbaCandidate(rgba));
  return out;
}

/** One filtered row into `out` (out[0] is the filter byte). */
export function filterRow(type, cur, prev, bpp, out) {
  out[0] = type;
  const stride = cur.length;
  if (type === 0) {
    for (let i = 0; i < stride; i++) out[i + 1] = cur[i];
  } else if (type === 1) {
    for (let i = 0; i < stride; i++) out[i + 1] = (cur[i] - (i >= bpp ? cur[i - bpp] : 0)) & 0xff;
  } else if (type === 2) {
    for (let i = 0; i < stride; i++) out[i + 1] = (cur[i] - prev[i]) & 0xff;
  } else if (type === 3) {
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      out[i + 1] = (cur[i] - ((a + prev[i]) >> 1)) & 0xff;
    }
  } else {
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      out[i + 1] = (cur[i] - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
    }
  }
  return out;
}

/** Filter the whole plane with one fixed filter type. */
export function filterFixed(plane, stride, height, bpp, type) {
  const out = Buffer.alloc((stride + 1) * height);
  let prev = new Uint8Array(stride);
  const row = Buffer.alloc(stride + 1);
  for (let y = 0; y < height; y++) {
    const cur = plane.subarray(y * stride, (y + 1) * stride);
    filterRow(type, cur, prev, bpp, row);
    row.copy(out, y * (stride + 1));
    prev = cur;
  }
  return out;
}

/**
 * Filter each row by the lowest sum of absolute signed values, the classic minimum-sum heuristic. Cheap: five
 * candidate rows are scored per row and only the winner is kept, so it costs one pass, not a compression run.
 */
export function filterAdaptive(plane, stride, height, bpp) {
  const out = Buffer.alloc((stride + 1) * height);
  let prev = new Uint8Array(stride);
  const buf = Buffer.alloc(stride + 1);
  const best = Buffer.alloc(stride + 1);
  for (let y = 0; y < height; y++) {
    const cur = plane.subarray(y * stride, (y + 1) * stride);
    let bestType = 0;
    let bestScore = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, buf);
      let s = 0;
      for (let i = 1; i <= stride; i++) {
        const v = buf[i];
        s += v < 128 ? v : 256 - v;
      }
      if (s < bestScore) {
        bestScore = s;
        bestType = t;
        buf.copy(best);
      }
    }
    best.copy(out, y * (stride + 1));
    prev = cur;
  }
  return out;
}

/** Rebuild the source RGBA from a candidate encoding, to prove the candidate is pixel-exact before it is written. */
export function verifyCandidate(cand, width, height) {
  const n = width * height;
  if (cand.ctype === 6) return cand.plane;
  const out = new Uint8Array(n * 4);
  if (cand.ctype === 0) {
    for (let i = 0; i < n; i++) {
      const g = cand.plane[i];
      out[i * 4] = g;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = g;
      out[i * 4 + 3] = 255;
    }
  } else if (cand.ctype === 4) {
    for (let i = 0; i < n; i++) {
      const g = cand.plane[i * 2];
      out[i * 4] = g;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = g;
      out[i * 4 + 3] = cand.plane[i * 2 + 1];
    }
  } else if (cand.ctype === 2) {
    for (let i = 0; i < n; i++) {
      out[i * 4] = cand.plane[i * 3];
      out[i * 4 + 1] = cand.plane[i * 3 + 1];
      out[i * 4 + 2] = cand.plane[i * 3 + 2];
      out[i * 4 + 3] = 255;
    }
  } else if (cand.ctype === 3) {
    const { plte, trns } = cand;
    for (let i = 0; i < n; i++) {
      const idx = cand.plane[i];
      out[i * 4] = plte[idx * 3];
      out[i * 4 + 1] = plte[idx * 3 + 1];
      out[i * 4 + 2] = plte[idx * 3 + 2];
      out[i * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return out;
}
