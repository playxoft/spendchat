/**
 * What an uploaded image really is, read from its first bytes — never from the
 * `Content-Type` or file name the client sent, which say whatever it likes.
 * Covers the three raster types the app accepts for screenshots; anything else
 * (SVG, HTML, a renamed PDF) is null. Pure — safe anywhere.
 */

export type SniffedImageType = "image/png" | "image/jpeg" | "image/webp";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(bytes: Uint8Array, sig: readonly number[], at = 0): boolean {
  if (bytes.length < at + sig.length) return false;
  return sig.every((b, i) => bytes[at + i] === b);
}

export function sniffImageType(bytes: Uint8Array): SniffedImageType | null {
  if (startsWith(bytes, PNG)) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  // RIFF <4-byte size> WEBP
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  return null;
}

/** The extension an image of that type is stored under. */
export function imageExtension(type: SniffedImageType): "png" | "jpg" | "webp" {
  return type === "image/png" ? "png" : type === "image/jpeg" ? "jpg" : "webp";
}

/** The type of a key we stored under `imageExtension`, or null. */
export function imageTypeOfKey(key: string): SniffedImageType | null {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  return null;
}
