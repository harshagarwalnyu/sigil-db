import { describe, expect, it } from "vitest";
import { csvCell } from "../../client/src/csv";

describe("CSV export cells", () => {
  it.each(["=", "+", "-", "@", "\t", "\r", "＝", "＋", "－", "＠"])("escapes a cell starting with %j", (prefix) => {
    expect(csvCell(prefix + "1+2")).toBe("\"'" + prefix + "1+2\"");
  });

  it("quotes CSV delimiters and leaves ordinary data intact", () => {
    expect(csvCell('Haddad, "Omar"')).toBe('"Haddad, ""Omar"""');
    expect(csvCell("A-")).toBe('"A-"');
    expect(csvCell(null)).toBe('""');
  });
});
