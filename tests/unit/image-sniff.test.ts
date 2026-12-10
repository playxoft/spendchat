import { describe, expect, it } from "vitest";
import { imageExtension, imageTypeOfKey, sniffImageType } from "@/lib/image-sniff";

/**
 * Uploaded screenshots are typed by their bytes, never by the part's header:
 * a client can label anything `image/png`, and an SVG or HTML page served from
 * the bucket is a script, not a picture.
 */

const bytes = (...b: number[]) => new Uint8Array(b);
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16);
const WEBP = bytes(...ascii("RIFF"), 0x24, 0, 0, 0, ...ascii("WEBPVP8 "));

describe("sniffImageType", () => {
  it("knows PNG, JPEG and WebP by their signatures", () => {
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(WEBP)).toBe("image/webp");
  });

  it("refuses anything else, whatever it claims to be", () => {
    expect(sniffImageType(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("<!doctype html><script>alert(1)</script>"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("%PDF-1.7"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("GIF89a"))).toBeNull();
    // A RIFF container that isn't WebP (a WAV file).
    expect(sniffImageType(bytes(...ascii("RIFF"), 0x24, 0, 0, 0, ...ascii("WAVEfmt ")))).toBeNull();
  });

  it("needs the whole signature, not a prefix of it", () => {
    expect(sniffImageType(bytes())).toBeNull();
    expect(sniffImageType(PNG.slice(0, 7))).toBeNull();
    expect(sniffImageType(JPEG.slice(0, 2))).toBeNull();
    expect(sniffImageType(WEBP.slice(0, 11))).toBeNull();
  });
});

describe("image extensions", () => {
  it("round-trips a type through the key it's stored under", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp"] as const) {
      expect(imageTypeOfKey(`feedback/u/x.${imageExtension(type)}`)).toBe(type);
    }
    expect(imageTypeOfKey("feedback/u/x.svg")).toBeNull();
    expect(imageTypeOfKey("feedback/u/x")).toBeNull();
  });
});
