import { describe, expect, it, vi } from "vitest";
import { seal, unseal } from "@/lib/secret-box";
import {
  connectionUrl,
  isConnectionSecret,
  isUploadSecret,
  newConnectionSecret,
  newUploadSecret,
  sealConnectionSecret,
  secretHash,
  unsealConnectionSecret,
} from "@/lib/mcp/tokens";
import { checkRemoteUrl, readRemoteFile } from "@/lib/mcp/remote-file";
import { sealPromoCode, unsealPromoCode } from "@/lib/promo-codes";

const KEY = "a-server-secret-of-some-length";

describe("secret box", () => {
  it("round-trips, with a fresh IV each time", async () => {
    const a = await seal("hello", "p", KEY);
    const b = await seal("hello", "p", KEY);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(await unseal(a, "p", KEY)).toBe("hello");
  });

  it("opens nothing under another key or purpose, or when tampered with", async () => {
    const sealed = await seal("hello", "p", KEY);
    expect(await unseal(sealed, "other", KEY)).toBeNull();
    expect(await unseal(sealed, "p", `${KEY}-rotated`)).toBeNull();
    const [v, iv, ct] = sealed.split(".");
    const flipped = `${v}.${iv}.${ct!.slice(0, -2)}${ct!.slice(-2) === "AA" ? "AB" : "AA"}`;
    expect(await unseal(flipped, "p", KEY)).toBeNull();
    expect(await unseal(null, "p", KEY)).toBeNull();
    expect(await unseal("garbage", "p", KEY)).toBeNull();
  });

  it("keeps promo codes showable for admins", async () => {
    const sealed = await sealPromoCode("7K2M-ABCD-EFGH-JKMN", KEY);
    expect(await unsealPromoCode(sealed, KEY)).toBe("7K2M-ABCD-EFGH-JKMN");
    expect(await unsealPromoCode(null, KEY)).toBeNull();
  });
});

describe("MCP secrets", () => {
  it("look like what they are, and aren't confused for each other", () => {
    const c = newConnectionSecret();
    const u = newUploadSecret();
    expect(c).toMatch(/^scm_[A-Za-z0-9_-]{43}$/);
    expect(isConnectionSecret(c)).toBe(true);
    expect(isConnectionSecret(u)).toBe(false);
    expect(isUploadSecret(u)).toBe(true);
    expect(isConnectionSecret("scm_short")).toBe(false);
    expect(isConnectionSecret(null)).toBe(false);
    expect(newConnectionSecret()).not.toBe(c);
  });

  it("hash stably and seal reversibly", async () => {
    const c = newConnectionSecret();
    expect(await secretHash(c)).toBe(await secretHash(c));
    expect(await secretHash(c)).toMatch(/^[0-9a-f]{64}$/);
    expect(await unsealConnectionSecret(await sealConnectionSecret(c, KEY), KEY)).toBe(c);
    expect(connectionUrl("https://spendchat.app/", c)).toBe(`https://spendchat.app/mcp/${c}`);
  });
});

describe("remote file URLs", () => {
  it("accept public https only", () => {
    expect(checkRemoteUrl("https://files.example.com/a.pdf").hostname).toBe("files.example.com");
    for (const bad of [
      "http://files.example.com/a.pdf",
      "https://localhost/a",
      "https://127.0.0.1/a",
      "https://[::1]/a",
      "https://10.0.0.5/a",
      "https://intranet/a",
      "https://printer.local/a",
      "https://user:pw@example.com/a",
      "ftp://example.com/a",
      "not a url",
    ]) {
      expect(() => checkRemoteUrl(bad), bad).toThrow();
    }
  });
});

describe("remote file redirects", () => {
  it("checks every hop before fetching it, and follows good ones", async () => {
    const seen: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      seen.push(url);
      if (url === "https://files.example.com/a") {
        return new Response(null, { status: 302, headers: { location: "/b" } });
      }
      if (url === "https://files.example.com/b") {
        return new Response(null, { status: 302, headers: { location: "https://127.0.0.1/secret" } });
      }
      if (url === "https://files.example.com/ok") {
        return new Response(null, { status: 301, headers: { location: "https://cdn.example.com/file.pdf" } });
      }
      return new Response("PDF", { status: 200, headers: { "content-type": "application/pdf" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(readRemoteFile("https://files.example.com/a", 1024)).rejects.toThrow(/public website/);
      // The private hop was refused before anything fetched it.
      expect(seen).toEqual(["https://files.example.com/a", "https://files.example.com/b"]);

      const ok = await readRemoteFile("https://files.example.com/ok", 1024);
      expect(new TextDecoder().decode(ok.bytes)).toBe("PDF");
      expect(ok.contentType).toBe("application/pdf");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
