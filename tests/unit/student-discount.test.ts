import { describe, expect, it } from "vitest";
import {
  STUDENT_DISCOUNT_CHANGES_AT,
  studentDiscount,
  studentDiscountCycles,
  studentOffer,
} from "@/lib/pricing";

/** The owner's decision (2026-12-26): 40% from 1 January 2027, midnight UTC, and one year of it on any period. */
describe("student discount", () => {
  it("moves from 60% to 40% at midnight UTC on 1 January 2027", () => {
    expect(STUDENT_DISCOUNT_CHANGES_AT.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(studentDiscount(new Date("2026-12-31T23:59:59.999Z"))).toBe(0.6);
    expect(studentDiscount(new Date("2027-01-01T00:00:00.000Z"))).toBe(0.4);
    expect(studentDiscount(new Date("2028-06-01T00:00:00Z"))).toBe(0.4);
  });

  it("lasts one year whatever the period", () => {
    expect(studentDiscountCycles("monthly")).toBe(12);
    expect(studentDiscountCycles("quarterly")).toBe(4);
    expect(studentDiscountCycles("yearly")).toBe(1);
  });

  it("reads truthfully on either side of the change", () => {
    expect(studentOffer(new Date("2026-12-26T00:00:00Z"))).toBe("60% off until 31 December 2026, then 40%");
    expect(studentOffer(new Date("2027-01-02T00:00:00Z"))).toBe("40% off");
  });
});
