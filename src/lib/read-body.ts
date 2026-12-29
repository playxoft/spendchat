/**
 * Read a request body with a hard byte ceiling — for the public routes that
 * take a small JSON body (`/api/contact`, `/api/appeal`), and, as bytes
 * (`readBytesCapped`), for a multipart upload parsed only after it fit
 * (`/api/student/apply`).
 *
 * `Content-Length` alone can't bound a read: it's 0 or absent on a chunked
 * upload, and `request.text()` then reads whatever arrives, however large,
 * into the isolate before anything can look at its size. This streams
 * `request.body` with a byte counter instead and stops — cancelling the stream —
 * the moment the count passes `maxBytes`, so the most it ever holds is the cap
 * plus one chunk. A declared length past the cap is refused before reading.
 *
 * Never throws: the caller maps `too_large` to a 413 and `unreadable` to a 400
 * in its own words.
 */

export type CappedBody = { ok: true; text: string } | { ok: false; reason: "too_large" | "unreadable" };
export type CappedBytes = { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; reason: "too_large" | "unreadable" };

export async function readBytesCapped(request: Request, maxBytes: number): Promise<CappedBytes> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: "too_large" };
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };

  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = request.body.getReader();
  } catch {
    // Already read or locked by someone else.
    return { ok: false, reason: "unreadable" };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        // Stop the upload here rather than draining it.
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // A cancelled or errored reader may refuse; nothing else holds it.
    }
  }

  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return { ok: true, bytes };
}

export async function readBodyCapped(request: Request, maxBytes: number): Promise<CappedBody> {
  const read = await readBytesCapped(request, maxBytes);
  if (!read.ok) return read;
  // Same decoding as `request.text()`: UTF-8, malformed bytes replaced.
  return { ok: true, text: new TextDecoder().decode(read.bytes) };
}
