import { describe, expect, it } from "vitest";
import { STUDENT_DISCOUNT, studentDiscountCycles, studentOffer, studentQuote } from "@/lib/pricing";

/** The owner's decision (2026-12-29): one flat 40%, announced everywhere, for one year on any period. */
describe("student discount", () => {
  it("is 40% off, with no end date", () => {
    expect(STUDENT_DISCOUNT).toBe(0.4);
    expect(studentOffer()).toBe("40% off");
  });

  it("lasts one year whatever the period", () => {
    expect(studentDiscountCycles("monthly")).toBe(12);
    expect(studentDiscountCycles("quarterly")).toBe(4);
    expect(studentDiscountCycles("yearly")).toBe(1);
  });

  it("prices a period at 60% of the full price and adds up the year's saving", () => {
    const q = studentQuote("plus", "monthly", "USD");
    expect(q.student).toBeCloseTo(q.full * 0.6, 2);
    expect(q.savedOverYear).toBeCloseTo((q.full - q.student) * 12, 2);
  });
});
