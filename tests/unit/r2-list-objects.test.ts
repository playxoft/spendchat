import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteObjectsUnderPrefix, listObjectKeys } from "@/lib/r2";

/**
 * Listing a prefix (S3 ListObjectsV2) and sweeping it — how account deletion
 * finds feedback screenshots no row points at any more. The bucket is a mocked
 * `fetch`: list pages in, delete calls recorded.
 */

const ENV = {
  R2_ACCOUNT_ID: "acct",
  R2_ACCESS_KEY_ID: "akid",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_BUCKET: "bucket",
  R2_PUBLIC_BASE_URL: "https://files.example",
};

const USER = "0195f3a2-1111-7000-8000-000000000001";
const PREFIX = `feedback/${USER}/`;

type Call = { url: URL; method: string; body: string };
let calls: Call[];
/** Every object in the bucket. */
let bucket: string[];
let listStatus: number;

function listPage(url: URL): Response {
  const prefix = url.searchParams.get("prefix") ?? "";
  const max = Number(url.searchParams.get("max-keys") ?? 1000);
  const start = Number(url.searchParams.get("continuation-token") ?? 0);
  const matching = bucket.filter((k) => k.startsWith(prefix));
  const page = matching.slice(start, start + max);
  const more = start + max < matching.length;
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>bucket</Name><Prefix>${prefix}</Prefix>` +
    page.map((k) => `<Contents><Key>${k.replace(/&/g, "&amp;")}</Key><Size>10</Size></Contents>`).join("") +
    `<IsTruncated>${more}</IsTruncated>` +
    (more ? `<NextContinuationToken>${start + max}</NextContinuationToken>` : "") +
    `</ListBucketResult>`;
  return new Response(xml, { status: 200 });
}

beforeEach(() => {
  Object.assign(process.env, ENV);
  calls = [];
  bucket = [];
  listStatus = 200;
  vi.stubGlobal("fetch", async (input: Request | string, init?: RequestInit) => {
    const req = typeof input === "string" ? null : input;
    const url = new URL(req ? req.url : input);
    const method = (req ? req.method : init?.method) ?? "GET";
    calls.push({ url, method, body: req ? await req.text() : String(init?.body ?? "") });
    if (method === "GET" && url.searchParams.get("list-type") === "2") {
      return listStatus === 200 ? listPage(url) : new Response("nope", { status: listStatus });
    }
    return new Response(null, { status: 204 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of Object.keys(ENV)) delete process.env[key as keyof typeof ENV];
});

const lists = () => calls.filter((c) => c.method === "GET");
const deletedKeys = () =>
  calls.flatMap((c) => {
    if (c.method === "DELETE") return [decodeURIComponent(c.url.pathname.replace(/^\/bucket\//, ""))];
    if (c.method === "POST") return [...c.body.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => m[1]!);
    return [];
  });

describe("listObjectKeys", () => {
  it("lists only the prefix asked for, signed, following continuation pages", async () => {
    bucket = [
      ...Array.from({ length: 2500 }, (_, i) => `${PREFIX}${i}.webp`),
      `feedback/someone-else/x.png`,
      `avatars/${USER}/face.webp`,
    ];
    const { keys, truncated } = await listObjectKeys(PREFIX);
    expect(truncated).toBe(false);
    expect(keys).toHaveLength(2500);
    expect(keys.every((k) => k.startsWith(PREFIX))).toBe(true);
    expect(lists()).toHaveLength(3);
    expect(lists()[0]!.url.searchParams.get("prefix")).toBe(PREFIX);
    expect(lists()[1]!.url.searchParams.get("continuation-token")).toBe("1000");
  });

  it("throws when a page can't be read", async () => {
    listStatus = 500;
    await expect(listObjectKeys(PREFIX)).rejects.toThrow(/status 500/);
  });
});

describe("deleteObjectsUnderPrefix", () => {
  it("deletes everything under the folder, and nothing outside it", async () => {
    bucket = [`${PREFIX}a.png`, `${PREFIX}b.webp`, `${PREFIX}c&d.jpg`, `feedback/other/z.png`, `avatars/${USER}/face.webp`];
    expect(await deleteObjectsUnderPrefix(PREFIX)).toBe(3);
    expect(deletedKeys().sort()).toEqual([`${PREFIX}a.png`, `${PREFIX}b.webp`, `${PREFIX}c&amp;d.jpg`].sort());
  });

  it("does nothing for an empty folder", async () => {
    bucket = [`feedback/other/z.png`];
    expect(await deleteObjectsUnderPrefix(PREFIX)).toBe(0);
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  it("refuses a prefix that could reach past one folder — never the whole bucket", async () => {
    bucket = ["feedback/x/1.png", "avatars/y/2.png"];
    for (const bad of ["", "/", "feedback", "feedback/../", "../x/", "feedback/*", "feedback/x"]) {
      expect(await deleteObjectsUnderPrefix(bad)).toBe(0);
    }
    expect(calls).toHaveLength(0);
  });

  it("never throws when listing fails, and is a no-op without R2", async () => {
    listStatus = 503;
    await expect(deleteObjectsUnderPrefix(PREFIX)).resolves.toBe(0);
    for (const key of Object.keys(ENV)) delete process.env[key as keyof typeof ENV];
    calls = [];
    await expect(deleteObjectsUnderPrefix(PREFIX)).resolves.toBe(0);
    expect(calls).toHaveLength(0);
  });
});
