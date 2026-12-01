import { csvCell, templateNetid } from "../csv";
// Screen 7 add-on: import draft grades from a CSV file (columns: netid, letter_grade).
// The browser reads the file; the rows go to the same drafts API as the grade form,
// so the server checks enrollment, the deadline and each letter grade again.
import { useRef, useState, type ChangeEvent } from "react";
import { api } from "../api";
import { ErrorBanner } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { useAction, LETTERS } from "../components/useAction";

interface RosterRow {
  student_id: number;
  netid: string | null;
  first_name: string;
  last_name: string;
  entry_state: "Submitted" | "Draft" | "Missing";
}

interface Props {
  courseId: string;
  courseCode: string;
  roster: RosterRow[];
  disabled: boolean;
  unsavedEdits: boolean;
  onStart: () => void;
  onAbort: () => void;
  onImported: () => void;
}

const MAX_BYTES = 100_000;
// Same limit as the drafts API (RosterBody in server/src/routes/instructor.ts).
export const MAX_ROWS = 500;

// Splits one CSV line (RFC 4180). A quote may only open a cell, "" is a quote inside a
// quoted cell, and only a comma may follow a closing quote. Returns null for a malformed line.
function splitCsvLine(line: string): string[] | null {
  const cells: string[] = [];
  let i = 0;
  for (;;) {
    while (line[i] === " " || line[i] === "\t") i++;
    let cell = "";
    if (line[i] === '"') {
      i++;
      for (;;) {
        if (i >= line.length) return null; // no closing quote
        if (line[i] === '"') {
          if (line[i + 1] === '"') {
            cell += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        cell += line[i++];
      }
      while (line[i] === " " || line[i] === "\t") i++;
      if (i < line.length && line[i] !== ",") return null; // text after the closing quote
    } else {
      while (i < line.length && line[i] !== ",") {
        if (line[i] === '"') return null; // quote inside an unquoted cell
        cell += line[i++];
      }
    }
    cells.push(cell.trim());
    if (i >= line.length) return cells;
    i++; // skip the comma
  }
}

function csvRows(text: string): { line: string; row: number }[] {
  const rows: { line: string; row: number }[] = [];
  let start = 0, row = 1, startRow = 1;
  let quoted = false, atCellStart = true;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') {
      i++;
    } else if (char === '"' && (quoted || atCellStart)) {
      quoted = !quoted;
      atCellStart = false;
    } else if (char === "\r" || char === "\n") {
      const end = i;
      if (char === "\r" && text[i + 1] === "\n") i++;
      row++;
      if (!quoted) {
        rows.push({ line: text.slice(start, end), row: startRow });
        start = i + 1;
        startRow = row;
        atCellStart = true;
      }
    } else if (!quoted && char === ",") {
      atCellStart = true;
    } else if (char !== " " && char !== "\t") {
      atCellStart = false;
    }
  }
  rows.push({ line: text.slice(start), row: startRow });
  return rows.filter(({ line }) => line.trim() !== "");
}

export function gradeCsvTemplate(roster: Props["roster"]): string {
  const rows = roster.filter((s) => s.netid && s.entry_state !== "Submitted")
    .map((s) => csvCell(templateNetid(s.netid!)) + ",,");
  return ["netid,letter_grade,sigil_netid_encoding", ...rows].join("\r\n") + "\r\n";
}

export function parseGradeCsv(text: string, roster: RosterRow[]) {
  // Keep each line's number in the file, so error messages point to the correct row.
  const lines = csvRows(text.replace(/^\uFEFF/, ""));
  const errors: string[] = [];
  const grades: { student_id: number; letter_grade: string }[] = [];
  if (lines.length === 0) return { grades, errors: ["The file is empty."] };
  const headerCells = splitCsvLine(lines[0]!.line);
  if (!headerCells) return { grades, errors: [`Row ${lines[0]!.row}: the quotes in this row are not correct.`] };
  const header = headerCells.map((h) => h.toLowerCase());
  const netidCol = header.indexOf("netid");
  const gradeCol = header.indexOf("letter_grade");
  if (netidCol < 0 || gradeCol < 0) return { grades, errors: ['The first row must have the columns "netid" and "letter_grade".'] };
  if (header.lastIndexOf("netid") !== netidCol || header.lastIndexOf("letter_grade") !== gradeCol)
    return { grades, errors: ['The first row must have the columns "netid" and "letter_grade" one time only.'] };
  if (lines.length - 1 > MAX_ROWS) return { grades, errors: [`The file has ${lines.length - 1} grade rows. The limit is ${MAX_ROWS}.`] };
  const exact = new Map<string, RosterRow>();
  const folded = new Map<string, RosterRow | null>();
  for (const student of roster) {
    if (!student.netid) continue;
    exact.set(student.netid, student);
    const key = student.netid.toLowerCase();
    folded.set(key, folded.has(key) ? null : student);
  }
  const seen = new Set<number>();
  lines.slice(1).forEach(({ line, row }) => {
    const cells = splitCsvLine(line);
    if (!cells) return errors.push(`Row ${row}: the quotes in this row are not correct.`);
    // A row with more or fewer cells than the header could put a grade in the wrong column.
    if (cells.length !== header.length) return errors.push(`Row ${row}: has ${cells.length} cells, but the first row has ${header.length}.`);
    let value = cells[netidCol] ?? "";
    if (header.includes("sigil_netid_encoding") && value.startsWith("~")) {
      try {
        value = decodeURIComponent(value.slice(1));
      } catch {
        errors.push("Row " + row + ": the NetID encoding is not correct.");
        return;
      }
    }
    const netid = value;
    const letter = (cells[gradeCol] ?? "").toUpperCase();
    const student = exact.get(netid) ?? folded.get(netid.toLowerCase());
    if (student === null) return errors.push(`Row ${row}: More than one student has this NetID. Enter the NetID as shown on the roster.`);
    if (!student) return errors.push(`Row ${row}: NetID "${cells[netidCol] ?? ""}" is not on this roster.`);
    if (seen.has(student.student_id)) return errors.push(`Row ${row}: ${netid} is in the file more than one time.`);
    // Template downloads emit empty letter_grade cells for open students; skip blanks so partial CSVs work.
    if (letter === "") {
      seen.add(student.student_id);
      return;
    }
    if (student.entry_state === "Submitted") return errors.push(`Row ${row}: ${netid} already has a final grade.`);
    if (!(LETTERS as readonly string[]).includes(letter)) return errors.push(`Row ${row}: "${cells[gradeCol] ?? ""}" is not a letter grade (A to F).`);
    seen.add(student.student_id);
    grades.push({ student_id: student.student_id, letter_grade: letter });
  });
  return { grades, errors };
}

export function GradeCsvImport({ courseId, courseCode, roster, disabled, unsavedEdits, onStart, onAbort, onImported }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [rowErrors, setRowErrors] = useState<string[]>([]);
  const action = useAction();

  // A CSV template with every student who can still get a grade.
  function downloadTemplate() {
    const blob = new Blob([gradeCsvTemplate(roster)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${courseCode.replace(/[^\w-]+/g, "_")}-grades-template.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // let the same file be selected again
    setRowErrors([]);
    action.clear();
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setRowErrors(["The file is too large. The limit is 100 KB."]);
      return;
    }
    onStart(); // locks the grade form until the roster reloads
    let text: string;
    try {
      text = await file.text();
    } catch {
      onAbort();
      setRowErrors(["The browser could not read the file. Select the file again."]);
      return;
    }
    const { grades, errors } = parseGradeCsv(text, roster);
    if (errors.length > 0 || grades.length === 0) {
      onAbort();
      setRowErrors(errors.length > 0 ? errors : ["The file has no grade rows."]);
      return;
    }
    const ok = await action.run(
      () => api(`/instructor/courses/${encodeURIComponent(courseId)}/drafts`, { method: "PUT", body: { grades } }),
      `Imported ${grades.length} draft ${grades.length === 1 ? "grade" : "grades"}. Students cannot see drafts.`,
    );
    if (ok) onImported();
    else onAbort();
  }

  return (
    <section className="section" aria-labelledby="csv-import-heading">
      <h2 id="csv-import-heading">Import grades from a CSV file</h2>
      <p className="muted small">
        Use the columns netid and letter_grade. Leave letter_grade empty to skip a student. The grades are saved as drafts. Do a check of the drafts, then submit them.
      </p>
      <div className="row">
        <button type="button" className="btn-secondary" onClick={downloadTemplate}>
          Download CSV template
        </button>
        <button type="button" onClick={() => fileRef.current?.click()} disabled={disabled || unsavedEdits || action.busy}>
          {action.busy ? "Importing…" : "Import CSV file"}
        </button>
        <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={onFile} aria-label="CSV file with grades" />
      </div>
      {roster.filter((s) => s.netid && s.entry_state !== "Submitted").length > MAX_ROWS && (
        <p className="muted small">The template has more than {MAX_ROWS} rows. Split it into files of {MAX_ROWS} rows or fewer before you import.</p>
      )}
      {unsavedEdits && <p className="muted small">Save or undo the grade changes above before you import a file.</p>}
      {rowErrors.length > 0 && (
        <StatusBanner kind="error">
          No grades were imported. Correct these rows and try again:
          <ul>
            {rowErrors.slice(0, 10).map((m) => (
              <li key={m}>{m}</li>
            ))}
            {rowErrors.length > 10 && <li>{rowErrors.length - 10} more errors.</li>}
          </ul>
        </StatusBanner>
      )}
      {action.error && <ErrorBanner error={action.error} />}
      {action.done && <StatusBanner kind="success">{action.done}</StatusBanner>}
    </section>
  );
}
