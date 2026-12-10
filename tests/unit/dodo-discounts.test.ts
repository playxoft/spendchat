import { afterEach, describe, expect, it, vi } from "vitest";
import type { BillingConfig } from "@/lib/billing-config";
import { createDiscount, deleteDiscount, getDiscount, listDiscounts } from "@/lib/dodo";

/** The discount-code calls to the payment provider, over a stubbed `fetch`. */

const config: BillingConfig = {
  apiKey: "test_key",
  webhookKey: "whsec_x",
  liveMode: false,
  brandId: null,
  baseUrl: "https://test.dodopayments.com",
  products: {
    plus_monthly: "a",
    plus_quarterly: "b",
    plus_yearly: "c",
    pro_monthly: "d",
    pro_quarterly: "e",
    pro_yearly: "f",
    topup: "g",
  },
};

function answer(status: number, body: unknown) {
  return vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("discount codes at the provider", () => {
  it("creates one with POST /discounts and the body as given", async () => {
    const fetchMock = answer(200, { discount_id: "dsc_1", code: "X" });
    vi.stubGlobal("fetch", fetchMock);
    const body = {
      type: "percentage" as const,
      amount: 10000,
      restricted_to: ["a"],
      subscription_cycles: 1,
      usage_limit: null,
      expires_at: null,
      metadata: { app: "spendchat" },
    };
    expect(await createDiscount(config, body)).toEqual({ discount_id: "dsc_1", code: "X" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://test.dodopayments.com/discounts");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(body);
  });

  it("lists a page of 100, and an answer without items is an empty page", async () => {
    const fetchMock = answer(200, { items: [{ discount_id: "dsc_1" }] });
    vi.stubGlobal("fetch", fetchMock);
    expect(await listDiscounts(config, 2)).toEqual([{ discount_id: "dsc_1" }]);
    const [url] = fetchMock.mock.calls[0] as unknown as [URL];
    expect(url.searchParams.get("page_size")).toBe("100");
    expect(url.searchParams.get("page_number")).toBe("2");

    vi.stubGlobal("fetch", answer(200, {}));
    expect(await listDiscounts(config, 0)).toEqual([]);
  });

  it("reads and deletes one by id, escaped into the path", async () => {
    const fetchMock = answer(200, { discount_id: "dsc/1" });
    vi.stubGlobal("fetch", fetchMock);
    await getDiscount(config, "dsc/1");
    expect(String((fetchMock.mock.calls[0] as unknown as [URL])[0])).toBe("https://test.dodopayments.com/discounts/dsc%2F1");

    const del = answer(204, undefined);
    vi.stubGlobal("fetch", del);
    await expect(deleteDiscount(config, "dsc_1")).resolves.toBeUndefined();
    expect((del.mock.calls[0] as unknown as [URL, RequestInit])[1].method).toBe("DELETE");
  });

  it("turns a refusal into a 409 the admin page can show", async () => {
    vi.stubGlobal("fetch", answer(422, { code: "INVALID", message: "code taken" }));
    await expect(createDiscount(config, {} as never)).rejects.toMatchObject({
      status: 409,
      code: "billing_provider_refused",
    });
  });
});
