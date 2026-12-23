/** What POST /uploads accepts for public media (sniffed server-side): JPEG, PNG, WebP, GIF up to 5 MB. */
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/** Why a picked file cannot be used, or null. */
export function photoProblem(file: { name: string; type: string; size: number }): string | null {
  if (!PHOTO_TYPES.includes(file.type)) return `${file.name}: only JPEG, PNG, WebP or GIF images can be attached.`;
  if (file.size > PHOTO_MAX_BYTES) return `${file.name} is larger than 5 MB.`;
  return null;
}
