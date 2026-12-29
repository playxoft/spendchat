import { badRequest } from "@/lib/errors";

/**
 * Download a file an MCP client points at (`upload_file`'s `sourceUrl` — e.g.
 * the short-lived link ChatGPT gives a tool for a file the person attached).
 *
 * Only public https, never a bare IP or a local name: the Worker can't reach
 * a private network anyway, but nothing here should depend on that. Size is
 * capped while reading (a lying or missing Content-Length doesn't get past
 * it), and the whole fetch has a deadline.
 */

const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

/** Hostnames that are never a public file host. */
function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  // Any IP literal (v4 dotted, or v6 with a colon): a real file link has a name.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":")) return true;
  return !h.includes(".");
}

export function checkRemoteUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest("sourceUrl isn't a valid URL");
  }
  if (url.protocol !== "https:") throw badRequest("sourceUrl must be an https link");
  if (url.username || url.password) throw badRequest("sourceUrl can't carry a username or password");
  if (isPrivateHost(url.hostname)) throw badRequest("sourceUrl must point at a public website");
  return url;
}

export async function readRemoteFile(
  raw: string,
  maxBytes: number,
): Promise<{ bytes: ArrayBuffer; contentType: string | null }> {
  let url = checkRemoteUrl(raw);
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  let res: Response;
  // Redirects are followed by hand so every hop passes the same check before
  // it is fetched, not just where the chain ends.
  for (let hop = 0; ; hop++) {
    try {
      res = await fetch(url, {
        redirect: "manual",
        signal,
        headers: { accept: "*/*", "user-agent": "SpendChat-MCP/1.0 (+https://spendchat.app/docs/mcp)" },
      });
    } catch {
      throw badRequest("Couldn't download sourceUrl (it didn't answer in time)");
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) break;
    await res.body?.cancel().catch(() => {});
    if (hop >= MAX_REDIRECTS) throw badRequest("Couldn't download sourceUrl (too many redirects)");
    url = checkRemoteUrl(new URL(location, url).toString());
  }
  if (!res.ok) throw badRequest(`Couldn't download sourceUrl (it answered ${res.status})`);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw badRequest("The file at sourceUrl is over 5 MB");
  if (!res.body) return { bytes: new ArrayBuffer(0), contentType: null };

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw badRequest("The file at sourceUrl is over 5 MB");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  const type = res.headers.get("content-type")?.split(";")[0]?.trim() || null;
  return { bytes: out.buffer, contentType: type === "application/octet-stream" ? null : type };
}
