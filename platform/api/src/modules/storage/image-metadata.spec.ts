import { describe, expect, it } from 'vitest';
import { PHOTOS } from '../../../test/photos';
import { sniffFile } from './file-sniff';
import { stripImageMetadata, UnreadableImageError } from './image-metadata';

const PRIVATE = ['SecretCam', 'private', '2026:12:23', 'xmpmeta'];
const ROTATED = Buffer.from([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06]);
const typeOf = (b: Buffer) => sniffFile(b)!.type;

describe('hidden photo details', () => {
  for (const [name, photo] of Object.entries(PHOTOS)) {
    it(`${name}: removes camera, place, date and comments`, () => {
      expect(photo.includes('SecretCam')).toBe(true);
      const clean = stripImageMetadata(photo, typeOf(photo));
      for (const word of PRIVATE) expect(clean.includes(word)).toBe(false);
      expect(typeOf(clean)).toBe(typeOf(photo));
      expect(clean.length).toBeLessThan(photo.length);
      // A second pass finds nothing more to remove.
      expect(stripImageMetadata(clean, typeOf(clean)).equals(clean)).toBe(true);
    });
  }

  it('keeps the rotation of a photo', () => {
    for (const photo of [PHOTOS.jpeg, PHOTOS.progressive]) {
      expect(stripImageMetadata(photo, 'jpeg').includes(ROTATED)).toBe(true);
    }
  });

  it('drops what follows the end of a JPEG', () => {
    const clean = stripImageMetadata(PHOTOS.jpeg, 'jpeg');
    const withTail = Buffer.concat([PHOTOS.jpeg, Buffer.from('second picture')]);
    expect(stripImageMetadata(withTail, 'jpeg').equals(clean)).toBe(true);
  });

  it('refuses a damaged image that still holds details, and leaves one without any alone', () => {
    expect(() => stripImageMetadata(PHOTOS.jpeg.subarray(0, 60), 'jpeg')).toThrow(UnreadableImageError);
    expect(() => stripImageMetadata(PHOTOS.png.subarray(0, -20), 'png')).toThrow(UnreadableImageError);
    const stub = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    expect(stripImageMetadata(stub, 'jpeg').equals(stub)).toBe(true);
  });

  it('leaves other types as they are', () => {
    const pdf = Buffer.from('%PDF-1.7 Exif');
    expect(stripImageMetadata(pdf, 'pdf')).toBe(pdf);
  });
});
