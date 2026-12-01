// Screen 10 (Mohammad's area): approve or reject instructors' correction requests.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { formatRelative, formatUtc } from "../format";
import { useApi } from "../useApi";
import { useNow } from "../useNow";

interface Req {
  request_id: number;
  status: string;
  requested_at: string;
  reviewed_at: string | null;
  reviewer_comment: string | null;
  proposed_letter_grade: string;
  change_reason: string;
  evidence_uri: string | null;
  current_letter: string;
  course_code: string;
  title: string;
  term: string;
  student: string;
  instructor: string;
}

function Review({
  r,
  comment,
  setComment,
  onDone,
  locked,
  setDeciding,
}: {
  r: Req;
  comment: string;
  setComment: (text: string) => void;
  onDone: (message: string) => void;
  locked: boolean;
  setDeciding: (on: boolean) => void;
}) {
  const [rejecting, setRejecting] = useState(false);
  const action = useAction();

  async function decide(approve: boolean) {
    if (!approve && !comment.trim()) {
      setRejecting(true);
      return;
    }
    setDeciding(true);
    const ok = await action.run(() =>
      api(`/registrar/corrections/${r.request_id}`, { method: "POST", body: { approve, comment: comment.trim() || undefined } }),
    );
    // On success the page unlocks when the refreshed list arrives.
    if (!ok) setDeciding(false);
    if (ok)
      onDone(
        approve
          ? `Approved. The ${r.course_code} grade for ${r.student} is now ${r.proposed_letter_grade}. The next ${r.term} checkpoint seals it.`
          : `Rejected the ${r.course_code} correction request for ${r.student}.`,
      );
  }

  return (
    <article className="card review-card">
      <div className="grade-top">
        <div>
          <h3 className="grade-course">
            {r.course_code}: {r.title} · {r.term}
          </h3>
          <div className="muted">
            {r.student} · requested by {r.instructor} on {formatUtc(r.requested_at)}
          </div>
        </div>
        <span className="change" aria-label={`From ${r.current_letter} to ${r.proposed_letter_grade}`}>
          {r.current_letter} → <strong>{r.proposed_letter_grade}</strong>
        </span>
      </div>
      <p>Reason: {r.change_reason}</p>
      {r.evidence_uri && <p className="muted small">Evidence: {r.evidence_uri}</p>}
      <label>
        Comment {rejecting ? "(required to reject)" : "(optional for approval)"}
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={2}
          maxLength={500}
          aria-invalid={rejecting && !comment.trim() ? true : undefined}
        />
      </label>
      {rejecting && !comment.trim() && <p className="error">Give the reason for the rejection. Then select Reject again.</p>}
      {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
      <div className="form-actions">
        <button type="button" onClick={() => decide(true)} disabled={locked}>
          {action.busy ? "Saving…" : "Approve"}
        </button>
        <button type="button" className="btn-secondary btn-danger-outline" onClick={() => decide(false)} disabled={locked}>
          Reject
        </button>
      </div>
    </article>
  );
}

export function RegistrarCorrections() {
  const now = useNow(); // keeps the relative times current on an open page
  const { data, apiError, loading, refreshing, reload } = useApi<{ pending: Req[]; decided: Req[] }>("/registrar/corrections");
  const [message, setMessage] = useState<string | null>(null);
  const [comments, setComments] = useState<Record<number, string>>({});
  const [decisionFilter, setDecisionFilter] = useState("");
  const [search, setSearch] = useState("");
  // One decision at a time, and none while the list refreshes, so no card unmounts mid-request.
  const [deciding, setDeciding] = useState(false);
  useEffect(() => setDeciding(false), [data, apiError]);

  const filteredDecided = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.decided ?? []).filter(
      (r) =>
        (!decisionFilter || r.status === decisionFilter) &&
        (!q || r.student.toLowerCase().includes(q) || r.course_code.toLowerCase().includes(q) || (r.reviewer_comment ?? "").toLowerCase().includes(q)),
    );
  }, [data, decisionFilter, search]);

  return (
    <section>
      <PageHeader
        title="Correction requests"
        subtitle="When you approve a request, the system adds a corrected grade. The original grade stays in the record. Then publish the term to seal the corrected grade."
      />
      {message && (
        <StatusBanner
          kind="success"
          onDismiss={() => setMessage(null)}
          action={<Link to="/registrar/publish">Go to Publish</Link>}
        >
          {message}
        </StatusBanner>
      )}
      <PageState loading={loading} error={apiError} data={data} onRetry={reload}>
        {(d) => (
          <>
            <h2 className="section-title">Waiting for your decision ({d.pending.length})</h2>
            {d.pending.length === 0 ? (
              <p className="muted">No correction requests are waiting.</p>
            ) : (
              <div className="grade-cards">
                {d.pending.map((r) => (
                  <Review
                    key={r.request_id}
                    r={r}
                    comment={comments[r.request_id] ?? ""}
                    setComment={(text) => setComments((all) => ({ ...all, [r.request_id]: text }))}
                    locked={deciding || loading || refreshing}
                    setDeciding={setDeciding}
                    onDone={(m) => {
                      setMessage(m);
                      reload();
                    }}
                  />
                ))}
              </div>
            )}
            <h2 className="section-title">Recent decisions</h2>
            {d.decided.length === 0 ? (
              <p className="muted">No decisions.</p>
            ) : (
              <>
                <div className="toolbar" role="group" aria-label="Filter recent decisions">
                  <div className="toolbar-group">
                    <label>
                      Search decisions
                      <input
                        type="search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Student, course or comment"
                      />
                    </label>
                    <label>
                      Decision
                      <select value={decisionFilter} onChange={(e) => setDecisionFilter(e.target.value)}>
                        <option value="">All ({d.decided.length})</option>
                        <option value="approved">Approved</option>
                        <option value="rejected">Rejected</option>
                      </select>
                    </label>
                  </div>
                  {(search.trim() !== "" || decisionFilter !== "") && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setSearch("");
                        setDecisionFilter("");
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
                {filteredDecided.length === 0 ? (
                  <EmptyState title="No decisions match these filters" />
                ) : (
                  <DataTable caption="Recent decisions" columns={["Course", "Student", "Change", "Decision", "Comment"]}>
                    {filteredDecided.map((r) => {
                      const rel = formatRelative(r.reviewed_at, now);
                      return (
                        <tr key={r.request_id}>
                          <td>
                            {r.course_code}
                            <div className="muted small">{r.term}</div>
                          </td>
                          <td>{r.student}</td>
                          <td>
                            {r.current_letter} → <strong>{r.proposed_letter_grade}</strong>
                          </td>
                          <td>
                            <span className={`status ${r.status === "approved" ? "status-sealed" : "status-open"}`}>
                              {r.status === "approved" ? "Approved" : "Rejected"}
                            </span>
                            <div className="muted small">
                              {formatUtc(r.reviewed_at)}
                              {rel ? ` (${rel})` : ""}
                            </div>
                          </td>
                          <td>{r.reviewer_comment ?? "-"}</td>
                        </tr>
                      );
                    })}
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
