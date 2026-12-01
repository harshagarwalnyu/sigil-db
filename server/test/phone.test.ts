// Unit tests for the one stored form of a phone number (server/src/phone.ts).
import { describe, expect, it } from "vitest";
import { isStoredPhone, normalizePhone } from "../src/phone";

describe("normalizePhone", () => {
  it("gives every written form of a North American number the same value", () => {
    for (const v of ["917-555-0123", "9175550123", "(917) 555-0123", "917.555.0123", "+1 917 555 0123", "1-917-555-0123", " 917 555 0123 "]) {
      expect(normalizePhone(v), v).toBe("+19175550123");
    }
  });

  it("keeps the country code of international numbers", () => {
    expect(normalizePhone("+971 4 555 0123")).toBe("+97145550123");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
  });

  it("keeps other numbers without + as digits only", () => {
    expect(normalizePhone("555-0123")).toBe("5550123");
    expect(normalizePhone("04 555 0123")).toBe("045550123");
    // A French mobile has 10 digits but is not North American (area codes start with 2-9).
    expect(normalizePhone("06 12 34 56 78")).toBe("0612345678");
    expect(normalizePhone("917-155-0123")).toBe("9171550123");
  });

  it("accepts only the stored form in the database rule", () => {
    expect(isStoredPhone("+19175550123")).toBe(true);
    expect(isStoredPhone("0612345678")).toBe(true);
    for (const v of ["9175550123", "19175550123", "917-555-0123", "+1234567890123456"]) expect(isStoredPhone(v), v).toBe(false);
  });

  it("matches the old seed format, so old rows compare equal", () => {
    expect(normalizePhone("617-555-0101")).toBe("+16175550101");
  });

  it("refuses text, too few or too many digits, and results over 15 characters", () => {
    for (const v of ["", "call me", "1-----2", "123456", "+1234567890123456", "+123456789012345", "12-34", "++19175550123"]) {
      expect(normalizePhone(v), v).toBeNull();
    }
    expect(normalizePhone("+12345678901234")).toBe("+12345678901234");
  });
});
