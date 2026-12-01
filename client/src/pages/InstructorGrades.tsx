// Screen 7 (Pratyush's area): enter grades for a course. Drafts can be saved, imported from CSV,
// and changed; submitting makes them final (changes then need a correction request).
import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { LETTERS, useAction } from "../components/useAction";
import { buildRosterCsvTemplate, parseGradesCsv } from "../csv";
import { formatRelative, formatUtc } from "../format";
import { useApi } from "../useApi";
import { useNow } from "../useNow";

interface Student {
  student_id: number;
  netid: string | null;
  first_name: string;
  last_name: string;
  draft_grade: string | null;
  submitted_grade: string | null;
  entry_state: "Submitted" | "Draft" | "Missing";
}

interface Roster {
  course: { course_id: number; course_code: string; title: string; term: string; section: string; submission_deadline: string | null; open: boolean; seconds_left: number | null };
  roster: Student[];
}

export function InstructorGrades() {
  const { courseId } = useParams();
  const encodedId = encodeURIComponent(courseId ?? "");
  const path = `/instructor/courses/${encodedId}/roster`;
  const { data, apiError, loading, reload } = useApi<Roster>(path);
  const [entries, setEntries] = useState<Record<number, string>>({});
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState<"" | "Missing" | "Draft" | "Submitted">("");
  const [csvMessage, setCsvMessage] = useState<{ kind: "success" | "warning" | "error"; text: string } | null>(null);
  const action = useAction();
  const now = useNow();
  // The server rejects late saves too; this makes an open page read-only once the deadline passes.
  // seconds_left comes from the database clock, so the browser's time zone doesn't matter.
  const [closesAt, setClosesAt] = useState<number | null>(null);
  const isOpen = Boolean(data?.course.open) && (closesAt === null || now < closesAt);

  // Start from the saved drafts each time the roster loads.
  useEffect(() => {
    if (!data) return;
    const left = data.course.seconds_left;
    setClosesAt(left === null || left === undefined ? null : Date.now() + Number(left) * 1000);
    setEntries(Object.fromEntries(data.roster.filter((s) => s.draft_grade).map((s) => [s.student_id, s.draft_grade!])));
  }, [data]);

  const open = data?.roster.filter((s) => s.entry_state !== "Submitted") ?? [];
  const filled = open.filter((s) => entries[s.student_id]);
  const changed = open.some((s) => (entries[s.student_id] ?? null) !== s.draft_grade);

  // Warn before closing or reloading the tab if unsaved draft edits would be lost.
  useEffect(() => {
    if (!changed || !isOpen) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [changed, isOpen]);

  const filteredRoster = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.roster ?? []).filter(
      (s) =>
        (!stateFilter || s.entry_state === stateFilter) &&
        (!q ||
          s.first_name.toLowerCase().includes(q) ||
          s.last_name.toLowerCase().includes(q) ||
          `${s.first_name} ${s.last_name}`.toLowerCase().includes(q) ||
          (s.netid ?? "").toLowerCase().includes(q)),
    );
  }, [data, search, stateFilter]);

  const distribution = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of data?.roster ?? []) {
      const g = s.entry_state === "Submitted" ? s.submitted_grade : entries[s.student_id];
      if (g) counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    return LETTERS.filter((l) => counts.has(l)).map((l) => [l, counts.get(l)!] as const);
  }, [data, entries]);

  // Only the rows changed since the roster loaded, so another tab's saves aren't overwritten.
  async function saveDrafts() {
    const grades = open
      .filter((s) => (entries[s.student_id] ?? null) !== s.draft_grade)
      .map((s) => ({ student_id: s.student_id, letter_grade: entries[s.student_id] ?? null }));
    if (
      await action.run(
        () => api(`/instructor/courses/${encodedId}/drafts`, { method: "PUT", body: { grades } }),
        "Drafts saved. Students can't see them.",
      )
    )
      reload();
  }

  async function submit() {
    const grades = filled.map((s) => ({ student_id: s.student_id, letter_grade: entries[s.student_id]! }));
    if (
      await action.run(
        () => api(`/instructor/courses/${encodedId}/submit`, { method: "POST", body: { grades } }),
        `${grades.length} ${grades.length === 1 ? "grade" : "grades"} submitted. The registrar seals them when the term is published.`,
      )
    )
      reload();
  }

  function discardEdits() {
    if (!data) return;
    setEntries(Object.fromEntries(data.roster.filter((s) => s.draft_grade).map((s) => [s.student_id, s.draft_grade!])));
    setCsvMessage(null);
  }

  function downloadTemplate() {
    if (!data) return;
    const csv = buildRosterCsvTemplate(data.roster);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${data.course.course_code.replace(/[^\w-]+/g, "_")}-roster.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function onImportCsv(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-uploading the same filename after edits
    if (!file || !data) return;
    if (file.size > 1_000_000) {
      setCsvMessage({ kind: "error", text: "CSV file is too large (max 1 MB)." });
      return;
    }
    const text = await file.text();
    const res = parseGradesCsv(text, data.roster, LETTERS);
    if (res.matched > 0) {
      setEntries((prev) => ({ ...prev, ...res.updates }));
    }
    if (res.errors.length > 0) {
      const preview = res.errors.slice(0, 3).join(" ");
      const more = res.errors.length > 3 ? ` (+${res.errors.length - 3} more)` : "";
      setCsvMessage({
        kind: res.matched > 0 ? "warning" : "error",
        text: `${res.matched > 0 ? `Loaded ${res.matched} grades into drafts. ` : ""}${preview}${more}`,
      });
      return;
    }
    const note = res.skippedSubmitted > 0 ? ` (${res.skippedSubmitted} already submitted skipped)` : "";
    setCsvMessage({
      kind: "success",
      text: `Loaded ${res.matched} ${res.matched === 1 ? "grade" : "grades"} from CSV${note}. Review below, then click Save drafts or Submit final grades.`,
    });
  }

  const deadlineRel = data?.course.submission_deadline ? formatRelative(data.course.submission_deadline, now) : null;

  return (
    <section>
      <p className="breadcrumb">
        <Link to="/instructor">← My courses</Link>
      </p>
      <PageHeader
        title={data ? `${data.course.course_code}: ${data.course.title}` : "Enter grades"}
        subtitle={
          data
            ? `${data.course.term} · section ${data.course.section} · deadline ${formatUtc(data.course.submission_deadline)}${deadlineRel ? ` (${deadlineRel})` : ""}`
            : undefined
        }
      />
      {action.done && (
        <StatusBanner kind="success" onDismiss={action.clear}>
          {action.done}
        </StatusBanner>
      )}
      {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
      {csvMessage && (
        <StatusBanner kind={csvMessage.kind} onDismiss={() => setCsvMessage(null)}>
          {csvMessage.text}
        </StatusBanner>
      )}
      <PageState loading={loading} error={apiError} data={data} onRetry={reload} isEmpty={(d) => d.roster.length === 0} empty={{ title: "No students enrolled" }}>
        {(d) => (
          <>
            {!isOpen && (
              <StatusBanner kind="info">The grade deadline has passed. To change a grade, send a correction request.</StatusBanner>
            )}
            <ul className="stats" aria-label="Roster summary">
              <li>
                <strong>{d.roster.length - open.length}</strong> / {d.roster.length} submitted
              </li>
              <li>
                <strong>{filled.length}</strong> ready / drafts
              </li>
              <li>
                <strong>{open.length - filled.length}</strong> missing
              </li>
            </ul>
            {distribution.length > 0 && (
              <div className="dist-strip" aria-label="Grade distribution">
                {distribution.map(([letter, count]) => (
                  <span key={letter} className="dist-chip">
                    <strong>{letter}</strong>: {count}
                  </span>
                ))}
              </div>
            )}

            {isOpen && open.length > 0 && (
              <div className="csv-box">
                <div className="csv-box-head">
                  <div>
                    <strong>Import grades from CSV</strong>
                    <div className="muted small">
                      Columns: <code>student_id</code> (or <code>netid</code>) and <code>letter_grade</code>. Imported rows fill unsaved drafts for review.
                    </div>
                  </div>
                  <div className="share-buttons">
                    <button type="button" className="btn-secondary btn-small" onClick={downloadTemplate} disabled={action.busy}>
                      Download CSV template
                    </button>
                    <label className="btn btn-secondary btn-small btn-file">
                      Import CSV
                      <input type="file" accept=".csv,text/csv" onChange={onImportCsv} disabled={action.busy} />
                    </label>
                  </div>
                </div>
              </div>
            )}

            <div className="toolbar" role="group" aria-label="Filter roster">
              <div className="toolbar-group">
                <label>
                  Search student
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Name or NetID"
                  />
                </label>
                <label>
                  Status
                  <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value as "" | "Missing" | "Draft" | "Submitted")}>
                    <option value="">All ({d.roster.length})</option>
                    <option value="Missing">Missing</option>
                    <option value="Draft">Draft</option>
                    <option value="Submitted">Submitted</option>
                  </select>
                </label>
              </div>
              {(search.trim() !== "" || stateFilter !== "") && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setSearch("");
                    setStateFilter("");
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>

            <p className="muted small">
              Drafts are private until you submit; submitted grades are final and can only be changed through a{" "}
              <Link to="/instructor/corrections">correction request</Link>.
            </p>

            {filteredRoster.length === 0 ? (
              <EmptyState
                title="No students match these filters"
                action={
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setSearch("");
                      setStateFilter("");
                    }}
                  >
                    Clear filters
                  </button>
                }
              />
            ) : (
              <DataTable caption={`Roster for ${d.course.course_code}`} columns={["Student", "NetID", "Grade", "Status"]}>
                {filteredRoster.map((s) => {
                  const rowChanged = s.entry_state !== "Submitted" && (entries[s.student_id] ?? null) !== s.draft_grade;
                  const stateLabel = rowChanged ? "Unsaved" : s.entry_state;
                  const stateCls =
                    s.entry_state === "Submitted"
                      ? "status-sealed"
                      : rowChanged || s.entry_state === "Draft"
                        ? "status-waiting"
                        : "status-open";
                  return (
                    <tr key={s.student_id}>
                      <td>
                        {s.last_name}, {s.first_name}
                      </td>
                      <td>{s.netid ?? "-"}</td>
                      <td>
                        {s.entry_state === "Submitted" ? (
                          <strong>{s.submitted_grade}</strong>
                        ) : (
                          <select
                            aria-label={`Grade for ${s.first_name} ${s.last_name}`}
                            value={entries[s.student_id] ?? ""}
                            disabled={!isOpen || action.busy}
                            onChange={(e) => {
                              // The blank choice clears the grade (no entry), never an empty string.
                              const next = { ...entries };
                              if (e.target.value) next[s.student_id] = e.target.value;
                              else delete next[s.student_id];
                              setEntries(next);
                            }}
                          >
                            <option value="">-</option>
                            {LETTERS.map((l) => (
                              <option key={l} value={l}>
                                {l}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>
                        <span className={`status ${stateCls}`}>{stateLabel}</span>
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
            {isOpen && open.length > 0 && (
              <div className="form-actions">
                <button type="button" className="btn-secondary" onClick={saveDrafts} disabled={action.busy || !changed}>
                  {changed ? "Save drafts" : "Drafts saved"}
                </button>
                {changed && (
                  <button type="button" className="btn-link" onClick={discardEdits} disabled={action.busy}>
                    Discard unsaved edits
                  </button>
                )}
                <ConfirmButton
                  label={`Submit ${filled.length} final ${filled.length === 1 ? "grade" : "grades"}`}
                  confirmLabel="Yes, submit"
                  busyLabel="Submitting…"
                  question={`Submit ${filled.length} ${filled.length === 1 ? "grade" : "grades"} as final? After this, changes need registrar approval.`}
                  disabled={filled.length === 0 || action.busy}
                  onConfirm={submit}
                />
                {filled.length < open.length && filled.length > 0 && (
                  <span className="muted">{open.length - filled.length} without a grade stay open.</span>
                )}
              </div>
            )}
          </>
        )}
      </PageState>
    </section>
  );
}
