// Screen 8 (Pratyush's area): ask the registrar to correct a sealed grade, and track requests.
import { useMemo, useState, type FormEvent } from "react";
import { api } from "../api";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { LETTERS, useAction } from "../components/useAction";
import { formatUtc } from "../format";
import { useApi } from "../useApi";

interface SealedGrade {
  grade_id: number;
  first_name: string;
  last_name: string;
  netid: string | null;
  course_code: string;
  title: string;
  term: string;
  letter_grade: string;
  has_pending: number;
}

interface Request {
  request_id: number;
  status: "draft" | "pending" | "approved" | "rejected";
  proposed_letter_grade: string;
  change_reason: string;
  requested_at: string;
  reviewed_at: string | null;
  reviewer_comment: string | null;
  original_letter: string;
  course_code: string;
  term: string;
  student: string;
}

const statusClass: Record<Request["status"], string> = {
  draft: "status-open",
  pending: "status-waiting",
  approved: "status-sealed",
  rejected: "status-open",
};
const statusWord: Record<Request["status"], string> = { draft: "Draft", pending: "Waiting for registrar", approved: "Approved", rejected: "Rejected" };

export function InstructorCorrections() {
  const { data, apiError, loading, refreshing, reload } = useApi<{ grades: SealedGrade[]; requests: Request[] }>("/instructor/corrections");
  const [gradeId, setGradeId] = useState("");
  const [letter, setLetter] = useState("");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const action = useAction();
  // Keep the form locked until the list reloads, so a grade that now has a pending request is not sent again.
  const locked = action.busy || refreshing;

  const selected = data?.grades.find((g) => String(g.grade_id) === gradeId);

  const filteredRequests = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.requests ?? []).filter(
      (r) =>
        (!statusFilter || r.status === statusFilter) &&
        (!q || r.student.toLowerCase().includes(q) || r.course_code.toLowerCase().includes(q) || r.change_reason.toLowerCase().includes(q)),
    );
  }, [data, statusFilter, search]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selected) return setFormError("Select the grade to correct.");
    if (!letter) return setFormError("Select the corrected grade.");
    if (letter === selected.letter_grade) return setFormError("The corrected grade is the same as the current grade.");
    if (reason.trim().length < 5) return setFormError("Give the reason for the change in a few words.");
    setFormError(null);
    const ok = await action.run(
      () =>
        api("/instructor/corrections", {
          method: "POST",
          body: { grade_id: selected.grade_id, proposed_letter_grade: letter, change_reason: reason.trim() },
        }),
      "Correction request sent. The registrar will approve or reject it.",
    );
    if (ok) {
      setGradeId("");
      setLetter("");
      setReason("");
      reload();
    }
  }

  return (
    <section>
      <PageHeader title="Grade corrections" subtitle="You cannot edit sealed grades. Send a correction request to the registrar." />
      {action.done && (
        <StatusBanner kind="success" onDismiss={action.clear}>
          {action.done}
        </StatusBanner>
      )}
      <PageState loading={loading} error={apiError} data={data} onRetry={reload}>
        {(d) => (
          <>
            <form className="card stack" onSubmit={onSubmit} noValidate>
              <h2 className="section-title flush">New correction request</h2>
              {d.grades.length === 0 ? (
                <p className="muted">You have no sealed grades. You can correct a grade after the registrar seals it.</p>
              ) : (
                <>
                  <label>
                    Grade to correct
                    <select
                      value={gradeId}
                      disabled={locked}
                      onChange={(e) => {
                        setGradeId(e.target.value);
                        setLetter(""); // the old choice may equal the new current grade
                      }}
                    >
                      <option value="">Select…</option>
                      {d.grades.map((g) => (
                        <option key={g.grade_id} value={String(g.grade_id)} disabled={Boolean(g.has_pending)}>
                          {g.course_code} ({g.term}) · {g.last_name}, {g.first_name} · {g.letter_grade}
                          {g.has_pending ? " · request pending" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="two-col">
                    <label>
                      Current grade
                      <input value={selected?.letter_grade ?? ""} readOnly aria-readonly="true" />
                    </label>
                    <label>
                      Corrected grade
                      <select value={letter} disabled={locked} onChange={(e) => setLetter(e.target.value)}>
                        <option value="">Select…</option>
                        {LETTERS.filter((l) => l !== selected?.letter_grade).map((l) => (
                          <option key={l} value={l}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label>
                    Reason (the student sees the reason in the grade history)
                    <textarea value={reason} disabled={locked} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />
                  </label>
                  {formError && (
                    <StatusBanner kind="error" onDismiss={() => setFormError(null)}>
                      {formError}
                    </StatusBanner>
                  )}
                  {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
                  <div className="share-buttons">
                    <button type="submit" disabled={locked}>
                      {action.busy ? "Sending…" : "Send request"}
                    </button>
                    {(gradeId || letter || reason) && (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={locked}
                        onClick={() => {
                          setGradeId("");
                          setLetter("");
                          setReason("");
                          setFormError(null);
                        }}
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </>
              )}
            </form>

            <h2 className="section-title">My correction requests</h2>
            {d.requests.length === 0 ? (
              <p className="muted">You have no correction requests.</p>
            ) : (
              <>
                <div className="toolbar" role="group" aria-label="Filter correction requests">
                  <div className="toolbar-group">
                    <label>
                      Search requests
                      <input
                        type="search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Student, course or reason"
                      />
                    </label>
                    <label>
                      Status
                      <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                        <option value="">All ({d.requests.length})</option>
                        <option value="pending">Waiting for registrar</option>
                        <option value="approved">Approved</option>
                        <option value="rejected">Rejected</option>
                      </select>
                    </label>
                  </div>
                  {(search.trim() !== "" || statusFilter !== "") && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setSearch("");
                        setStatusFilter("");
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
                {filteredRequests.length === 0 ? (
                  <EmptyState title="No correction requests match these filters" />
                ) : (
                  <DataTable caption="Your correction requests" columns={["Course", "Student", "Change", "Reason", "Status"]}>
                    {filteredRequests.map((r) => (
                      <tr key={r.request_id}>
                        <td>
                          {r.course_code}
                          <div className="muted small">{r.term}</div>
                        </td>
                        <td>{r.student}</td>
                        <td>
                          {r.original_letter} → <strong>{r.proposed_letter_grade}</strong>
                        </td>
                        <td>{r.change_reason}</td>
                        <td>
                          <span className={`status ${statusClass[r.status]}`}>{statusWord[r.status]}</span>
                          <div className="muted small">{formatUtc(r.reviewed_at ?? r.requested_at)}</div>
                          {r.reviewer_comment && <div className="small">“{r.reviewer_comment}”</div>}
                        </td>
                      </tr>
                    ))}
                  </DataTable>
                )}
              </>
            )}
          </>
        )}
      </PageState>
    </section>
  );
}
