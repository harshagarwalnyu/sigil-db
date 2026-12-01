// Unit tests for the browser CSV parser used by the instructor grade import.
import { describe, expect, it } from "vitest";
import { gradeCsvTemplate, MAX_ROWS, parseGradeCsv } from "../../client/src/pages/GradeCsvImport";

const roster = [
  { student_id: 1, netid: "oh0001", first_name: "Omar", last_name: "Haddad", entry_state: "Missing" as const },
  { student_id: 2, netid: "lk0002", first_name: "Lina", last_name: "Khan", entry_state: "Submitted" as const },
];

describe("parseGradeCsv", () => {
  it("uses exact NetIDs and rejects ambiguous spellings", () => {
    const open = ["Ada", "ada", "Bob"].map((netid, i) => ({ ...roster[0]!, netid, student_id: i + 1 }));
    expect(parseGradeCsv("netid,letter_grade\nAda,A\nada,B\nBOB,C", open)).toEqual({
      grades: [{ student_id: 1, letter_grade: "A" }, { student_id: 2, letter_grade: "B" }, { student_id: 3, letter_grade: "C" }],
      errors: [],
    });
    expect(parseGradeCsv("netid,letter_grade\nADA,A", open)).toMatchObject({
      grades: [], errors: [expect.stringContaining("More than one student")],
    });
  });

  it("round-trips CSV delimiters, newlines, quotes and spreadsheet formula prefixes in NetIDs", () => {
    const open = ['smith,j', 'a"b', 'a\nb', '=test', '~%3Dtest', '\tname'].map((netid, i) => ({
      ...roster[0]!, student_id: i + 10, netid,
    }));
    const template = gradeCsvTemplate(open);
    expect(template).toContain('"smith,j",,');
    expect(template).toContain('"a""b",,');
    expect(template).toContain('"a\nb",,');
    expect(template).not.toContain('"=test"');
    expect(parseGradeCsv(template.replaceAll('",,\r\n', '",A,\r\n'), open)).toEqual({
      grades: open.map(({ student_id }) => ({ student_id, letter_grade: "A" })),
      errors: [],
    });
  });

  it("reads quoted cells and a byte order mark", () => {
    expect(parseGradeCsv('﻿netid,letter_grade\r\n"oh0001","A-"\r\n', roster)).toEqual({
      grades: [{ student_id: 1, letter_grade: "A-" }],
      errors: [],
    });
  });

  it("refuses malformed quotes instead of changing the grade", () => {
    for (const bad of ['oh0001,A"-', 'oh0001,"A-', 'oh0001,"A"-', 'oh0001,A""']) {
      const r = parseGradeCsv(`netid,letter_grade\n${bad}`, roster);
      expect(r.grades).toEqual([]);
      expect(r.errors[0]).toMatch(/Row 2: the quotes/);
    }
  });

  it("gives the row number from the file, blank lines included", () => {
    expect(parseGradeCsv("netid,letter_grade\n\noh0001,Z", roster).errors).toEqual(['Row 3: "Z" is not a letter grade (A to F).']);
  });

  it("refuses submitted students, unknown NetIDs and duplicates", () => {
    const r = parseGradeCsv("netid,letter_grade\nlk0002,B\nzz9999,B\noh0001,B\noh0001,C", roster);
    expect(r.errors).toHaveLength(3);
    expect(r.grades).toEqual([{ student_id: 1, letter_grade: "B" }]);
  });

  it("refuses repeated headers and rows with the wrong number of cells", () => {
    expect(parseGradeCsv("netid,letter_grade,letter_grade\noh0001,A,B", roster).errors[0]).toMatch(/one time only/);
    const r = parseGradeCsv("netid,letter_grade\noh0001,A,B", roster);
    expect(r.grades).toEqual([]);
    expect(r.errors[0]).toMatch(/Row 2: has 3 cells/);
  });

  it("refuses more rows than the drafts API accepts", () => {
    const rows = Array.from({ length: MAX_ROWS + 1 }, () => "oh0001,A").join("\n");
    expect(parseGradeCsv(`netid,letter_grade\n${rows}`, roster).errors[0]).toMatch(/limit is 500/);
  });

  it("skips blank letter_grade cells so partial templates work and supports reversed headers", () => {
    expect(parseGradeCsv("letter_grade,netid\n,lk0002\nB+,oh0001\n", roster)).toEqual({
      grades: [{ student_id: 1, letter_grade: "B+" }],
      errors: [],
    });
    expect(parseGradeCsv("netid,letter_grade\noh0001,\n", roster)).toEqual({
      grades: [],
      errors: [],
    });
  });

  it("refuses duplicate rows even when one has a blank grade", () => {
    const r = parseGradeCsv("netid,letter_grade\noh0001,\noh0001,A", roster);
    expect(r.errors[0]).toMatch(/more than one time/);
  });
});
