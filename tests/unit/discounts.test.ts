import { describe, expect, it } from "vitest";
import { BILLING_APP, type DodoProducts } from "@/lib/billing-catalog";
import { describeSkus, discountRequest, endOfDay, isOurDiscount, parseDiscount } from "@/lib/discounts";

const PRODUCTS: DodoProducts = {
  plus_monthly: "pdt_plus_m",
  plus_quarterly: "pdt_plus_q",
  plus_yearly: "pdt_plus_y",
  pro_monthly: "pdt_pro_m",
  pro_quarterly: "pdt_pro_q",
  pro_yearly: "pdt_pro_y",
  topup: "pdt_topup",
};

describe("endOfDay", () => {
  it("is the first instant of the next UTC day, across month and year ends", () => {
    expect(endOfDay("2026-11-30").toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(endOfDay("2026-12-31").toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("discountRequest", () => {
  it("is a percentage in basis points, restricted to each plan × period product, marked as ours", () => {
    const body = discountRequest(
      {
        code: "LAUNCH100",
        name: "Launch week",
        percent: 100,
        cycles: 3,
        plans: ["plus", "pro"],
        periods: ["monthly"],
        usageLimit: 50,
        lastDay: "2026-12-31",
      },
      PRODUCTS,
      "admin-1",
    );
    expect(body).toEqual({
      type: "percentage",
      amount: 10000,
      code: "LAUNCH100",
      name: "Launch week",
      restricted_to: ["pdt_plus_m", "pdt_pro_m"],
      subscription_cycles: 3,
      usage_limit: 50,
      expires_at: "2027-01-01T00:00:00.000Z",
      metadata: { app: BILLING_APP, created_by: "admin-1" },
    });
  });

  it("keeps a student code through a plan change only when asked (the provider drops it by default)", () => {
    const base = { code: null, name: "Student", percent: 40, cycles: 4, plans: ["plus", "pro"] as const, periods: ["quarterly"] as const, usageLimit: 1, lastDay: null };
    const student = discountRequest({ ...base, plans: [...base.plans], periods: [...base.periods], preserveOnPlanChange: true }, PRODUCTS, "admin-1");
    expect(student.preserve_on_plan_change).toBe(true);
    expect(student.restricted_to).toEqual(["pdt_plus_q", "pdt_pro_q"]);
    const other = discountRequest({ ...base, plans: [...base.plans], periods: [...base.periods] }, PRODUCTS, "admin-1");
    expect(other).not.toHaveProperty("preserve_on_plan_change");
  });

  it("leaves the code (the provider makes one), name and end out when not given", () => {
    const body = discountRequest(
      { code: null, name: null, percent: 25, cycles: null, plans: ["pro"], periods: ["monthly", "yearly"], usageLimit: null, lastDay: null },
      PRODUCTS,
      "admin-1",
    );
    expect(body).not.toHaveProperty("code");
    expect(body).not.toHaveProperty("name");
    expect(body).toMatchObject({
      amount: 2500,
      restricted_to: ["pdt_pro_m", "pdt_pro_y"],
      subscription_cycles: null,
      usage_limit: null,
      expires_at: null,
    });
  });
});

describe("parseDiscount", () => {
  const raw = {
    discount_id: "dsc_1",
    code: "LAUNCH100",
    name: "Launch",
    type: "percentage",
    amount: 10000,
    subscription_cycles: 3,
    times_used: 4,
    usage_limit: 50,
    expires_at: "2027-01-01T00:00:00Z",
    created_at: "2026-11-11T00:00:00Z",
    restricted_to: ["pdt_plus_m", "pdt_topup", "pdt_someone_else"],
    metadata: { app: BILLING_APP },
  };

  it("reads what the list shows, keeping only our plan products", () => {
    expect(parseDiscount(raw, PRODUCTS)).toEqual({
      id: "dsc_1",
      code: "LAUNCH100",
      name: "Launch",
      percent: 100,
      cycles: 3,
      used: 4,
      usageLimit: 50,
      expiresAt: "2027-01-01T00:00:00Z",
      createdAt: "2026-11-11T00:00:00Z",
      skus: ["plus_monthly"],
    });
  });

  it("copes with a flat code and missing optional fields", () => {
    expect(
      parseDiscount({ discount_id: "dsc_2", code: "FLAT", type: "flat", amount: 500, times_used: "x" }, PRODUCTS),
    ).toEqual({
      id: "dsc_2",
      code: "FLAT",
      name: null,
      percent: 0,
      cycles: null,
      used: 0,
      usageLimit: null,
      expiresAt: null,
      createdAt: null,
      skus: [],
    });
  });

  it("is null for something that isn't a discount", () => {
    expect(parseDiscount(null, PRODUCTS)).toBeNull();
    expect(parseDiscount("dsc", PRODUCTS)).toBeNull();
    expect(parseDiscount({ discount_id: "dsc_3", code: "X" }, PRODUCTS)).toBeNull();
  });
});

describe("isOurDiscount", () => {
  it("is ours by our app mark, or by being restricted to our products only", () => {
    expect(isOurDiscount({ metadata: { app: BILLING_APP }, restricted_to: [] }, PRODUCTS)).toBe(true);
    expect(isOurDiscount({ metadata: {}, restricted_to: ["pdt_pro_y", "pdt_topup"] }, PRODUCTS)).toBe(true);
  });

  it("isn't another brand's — unrestricted, or touching any product of theirs", () => {
    expect(isOurDiscount({ metadata: { app: "other" }, restricted_to: [] }, PRODUCTS)).toBe(false);
    expect(isOurDiscount({ restricted_to: ["pdt_pro_y", "pdt_theirs"] }, PRODUCTS)).toBe(false);
    expect(isOurDiscount({ metadata: null, restricted_to: "pdt_pro_y" }, PRODUCTS)).toBe(false);
    expect(isOurDiscount(null, PRODUCTS)).toBe(false);
    expect(isOurDiscount("x", PRODUCTS)).toBe(false);
  });
});

describe("describeSkus", () => {
  it("names plan products in words and skips anything else", () => {
    expect(describeSkus(["plus_monthly", "pro_yearly", "topup"])).toBe("Plus monthly, Pro yearly");
    expect(describeSkus([])).toBe("");
  });
});
