// Screen 12 (Mohammad's area): the full grade ledger with search, sorting and CSV export.
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { compareTerms, formatUtc } from "../format";
import { useApi } from "../useApi";

interface Row {
  grade_id: number;
  recorded_at: string;
  netid: string | null;
  student: string;
  course_code: string;
  term: string;
  letter_grade: string;
  supersedes_grade_id: number | null;
  change_reason: string | null;
  entry_type: "Original" | "Correction" | "Superseded";
  version_no: number | null;
  leaf_hash: string;
}

type SortKey = "recorded_at" | "student" | "course_code" | "term" | "grade_id";
const sortLabels: Record<SortKey, string> = {
  recorded_at: "Newest first",
  student: "Student",
  course_code: "Course",
  term: "Term (newest first)",
  grade_id: "Grade ID",
};

function toCsv(rows: Row[]): string {
  const cols: (keyof Row)[] = ["grade_id", "recorded_at", "netid", "student", "course_code", "term", "letter_grade", "entry_type", "supersedes_grade_id", "change_reason", "version_no", "leaf_hash"];
  // Quote every cell, and prefix anything a spreadsheet could read as a formula (OWASP CSV
  // injection: = + - @, tab, carriage return, and their full-width forms) with an apostrophe.
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n");
}

export function RegistrarLedger() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const [text, setText] = useState(q);
  const [sort, setSort] = useState<SortKey>("recorded_at");
  useEffect(() => setText(q), [q]);
  // Search after a short pause in typing, and keep it in the URL.
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (text.trim() !== q) setParams(text.trim() ? { q: text.trim() } : {}, { replace: true });
    }, 300);
    return () => window.clearTimeout(id);
  }, [text, q, setParams]);

  const { data, apiError, loading, reload } = useApi<{ rows: Row[] }>(`/registrar/ledger${q ? `?q=${encodeURIComponent(q)}` : ""}`);

  const rows = useMemo(() => {
    const list = [...(data?.rows ?? [])];
    const by: Record<SortKey, (a: Row, b: Row) => number> = {
      recorded_at: (a, b) => b.recorded_at.localeCompare(a.recorded_at) || b.grade_id - a.grade_id,
      student: (a, b) => a.student.localeCompare(b.student),
      course_code: (a, b) => a.course_code.localeCompare(b.course_code),
      term: (a, b) => compareTerms(b.term, a.term),
      grade_id: (a, b) => a.grade_id - b.grade_id,
    };
    return list.sort(by[sort]);
  }, [data, sort]);

  function download() {
    const blob = new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sigil-ledger${q ? `-${q.replace(/[^\w-]+/g, "_")}` : ""}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section>
      <PageHeader title="Grade ledger" subtitle="Each grade version at your university, with replaced versions." />
      <div className="filters">
        <label>
          Search
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="NetID, name, course, or grade ID"
          />
        </label>
        <label>
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            {Object.entries(sortLabels).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn-secondary" onClick={download} disabled={rows.length === 0}>
          Download CSV
        </button>
      </div>
      {data && (
        <p className="muted" role="status">
          {rows.length} {rows.length === 1 ? "entry" : "entries"}
          {q ? ` matching “${q}”` : ""}
          {rows.length === 5000 ? " (the newest 5000 entries. Make the search narrower to see older entries.)" : ""}
        </p>
      )}
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.rows.length === 0}
        empty={{ title: q ? "No entries match the search" : "No grades", hint: q ? "Search for a NetID, a last name, or a course code." : undefined }}
      >
        {() => (
          <DataTable caption="Grade ledger" columns={["ID", "Recorded", "Student", "Course", "Grade", "Type", "Sealed in"]}>
            {rows.map((r) => (
              <tr key={r.grade_id}>
                <td>{r.grade_id}</td>
                <td>{formatUtc(r.recorded_at)}</td>
                <td>
                  {r.student}
                  <div className="muted small">{r.netid ?? ""}</div>
                </td>
                <td>
                  {r.course_code}
                  <div className="muted small">{r.term}</div>
                </td>
                <td>
                  <strong>{r.letter_grade}</strong>
                </td>
                <td>
                  <span className={`status ${r.entry_type === "Superseded" ? "status-open" : r.entry_type === "Correction" ? "status-waiting" : "status-sealed"}`}>
                    {r.entry_type}
                  </span>
                  {r.supersedes_grade_id && <div className="muted small">replaces #{r.supersedes_grade_id}</div>}
                </td>
                <td>{r.version_no ? `v${r.version_no}` : <span className="muted">Not sealed</span>}</td>
              </tr>
            ))}
          </DataTable>
        )}
      </PageState>
    </section>
  );
}
