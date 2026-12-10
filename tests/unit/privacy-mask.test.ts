import { describe, expect, it } from "vitest";
import { maskEmail, shortId } from "@/lib/privacy-mask";

describe("maskEmail", () => {
  it("keeps only the first letter of the local part and the host, and the TLD", () => {
    expect(maskEmail("rnithin@gmail.com")).toBe("r•••@g•••.com");
    expect(maskEmail("a@b.co.uk")).toBe("a•••@b•••.uk");
  });
  it("never echoes a malformed or missing address", () => {
    expect(maskEmail(null)).toBe("—");
    expect(maskEmail("nope")).toBe("•••");
    expect(maskEmail("@x.com")).toBe("•••");
    expect(maskEmail("x@")).toBe("•••");
  });
});

describe("shortId", () => {
  it("shortens a uuid", () => {
    expect(shortId("0195f3a2-1111-7000-8000-000000000000")).toBe("0195f3a2…");
  });
});
