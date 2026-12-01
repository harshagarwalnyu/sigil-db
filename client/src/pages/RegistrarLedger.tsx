// Screen 12 (Mohammad's area): the full grade ledger with search, term/type filters, sorting and CSV export.
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { csvCell, downloadCsv } from "../csv";
import { compareTerms, copyText, formatUtc } from "../format";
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
  return [cols.map(csvCell).join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n");
}

const ENTRY_TYPES: Row["entry_type"][] = ["Original", "Correction", "Superseded"];

function LeafHashCell({ hash }: { hash: string }) {
  const [note, setNote] = useState<string | null>(null);
  async function copy() {
    setNote((await copyText(hash)) ? "Copied" : "Copy failed");
    setTimeout(() => setNote(null), 2000);
  }
  return (
    <td>
      <div className="hash-cell">
        <details>
          <summary className="mono small">{hash.slice(0, 10)}…</summary>
          <span className="mono small hash">{hash}</span>
        </details>
        <button type="button" className="btn-secondary btn-small" onClick={copy} aria-label={`Copy leaf hash ${hash.slice(0, 10)}`}>
          {note ?? "Copy"}
        </button>
      </div>
    </td>
  );
}

export function RegistrarLedger() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const term = params.get("term") ?? "";
  // Only send entry types the API accepts; an unknown value in the URL is ignored.
  const rawType = params.get("type") ?? "";
  const entryType = ENTRY_TYPES.includes(rawType as Row["entry_type"]) ? rawType : "";
  const [text, setText] = useState(q);
  const [downloadStatus, setDownloadStatus] = useState<"idle" | "preparing" | "done" | "failed">("idle");
  const [sort, setSort] = useState<SortKey>("recorded_at");
  useEffect(() => setText(q), [q]);

  // Search after a short pause in typing, and keep all filters in the URL.
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (text.trim() !== q) {
        const next = new URLSearchParams(params);
        if (text.trim()) next.set("q", text.trim());
        else next.delete("q");
        setParams(next, { replace: true });
      }
    }, 300);
    return () => window.clearTimeout(id);
  }, [text, q, params, setParams]);

  function clearFilters() {
    setText("");
    setParams({}, { replace: true });
  }

  function setFilter(key: "term" | "type", value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  // The server applies all filters before its 5000-row limit, so an older term is never cut off.
  const query = new URLSearchParams();
  if (q) query.set("q", q);
  if (term) query.set("term", term);
  if (entryType) query.set("type", entryType);
  const queryString = query.toString();
  const { data, apiError, loading, reload } = useApi<{ rows: Row[] }>(`/registrar/ledger${queryString ? `?${queryString}` : ""}`);
  // Term choices come from the overview, not from the filtered rows, so every term stays selectable.
  const overview = useApi<{ terms: { term: string }[] }>("/registrar/overview");

  const terms = useMemo(
    () => Array.from(new Set(overview.data?.terms.map((t) => t.term) ?? [])).sort(compareTerms).reverse(),
    [overview.data],
  );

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

  const filtering = Boolean(q || term || entryType);

  async function download() {
    setDownloadStatus("preparing");
    // Paint the busy state before converting the ledger rows.
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    try {
      const filename = `sigil-ledger${q ? `-${q.replace(/[^\w-]+/g, "_")}` : ""}${term ? `-${term.replace(/[^\w-]+/g, "_")}` : ""}.csv`;
      downloadCsv(toCsv(rows), filename);
      setDownloadStatus("done");
    } catch {
      setDownloadStatus("failed");
    }
  }

  return (
    <section className="registrar-ledger">
      <PageHeader title="Grade ledger" subtitle="Each grade version at your university, with replaced versions." />
      <div className="filters">
        <label>
          Search
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Search ledger"
          />
        </label>
        <label>
          Term
          <select value={term} onChange={(e) => setFilter("term", e.target.value)}>
            <option value="">All terms</option>
            {term && !terms.includes(term) && <option value={term}>{term}</option>}
            {terms.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        {overview.apiError && (
          <p className="error small" role="alert">
            The term list did not load.{" "}
            <button type="button" className="btn-link" onClick={overview.reload}>
              Try again
            </button>
          </p>
        )}
        <label>
          Entry type
          <select value={entryType} onChange={(e) => setFilter("type", e.target.value)}>
            <option value="">All types</option>
            {ENTRY_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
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
        {filtering && (!data || rows.length > 0) && (
          <button
            type="button"
            className="btn-secondary"
            onClick={clearFilters}
          >
            Clear filters
          </button>
        )}
        <button type="button" className="btn-secondary" onClick={download} disabled={rows.length === 0 || downloadStatus === "preparing"}>
          {downloadStatus === "preparing" ? "Preparing…" : "Download CSV"}
        </button>
      </div>
      <div className="muted small" role="status">
        {downloadStatus === "preparing" && "Preparing CSV…"}
        {downloadStatus === "done" && "CSV download started."}
        {downloadStatus === "failed" && "The CSV download did not start. Try again."}
      </div>
      {data && (
        <p className="muted" role="status">
          {rows.length} {rows.length === 1 ? "entry" : "entries"}
          {q ? ` matching “${q}”` : ""}
          {term ? ` in ${term}` : ""}
          {entryType ? ` (${entryType})` : ""}
          {data.rows.length === 5000 ? " (the newest 5000 entries. Make the search or filters narrower to see older entries.)" : ""}
        </p>
      )}
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.rows.length === 0}
        empty={
          filtering
            ? {
                title: "No ledger entries match these filters",
                hint: q ? "Search for a NetID, a last name, or a course code." : undefined,
                action: (
                  <button type="button" className="btn-secondary" onClick={clearFilters}>
                    Clear filters
                  </button>
                ),
              }
            : { title: "No grades" }
        }
      >
        {() => (
          <DataTable caption="Grade ledger" columns={["ID", "Recorded", "Student", "Course", "Grade", "Type", "Sealed in", "Leaf hash"]} numericColumns={[0]}>
            {rows.map((r) => (
              <tr key={r.grade_id}>
                <td className="number">{r.grade_id}</td>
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
                  {r.change_reason && <div className="muted small">{r.change_reason}</div>}
                </td>
                <td>{r.version_no ? `v${r.version_no}` : <span className="muted">Not sealed</span>}</td>
                <LeafHashCell hash={r.leaf_hash} />
              </tr>
            ))}
          </DataTable>
        )}
      </PageState>
    </section>
  );
}
