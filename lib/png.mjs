// Lossless PNG writer: decode the stored PNG, pick the smallest lossless colour type, filter row by row, and hand the
// filtered scanlines to zopfli. The reader is a mirror of the contest's own decoder (scorer/checker/png.mjs): only the
// 8-byte signature, IHDR, PLTE, tRNS, IDAT and IEND, bit depth 8, no interlace.
import { inflateSync } from 'node:zlib';

export const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
export const CHANNELS = Object.freeze({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 });

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(bytes, start = 0, end = bytes.length) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** Wrap a deflate stream's payload in a zlib container (CMF/FLG + payload + Adler-32). */
export function zlibWrap(deflated, raw) {
  const out = Buffer.alloc(deflated.length + 6);
  out[0] = 0x78;
  out[1] = 0x9c;
  Buffer.from(deflated).copy(out, 2);
  out.writeUInt32BE(adler32(raw), out.length - 4);
  return out;
}

/** One chunk: length, type, data, CRC-32 over type and data. */
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}

/** Assemble a PNG from its IHDR fields, optional PLTE/tRNS, and one whole zlib stream. */
export function buildPng({ width, height, colourType, plte, trns, zlib }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colourType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // no interlace
  const parts = [SIGNATURE, chunk('IHDR', ihdr)];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', zlib), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

/** Decode the two PNG shapes this contest hands us: colour type 6 (RGBA) or 2 (RGB), bit depth 8, unfiltered rows. */
export function decodeStored(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < SIGNATURE.length) throw new Error('not bytes');
  for (let i = 0; i < SIGNATURE.length; i++) if (bytes[i] !== SIGNATURE[i]) throw new Error('not a PNG');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = SIGNATURE.length;
  let width = 0;
  let height = 0;
  let colourType = 0;
  let palette = null;
  let trns = null;
  const idat = [];
  while (at + 12 <= bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      width = new DataView(data.buffer, data.byteOffset, 13).getUint32(0);
      height = new DataView(data.buffer, data.byteOffset, 13).getUint32(4);
      colourType = data[9];
      if (data[8] !== 8) throw new Error('bit depth is not 8');
      if (data[12] !== 0) throw new Error('interlaced');
    } else if (type === 'PLTE') palette = Buffer.from(data);
    else if (type === 'tRNS') trns = Buffer.from(data);
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (!idat.length) throw new Error('no IDAT');
  const bpp = CHANNELS[colourType];
  if (!bpp) throw new Error(`colour type ${colourType} is not read`);
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: height * (stride + 1) });
  if (raw.length !== height * (stride + 1)) throw new Error('bad IDAT length');
  // Unfilter. The stored files use filter 0, but the general path costs little and keeps this a real decoder.
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? samples[o + i - bpp] : 0;
      const b = y > 0 ? samples[p + i] : 0;
      let v = raw[src + i];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      samples[o + i] = v & 0xff;
    }
  }
  return { width, height, colourType, palette, trns, samples, bpp };
}

/** To 8-bit RGBA, whatever the source colour type is. */
export function toRgba(img) {
  const { width, height, colourType, samples, palette, trns } = img;
  const out = new Uint8Array(width * height * 4);
  if (colourType === 6) {
    out.set(samples.subarray(0, width * height * 4));
    return out;
  }
  if (colourType === 2) {
    for (let i = 0, j = 0; i < width * height; i++, j += 3) {
      out[i * 4] = samples[j];
      out[i * 4 + 1] = samples[j + 1];
      out[i * 4 + 2] = samples[j + 2];
      out[i * 4 + 3] = 255;
    }
    return out;
  }
  if (colourType === 0) {
    for (let i = 0; i < width * height; i++) {
      const g = samples[i];
      out[i * 4] = g;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = g;
      out[i * 4 + 3] = 255;
    }
    return out;
  }
  if (colourType === 4) {
    for (let i = 0; i < width * height; i++) {
      const g = samples[i * 2];
      out[i * 4] = g;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = g;
      out[i * 4 + 3] = samples[i * 2 + 1];
    }
    return out;
  }
  // Colour type 3, palette. Entries past tRNS are opaque.
  const n = palette.length / 3;
  for (let i = 0; i < width * height; i++) {
    const idx = samples[i];
    if (idx >= n) throw new Error('palette index past the palette');
    out[i * 4] = palette[idx * 3];
    out[i * 4 + 1] = palette[idx * 3 + 1];
    out[i * 4 + 2] = palette[idx * 3 + 2];
    out[i * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
  }
  return out;
}
