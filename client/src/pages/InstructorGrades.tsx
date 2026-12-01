// Screen 7 (Pratyush's area): enter grades for a course. Drafts can be saved, imported from CSV,
// and changed; submitting makes them final (changes then need a correction request).
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { LETTERS, useAction } from "../components/useAction";
import { formatRelative, formatUtc } from "../format";
import { useApi } from "../useApi";
import { useNow } from "../useNow";
import { GradeCsvImport } from "./GradeCsvImport";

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
  // Last loaded roster for this path: keeps the CSV import on screen while the same course reloads,
  // without leaking another course's roster across navigation.
  const [lastLoaded, setLastLoaded] = useState<{ path: string; data: Roster } | null>(null);
  const [synced, setSynced] = useState<{ path: string; data: Roster | null }>({ path, data: null });
  const action = useAction();
  // True from CSV file selection, save or submit until the refreshed roster is applied, so no edit
  // or write uses stale entries while the roster reloads.
  const [refreshing, setRefreshing] = useState(false);
  const busy = action.busy || refreshing;
  const now = useNow();
  // The server rejects late saves too; this makes an open page read-only once the deadline passes.
  // seconds_left comes from the database clock, so the browser's time zone doesn't matter.
  const [closesAt, setClosesAt] = useState<number | null>(null);

  if (synced.path !== path || synced.data !== data) {
    setSynced({ path, data });
    setEntries(
      data ? Object.fromEntries(data.roster.filter((s) => s.draft_grade).map((s) => [s.student_id, s.draft_grade!])) : {},
    );
    if (synced.path !== path) {
      setClosesAt(null);
      setRefreshing(false);
    }
  }

  const isOpen = Boolean(data?.course.open) && (closesAt === null || now < closesAt);
  const csvData = data ?? (lastLoaded?.path === path ? lastLoaded.data : null);

  // Sync deadline and fallback CSV roster when a roster loads.
  useEffect(() => {
    if (!data) return;
    setRefreshing(false);
    setLastLoaded({ path, data });
    const left = data.course.seconds_left;
    setClosesAt(left === null || left === undefined ? null : Date.now() + Number(left) * 1000);
  }, [data, path]);
  useEffect(() => {
    if (apiError) setRefreshing(false);
  }, [apiError]);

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

  // The submit covers the whole roster, not only the rows the search and status filter show.
  const hiddenFilled = useMemo(() => {
    const shown = new Set(filteredRoster.map((s) => s.student_id));
    return filled.filter((s) => !shown.has(s.student_id)).length;
  }, [filteredRoster, filled]);
  const submitKey = filled.map((s) => `${s.student_id}:${entries[s.student_id]}`).join(",");
  const gradeWord = (n: number) => `${n} ${n === 1 ? "grade" : "grades"}`;
  const submitQuestion =
    `Submit ${gradeWord(filled.length)} for the whole roster as final?` +
    (hiddenFilled > 0
      ? ` ${gradeWord(hiddenFilled)} with a grade ${hiddenFilled === 1 ? "is" : "are"} hidden by the search or status filter and will also be submitted.`
      : "") +
    " After this, the registrar must approve each change.";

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
    setRefreshing(true);
    const ok = await action.run(
      () => api(`/instructor/courses/${encodedId}/drafts`, { method: "PUT", body: { grades } }),
      "Drafts saved. Students cannot see them.",
    );
    if (ok) reload();
    else setRefreshing(false);
  }

  async function submit() {
    const grades = filled.map((s) => ({ student_id: s.student_id, letter_grade: entries[s.student_id]! }));
    setRefreshing(true);
    const ok = await action.run(
      () => api(`/instructor/courses/${encodedId}/submit`, { method: "POST", body: { grades } }),
      `${grades.length} ${grades.length === 1 ? "grade" : "grades"} submitted. The registrar seals them when the registrar publishes the term.`,
    );
    if (ok) reload();
    else setRefreshing(false);
  }

  function discardEdits() {
    if (!data) return;
    setEntries(Object.fromEntries(data.roster.filter((s) => s.draft_grade).map((s) => [s.student_id, s.draft_grade!])));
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
      <PageState loading={loading} error={apiError} data={data} onRetry={reload} isEmpty={(d) => d.roster.length === 0} empty={{ title: "No students enrolled" }}>
        {(d) => (
          <>
            {!isOpen && (
              <StatusBanner kind="info">The grade deadline is past. To change a grade, send a correction request.</StatusBanner>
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
                  Saved status
                  {/* Filters on the saved roster, so a row does not move while you change its grade. */}
                  <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value as "" | "Missing" | "Draft" | "Submitted")}>
                    <option value="">All ({d.roster.length})</option>
                    <option value="Missing">No saved grade</option>
                    <option value="Draft">Saved draft</option>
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
              Drafts are private until you submit them. Submitted grades are final. To change a submitted grade, send a{" "}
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
                  const stateCls = s.entry_state === "Submitted" ? "status-sealed" : "status-waiting";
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
                            disabled={!isOpen || busy}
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
                <button type="button" className="btn-secondary" onClick={saveDrafts} disabled={busy || !changed}>
                  {changed ? "Save drafts" : "Drafts saved"}
                </button>
                {changed && (
                  <button type="button" className="btn-link" onClick={discardEdits} disabled={busy}>
                    Discard unsaved edits
                  </button>
                )}
                <ConfirmButton
                  // A new key closes an open confirmation when the grades to submit change.
                  key={submitKey}
                  label={`Submit ${filled.length} final ${filled.length === 1 ? "grade" : "grades"}`}
                  confirmLabel="Yes, submit"
                  busyLabel="Submitting…"
                  question={submitQuestion}
                  disabled={filled.length === 0 || busy}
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
      {csvData && (
        <GradeCsvImport
          key={csvData.course.course_id}
          courseId={String(csvData.course.course_id)}
          courseCode={csvData.course.course_code}
          roster={csvData.roster}
          disabled={!isOpen || busy}
          templateDisabled={busy || loading}
          unsavedEdits={changed}
          onStart={() => setRefreshing(true)}
          onAbort={() => setRefreshing(false)}
          onImported={reload}
        />
      )}
    </section>
  );
}
