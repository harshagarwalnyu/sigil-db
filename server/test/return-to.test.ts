import { describe, expect, it } from "vitest";
import { signInPath, validateReturnTo } from "../../client/src/returnTo";

describe("returnTo", () => {
  it("preserves the path, query and fragment through the sign-in URL", () => {
    const location = { pathname: "/registrar/ledger", search: "?q=CS-UY+1114", hash: "#results" };
    const query = new URL(signInPath(location), "https://sigil.invalid").searchParams;
    expect(validateReturnTo(query.get("returnTo"))).toBe("/registrar/ledger?q=CS-UY+1114#results");
    expect(validateReturnTo("/")).toBe("/");
  });

  it.each([null, "", "ledger", "https://sigil.invalid/ledger", "//example.com", "///example.com",
    "/\\example.com", "/\texample.com", "/\t/example.com", "/\n/example.com",
    " /ledger", "/x/..//example.com", "/%2e%2e//example.com"])("rejects %j", (value) => {
    expect(validateReturnTo(value)).toBeNull();
  });
});
