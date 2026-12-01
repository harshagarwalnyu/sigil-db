// Student area: screen 2 transcript (grade history, proofs: StudentHistory, CreateProof, StudentProofs).
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { compareTerms, computeGpa } from "../format";
import { useApi } from "../useApi";
import { Notifications, Phones, ProofViews } from "./StudentSections";

interface Row {
  course_id: number;
  course_code: string;
  title: string;
  credit_hours: number;
  term: string;
  letter_grade: string | null;
  grade_status: string;
  corrected: number;
}

// What each status means, in the student's terms (shown under the table).
const statusHelp: [string, string][] = [
  ["Sealed", "the registrar published the grade and locked it in the signed checkpoint of the term. You can share it in a proof."],
  ["Awaiting publication", "your instructor recorded the grade. The registrar did not seal the term."],
  ["In progress", "no grade is recorded."],
];

const statusClass: Record<string, string> = {
  Sealed: "status-sealed",
  "Awaiting publication": "status-waiting",
  "In progress": "status-open",
};

export function StudentHome() {
  const { user } = useAuth();
  const { data, apiError, loading, reload } = useApi<{ transcript: Row[] }>("/student/transcript");
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");

  const firstName = user?.displayName?.split(" ")[0];
  const terms = useMemo(
    () => Array.from(new Set(data?.transcript.map((r) => r.term) ?? [])).sort(compareTerms),
    [data],
  );

  const filtered = useMemo(() => {
    const rows = data?.transcript ?? [];
    const q = search.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (!term || r.term === term) &&
        (!status || r.grade_status === status) &&
        (!q || r.course_code.toLowerCase().includes(q) || r.title.toLowerCase().includes(q)),
    );
  }, [data, term, status, search]);

  const filtering = Boolean(term || status || search.trim());

  return (
    <section>
      <PageHeader
        title="My transcript"
        subtitle={firstName ? `Welcome, ${firstName}. Your courses show with the oldest term first. Open a course to see its grade history.` : undefined}
        actions={
          <>
            <Link className="btn btn-secondary" to="/student/proofs">
              My proof links
            </Link>
            <Link className="btn" to="/student/proofs/new">
              Share grades
            </Link>
          </>
        }
      />
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.transcript.length === 0}
        empty={{ title: "No courses are on your transcript" }}
      >
        {(d) => {
          const sealed = d.transcript.filter((r) => r.grade_status === "Sealed");
          const credits = sealed.reduce((sum, r) => sum + Number(r.credit_hours), 0);
          const inProgressCredits = d.transcript
            .filter((r) => r.grade_status === "In progress")
            .reduce((sum, r) => sum + Number(r.credit_hours), 0);
          const gpa = computeGpa(d.transcript);
          return (
            <>
              <ul className="stats" aria-label="Summary">
                {gpa !== null && (
                  <li>
                    <strong>{gpa}</strong> GPA
                  </li>
                )}
                <li>
                  <strong>{d.transcript.length}</strong> {d.transcript.length === 1 ? "course" : "courses"}
                </li>
                <li>
                  <strong>{sealed.length}</strong> sealed {sealed.length === 1 ? "grade" : "grades"}
                </li>
                <li>
                  <strong>{credits}</strong> sealed credits
                </li>
                {inProgressCredits > 0 && (
                  <li>
                    <strong>{inProgressCredits}</strong> in-progress credits
                  </li>
                )}
              </ul>

              <div className="toolbar" role="group" aria-label="Filter transcript">
                <div className="toolbar-group">
                  <label>
                    Search courses
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Course code or title"
                    />
                  </label>
                  <label>
                    Term
                    <select value={term} onChange={(e) => setTerm(e.target.value)}>
                      <option value="">All terms</option>
                      {terms.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Status
                    <select value={status} onChange={(e) => setStatus(e.target.value)}>
                      <option value="">All statuses</option>
                      <option value="Sealed">Sealed</option>
                      <option value="Awaiting publication">Awaiting publication</option>
                      <option value="In progress">In progress</option>
                    </select>
                  </label>
                </div>
                {filtering && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setTerm("");
                      setStatus("");
                      setSearch("");
                    }}
                  >
                    Clear filters
                  </button>
                )}
              </div>

              {filtering && (
                <p className="muted small" role="status">
                  Showing {filtered.length} of {d.transcript.length} courses
                </p>
              )}

              {filtered.length === 0 ? (
                <EmptyState
                  title="No courses match these filters"
                  hint="Clear the filters to see all your courses."
                  action={
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setTerm("");
                        setStatus("");
                        setSearch("");
                      }}
                    >
                      Clear filters
                    </button>
                  }
                />
              ) : (
                <DataTable caption="Your courses and grades" columns={["Term", "Course", "Credits", "Grade", "Status", ""]} numericColumns={[2]}>
                  {filtered.map((r) => (
                    <tr key={r.course_id}>
                      <td>{r.term}</td>
                      <td>
                        <Link to={`/student/courses/${r.course_id}`}>
                          {r.course_code}: {r.title}
                        </Link>
                      </td>
                      <td className="number">{r.credit_hours}</td>
                      <td>
                        {r.letter_grade ? <strong>{r.letter_grade}</strong> : "-"}
                        {r.corrected ? " (corrected)" : ""}
                      </td>
                      <td>
                        <span className={`status ${statusClass[r.grade_status] ?? ""}`}>{r.grade_status}</span>
                      </td>
                      <td className="table-actions">
                        <Link className="btn-secondary btn-small" to={`/student/courses/${r.course_id}`}>
                          History
                        </Link>
                      </td>
                    </tr>
                  ))}
                </DataTable>
              )}

              <dl className="legend">
                {statusHelp.map(([label, meaning]) => (
                  <div key={label}>
                    <dt>
                      <span className={`status ${statusClass[label]}`}>{label}</span>
                    </dt>
                    <dd>{meaning}</dd>
                  </div>
                ))}
              </dl>
            </>
          );
        }}
      </PageState>
      <Notifications />
      <ProofViews />
      <Phones />
    </section>
  );
}
