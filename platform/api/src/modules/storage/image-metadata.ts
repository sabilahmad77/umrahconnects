import { crc32 } from 'zlib';
import type { SniffedType } from './file-sniff';

/**
 * Photos carry hidden details: where and when they were taken, the phone's model and serial
 * number, sometimes a second small copy of the uncropped picture. Public images are readable
 * by anyone, so all of that is removed before a file is stored. The picture data is copied
 * byte for byte (nothing is recompressed); colour profiles and the rotation are kept.
 */
export class UnreadableImageError extends Error {}

export function stripImageMetadata(buffer: Buffer, type: SniffedType): Buffer {
  try {
    if (type === 'jpeg') return stripJpeg(buffer);
    if (type === 'png') return stripPng(buffer);
    if (type === 'webp') return stripWebp(buffer);
    return buffer;
  } catch (err) {
    // A damaged file without any metadata is harmless; one that has some is not stored.
    if (err instanceof UnreadableImageError && !mentionsMetadata(buffer)) return buffer;
    throw err;
  }
}

const mentionsMetadata = (b: Buffer) =>
  ['Exif', 'eXIf', 'EXIF', 'http://ns.adobe.com/', 'xpacket', 'Photoshop 3.0', 'iTXt', 'tEXt', 'zTXt'].some((s) => b.includes(s, 0, 'latin1'));

const text = (b: Buffer, from: number, to: number) => b.toString('latin1', from, to);
const need = (ok: boolean) => {
  if (!ok) throw new UnreadableImageError('The image file is damaged');
};

// ── Rotation ────────────────────────────────────────────────────────────────

/** The orientation (2 to 8) in a TIFF block, or null when it is absent, normal or unreadable. */
function orientationOf(tiff: Buffer): number | null {
  if (tiff.length < 8) return null;
  const little = text(tiff, 0, 2) === 'II';
  if (!little && text(tiff, 0, 2) !== 'MM') return null;
  const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const ifd = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  if (ifd + 2 > tiff.length) return null;
  const entries = u16(ifd);
  for (let i = 0; i < entries; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) return null;
    if (u16(at) !== 0x0112) continue;
    const value = u16(at + 8);
    return value >= 2 && value <= 8 ? value : null;
  }
  return null;
}

/** A TIFF block that says nothing but the orientation. */
function orientationOnly(value: number): Buffer {
  const b = Buffer.alloc(26);
  b.write('MM', 0, 'latin1');
  b.writeUInt16BE(42, 2);
  b.writeUInt32BE(8, 4);
  b.writeUInt16BE(1, 8);
  b.writeUInt16BE(0x0112, 10);
  b.writeUInt16BE(3, 12);
  b.writeUInt32BE(1, 14);
  b.writeUInt16BE(value, 18);
  return b;
}

// ── JPEG ────────────────────────────────────────────────────────────────────

const EXIF_HEADER = Buffer.from('Exif\0\0', 'latin1');

function stripJpeg(b: Buffer): Buffer {
  const out: Buffer[] = [b.subarray(0, 2)];
  let rotated = false;
  let at = 2;
  for (;;) {
    need(at + 2 <= b.length && b[at] === 0xff);
    const marker = b[at + 1];
    if (marker === 0xff) { at++; continue; } // padding
    if (marker === 0xd9) { // end of image: whatever follows (a second picture, a video) is dropped
      out.push(b.subarray(at, at + 2));
      return Buffer.concat(out);
    }
    need(at + 4 <= b.length);
    const end = at + 2 + b.readUInt16BE(at + 2);
    need(end >= at + 4 && end <= b.length);
    const segment = b.subarray(at, end);
    if (keepJpegSegment(marker, segment)) out.push(segment);
    else if (marker === 0xe1 && !rotated && segment.subarray(4, 10).equals(EXIF_HEADER)) {
      const orientation = orientationOf(segment.subarray(10));
      if (orientation) {
        const body = Buffer.concat([EXIF_HEADER, orientationOnly(orientation)]);
        const head = Buffer.from([0xff, 0xe1, 0, 0]);
        head.writeUInt16BE(body.length + 2, 2);
        out.push(head, body);
        rotated = true;
      }
    }
    at = end;
    if (marker !== 0xda) continue;
    // Compressed picture data runs to the next real marker.
    const from = at;
    while (at + 1 < b.length && (b[at] !== 0xff || b[at + 1] === 0 || (b[at + 1] >= 0xd0 && b[at + 1] <= 0xd7))) at++;
    need(at + 1 < b.length);
    out.push(b.subarray(from, at));
  }
}

/** Application segments and comments go, except the three that decide how the picture looks. */
function keepJpegSegment(marker: number, segment: Buffer): boolean {
  if (marker === 0xfe) return false;
  if (marker < 0xe0 || marker > 0xef) return true;
  if (marker === 0xe0) return text(segment, 4, 8) === 'JFIF';
  if (marker === 0xe2) return text(segment, 4, 15) === 'ICC_PROFILE';
  return marker === 0xee && text(segment, 4, 9) === 'Adobe';
}

// ── PNG ─────────────────────────────────────────────────────────────────────

const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

function stripPng(b: Buffer): Buffer {
  const out: Buffer[] = [b.subarray(0, 8)];
  let rotated = false;
  let at = 8;
  for (;;) {
    need(at + 12 <= b.length);
    const end = at + 12 + b.readUInt32BE(at);
    need(end <= b.length);
    const type = text(b, at + 4, at + 8);
    if (!PNG_DROP.has(type)) out.push(b.subarray(at, end));
    else if (type === 'eXIf' && !rotated) {
      const orientation = orientationOf(b.subarray(at + 8, end - 4));
      if (orientation) {
        out.push(pngChunk('eXIf', orientationOnly(orientation)));
        rotated = true;
      }
    }
    if (type === 'IEND') return Buffer.concat(out);
    at = end;
  }
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 'latin1');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, data.length + 8)), data.length + 8);
  return chunk;
}

// ── WebP ────────────────────────────────────────────────────────────────────

const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

function stripWebp(b: Buffer): Buffer {
  const out: Buffer[] = [];
  let flags: Buffer | undefined;
  let orientation: number | null = null;
  const stop = Math.min(b.length, 8 + b.readUInt32LE(4));
  let at = 12;
  while (at < stop) {
    need(at + 8 <= stop);
    const size = b.readUInt32LE(at + 4);
    const end = at + 8 + size;
    need(end <= stop);
    const type = text(b, at, at + 4);
    if (type === 'EXIF') {
      const body = b.subarray(at + 8, end);
      orientation = orientationOf(body.subarray(0, 6).equals(EXIF_HEADER) ? body.subarray(6) : body);
    } else if (type !== 'XMP ') {
      const chunk = Buffer.concat([b.subarray(at, end), Buffer.alloc(size % 2)]);
      if (type === 'VP8X') {
        need(size >= 10);
        flags = chunk;
      }
      out.push(chunk);
    }
    at = end + (size % 2);
  }
  if (flags) {
    flags[8] &= ~(VP8X_EXIF | VP8X_XMP);
    if (orientation) {
      flags[8] |= VP8X_EXIF;
      const body = orientationOnly(orientation);
      const head = Buffer.alloc(8);
      head.write('EXIF', 0, 'latin1');
      head.writeUInt32LE(body.length, 4);
      out.push(head, body);
    }
  }
  const body = Buffer.concat(out);
  const head = Buffer.from(b.subarray(0, 12));
  head.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([head, body]);
}
