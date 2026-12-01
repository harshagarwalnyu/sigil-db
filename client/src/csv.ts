// Client-side CSV utilities for roster grade import/template export and safe cell quoting.

export interface RosterCsvTarget {
  student_id: number;
  netid: string | null;
  first_name: string;
  last_name: string;
  entry_state: "Submitted" | "Draft" | "Missing";
}

export interface CsvParseResult {
  updates: Record<number, string>;
  matched: number;
  skippedSubmitted: number;
  errors: string[];
}

function escapeCsvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  // Prevent formula injection when opened in Excel/Sheets.
  if (/^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

// Split a single CSV line handling quoted cells and escaped double quotes.
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

// Exports the unsubmitted (or full) roster as a clean template ready for grade entry.
export function buildRosterCsvTemplate(
  roster: (RosterCsvTarget & { draft_grade: string | null; submitted_grade: string | null })[],
): string {
  const header = "student_id,netid,student_name,letter_grade";
  const rows = roster.map((s) =>
    [
      s.student_id,
      s.netid ?? "",
      `${s.last_name}, ${s.first_name}`,
      s.submitted_grade ?? s.draft_grade ?? "",
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  return [header, ...rows].join("\r\n");
}

// Parses a CSV containing either student_id or netid plus letter_grade, matching against open roster rows.
export function parseGradesCsv(
  text: string,
  roster: RosterCsvTarget[],
  validLetters: readonly string[],
): CsvParseResult {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return { updates: {}, matched: 0, skippedSubmitted: 0, errors: ["The CSV file is empty."] };
  }

  const allowed = new Set(validLetters);
  const byId = new Map(roster.map((s) => [String(s.student_id), s]));
  const byNetid = new Map(roster.filter((s) => s.netid).map((s) => [s.netid!.toLowerCase(), s]));

  const first = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, "_"));
  let idIdx = first.findIndex((h) => h === "student_id" || h === "id");
  let netidIdx = first.findIndex((h) => h === "netid" || h === "net_id");
  let gradeIdx = first.findIndex((h) => h === "letter_grade" || h === "grade");
  const hasHeader = idIdx !== -1 || netidIdx !== -1 || gradeIdx !== -1;

  if (!hasHeader) {
    // Allow headerless 2-column CSV: "<student_id or netid>,<letter_grade>"
    if (first.length >= 2) {
      idIdx = 0;
      netidIdx = 0;
      gradeIdx = first.length - 1;
    } else {
      return {
        updates: {},
        matched: 0,
        skippedSubmitted: 0,
        errors: ["Expected columns like student_id (or netid) and letter_grade."],
      };
    }
  } else if (gradeIdx === -1 || (idIdx === -1 && netidIdx === -1)) {
    return {
      updates: {},
      matched: 0,
      skippedSubmitted: 0,
      errors: ["CSV header must include letter_grade and either student_id or netid."],
    };
  }

  const start = hasHeader ? 1 : 0;
  const updates: Record<number, string> = {};
  const errors: string[] = [];
  let matched = 0;
  let skippedSubmitted = 0;

  for (let i = start; i < lines.length; i++) {
    const row = splitCsvLine(lines[i]);
    const rowNum = i + 1;
    const rawGrade = (row[gradeIdx] ?? "").trim().toUpperCase();
    if (!rawGrade) continue; // Blank grade cells stay untouched.

    const rawId = idIdx !== -1 ? (row[idIdx] ?? "").trim() : "";
    const rawNetid = netidIdx !== -1 ? (row[netidIdx] ?? "").trim().toLowerCase() : "";
    const student = (rawId && byId.get(rawId)) || (rawNetid && byNetid.get(rawNetid)) || undefined;

    if (!student) {
      errors.push(`Row ${rowNum}: student "${rawId || rawNetid || "?"}" is not on this roster.`);
      continue;
    }
    if (!allowed.has(rawGrade)) {
      errors.push(`Row ${rowNum} (${student.first_name} ${student.last_name}): "${rawGrade}" is not a valid letter grade.`);
      continue;
    }
    if (student.entry_state === "Submitted") {
      skippedSubmitted++;
      continue;
    }
    updates[student.student_id] = rawGrade;
    matched++;
  }

  if (matched === 0 && skippedSubmitted === 0 && errors.length === 0) {
    errors.push("No letter grades found in the CSV.");
  }

  return { updates, matched, skippedSubmitted, errors };
}
