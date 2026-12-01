// Screen 7 (Pratyush's area): enter grades for a course. Drafts can be saved and changed;
// submitting makes them final (changes then need a correction request).
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { LETTERS, useAction } from "../components/useAction";
import { formatUtc } from "../format";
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
  const path = `/instructor/courses/${encodeURIComponent(courseId ?? "")}/roster`;
  const { data, apiError, loading, reload } = useApi<Roster>(path);
  const [entries, setEntries] = useState<Record<number, string>>({});
  // Last loaded roster: keeps the CSV import (and its result message) on screen while the roster reloads.
  const [lastData, setLastData] = useState<Roster | null>(null);
  const action = useAction();
  // True from CSV file selection until the roster reloads, so no save or submit uses stale entries.
  const [importing, setImporting] = useState(false);
  const busy = action.busy || importing;
  const now = useNow();
  // The server rejects late saves too; this makes an open page read-only once the deadline passes.
  // seconds_left comes from the database clock, so the browser's time zone doesn't matter.
  const [closesAt, setClosesAt] = useState<number | null>(null);
  const isOpen = Boolean(data?.course.open) && (closesAt === null || now < closesAt);

  // Start from the saved drafts each time the roster loads.
  useEffect(() => {
    if (!data) return;
    setImporting(false);
    setLastData(data);
    const left = data.course.seconds_left;
    setClosesAt(left === null || left === undefined ? null : Date.now() + Number(left) * 1000);
    setEntries(Object.fromEntries(data.roster.filter((s) => s.draft_grade).map((s) => [s.student_id, s.draft_grade!])));
  }, [data]);
  useEffect(() => {
    if (apiError) setImporting(false);
  }, [apiError]);

  const open = data?.roster.filter((s) => s.entry_state !== "Submitted") ?? [];
  const filled = open.filter((s) => entries[s.student_id]);
  const changed = open.some((s) => (entries[s.student_id] ?? null) !== s.draft_grade);

  // Only the rows changed since the roster loaded, so another tab's saves aren't overwritten.
  async function saveDrafts() {
    const grades = open
      .filter((s) => (entries[s.student_id] ?? null) !== s.draft_grade)
      .map((s) => ({ student_id: s.student_id, letter_grade: entries[s.student_id] ?? null }));
    if (await action.run(() => api(`/instructor/courses/${encodeURIComponent(courseId ?? "")}/drafts`, { method: "PUT", body: { grades } }), "Drafts saved. Students cannot see them."))
      reload();
  }

  async function submit() {
    const grades = filled.map((s) => ({ student_id: s.student_id, letter_grade: entries[s.student_id]! }));
    if (
      await action.run(
        () => api(`/instructor/courses/${encodeURIComponent(courseId ?? "")}/submit`, { method: "POST", body: { grades } }),
        `${grades.length} ${grades.length === 1 ? "grade" : "grades"} submitted. The registrar seals them when the registrar publishes the term.`,
      )
    )
      reload();
  }

  return (
    <section>
      <p className="breadcrumb">
        <Link to="/instructor">← My courses</Link>
      </p>
      <PageHeader
        title={data ? `${data.course.course_code}: ${data.course.title}` : "Enter grades"}
        subtitle={
          data
            ? `${data.course.term} · section ${data.course.section} · deadline ${formatUtc(data.course.submission_deadline)}`
            : undefined
        }
      />
      {action.done && <StatusBanner kind="success">{action.done}</StatusBanner>}
      {action.error && <ErrorBanner error={action.error} />}
      <PageState loading={loading} error={apiError} data={data} onRetry={reload} isEmpty={(d) => d.roster.length === 0} empty={{ title: "No students enrolled" }}>
        {(d) => (
          <>
            {!isOpen && (
              <StatusBanner kind="info">The grade deadline is past. To change a grade, send a correction request.</StatusBanner>
            )}
            <p className="muted">
              {d.roster.length - open.length} of {d.roster.length} submitted. Drafts are private until you submit them.
              Submitted grades are final. To change a submitted grade, send a{" "}
              <Link to="/instructor/corrections">correction request</Link>.
            </p>
            <DataTable caption={`Roster for ${d.course.course_code}`} columns={["Student", "NetID", "Grade", "Status"]}>
              {d.roster.map((s) => (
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
                    <span className={`status ${s.entry_state === "Submitted" ? "status-sealed" : s.entry_state === "Draft" ? "status-waiting" : "status-open"}`}>
                      {s.entry_state === "Draft" && (entries[s.student_id] ?? null) !== s.draft_grade ? "Unsaved" : s.entry_state}
                    </span>
                  </td>
                </tr>
              ))}
            </DataTable>
            {isOpen && open.length > 0 && (
              <div className="form-actions">
                <button type="button" className="btn-secondary" onClick={saveDrafts} disabled={busy || !changed}>
                  {changed ? "Save drafts" : "Drafts saved"}
                </button>
                <ConfirmButton
                  label={`Submit ${filled.length} final ${filled.length === 1 ? "grade" : "grades"}`}
                  confirmLabel="Yes, submit"
                  busyLabel="Submitting…"
                  question={`Submit ${filled.length} ${filled.length === 1 ? "grade" : "grades"} as final? After this, the registrar must approve each change.`}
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
      {lastData && (
        <GradeCsvImport
          courseId={courseId ?? ""}
          courseCode={lastData.course.course_code}
          roster={lastData.roster}
          disabled={!isOpen || busy}
          unsavedEdits={changed}
          onStart={() => setImporting(true)}
          onAbort={() => setImporting(false)}
          onImported={reload}
        />
      )}
    </section>
  );
}
