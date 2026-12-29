import { beforeEach, describe, expect, it, vi } from "vitest";

let requestHeaders = new Headers();
vi.mock("next/headers", () => ({
  headers: async () => requestHeaders,
}));

import { checkoutCurrency } from "@/lib/checkout";
import { pricingCountry } from "@/lib/pricing-country";

beforeEach(() => {
  requestHeaders = new Headers();
});

/**
 * /pricing and the /student price table show the currency checkout will charge
 * in: Cloudflare's country, never the browser's language (outside local dev).
 */
describe("pricingCountry", () => {
  it.each([
    ["IN", "INR"],
    ["GB", "GBP"],
    ["DE", "EUR"],
    ["AU", "AUD"],
    ["JP", "JPY"],
    ["US", "USD"],
    ["BR", "USD"],
  ])("prices a visitor from %s in %s", async (country, currency) => {
    requestHeaders = new Headers({ "cf-ipcountry": country, "accept-language": "en-IN" });
    expect(checkoutCurrency(undefined, await pricingCountry())).toBe(currency);
  });

  it("ignores the browser's language outside local development", async () => {
    requestHeaders = new Headers({ "accept-language": "en-GB" });
    expect(await pricingCountry()).toBeNull();
    expect(checkoutCurrency(undefined, await pricingCountry())).toBe("USD");
  });
});
