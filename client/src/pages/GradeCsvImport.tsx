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
  onImported: () => void;
}

const MAX_BYTES = 100_000;

// Splits one CSV line. Supports quoted cells with "" for a quote inside.
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      cells.push(cell);
      cell = "";
    } else cell += ch;
  }
  cells.push(cell);
  return cells.map((c) => c.trim());
}

export function parseGradeCsv(text: string, roster: RosterRow[]) {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  const errors: string[] = [];
  const grades: { student_id: number; letter_grade: string }[] = [];
  if (lines.length === 0) return { grades, errors: ["The file is empty."] };
  const header = splitCsvLine(lines[0]!).map((h) => h.toLowerCase());
  const netidCol = header.indexOf("netid");
  const gradeCol = header.indexOf("letter_grade");
  if (netidCol < 0 || gradeCol < 0) return { grades, errors: ['The first row must have the columns "netid" and "letter_grade".'] };
  const byNetid = new Map(roster.filter((s) => s.netid).map((s) => [s.netid!.toLowerCase(), s]));
  const seen = new Set<number>();
  lines.slice(1).forEach((line, i) => {
    const row = i + 2;
    const cells = splitCsvLine(line);
    const netid = (cells[netidCol] ?? "").toLowerCase();
    const letter = (cells[gradeCol] ?? "").toUpperCase();
    const student = byNetid.get(netid);
    if (!student) return errors.push(`Row ${row}: NetID "${cells[netidCol] ?? ""}" is not on this roster.`);
    if (student.entry_state === "Submitted") return errors.push(`Row ${row}: ${netid} already has a final grade.`);
    if (!(LETTERS as readonly string[]).includes(letter)) return errors.push(`Row ${row}: "${cells[gradeCol] ?? ""}" is not a letter grade (A to F).`);
    if (seen.has(student.student_id)) return errors.push(`Row ${row}: ${netid} is in the file more than one time.`);
    seen.add(student.student_id);
    grades.push({ student_id: student.student_id, letter_grade: letter });
  });
  return { grades, errors };
}

export function GradeCsvImport({ courseId, courseCode, roster, disabled, onImported }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [rowErrors, setRowErrors] = useState<string[]>([]);
  const action = useAction();

  // A CSV template with every student who can still get a grade.
  function downloadTemplate() {
    const rows = roster.filter((s) => s.netid && s.entry_state !== "Submitted").map((s) => `${s.netid},`);
    const blob = new Blob([["netid,letter_grade", ...rows].join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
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
    const { grades, errors } = parseGradeCsv(await file.text(), roster);
    if (errors.length > 0) {
      setRowErrors(errors);
      return;
    }
    if (grades.length === 0) {
      setRowErrors(["The file has no grade rows."]);
      return;
    }
    if (
      await action.run(
        () => api(`/instructor/courses/${encodeURIComponent(courseId)}/drafts`, { method: "PUT", body: { grades } }),
        `Imported ${grades.length} draft ${grades.length === 1 ? "grade" : "grades"}. Students cannot see drafts.`,
      )
    )
      onImported();
  }

  return (
    <section className="section" aria-labelledby="csv-import-heading">
      <h2 id="csv-import-heading">Import grades from a CSV file</h2>
      <p className="muted small">
        Use the columns netid and letter_grade. The grades are saved as drafts. Do a check of the drafts, then submit them.
      </p>
      <div className="row">
        <button type="button" className="btn-secondary" onClick={downloadTemplate}>
          Download CSV template
        </button>
        <button type="button" onClick={() => fileRef.current?.click()} disabled={disabled || action.busy}>
          {action.busy ? "Importing…" : "Import CSV file"}
        </button>
        <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={onFile} aria-label="CSV file with grades" />
      </div>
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
