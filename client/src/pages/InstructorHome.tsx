// Instructor area: screen 6 courses (grade entry: InstructorGrades; corrections: InstructorCorrections).
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { compareTerms, formatRelative, formatUtc } from "../format";
import { useApi } from "../useApi";
import { deadlineMs, useNow } from "../useNow";

interface Course {
  course_id: number;
  course_code: string;
  title: string;
  term: string;
  section: string;
  submission_deadline: string | null;
  archived: number;
  enrolled: number;
  graded: number;
}

export function InstructorHome() {
  const { data, apiError, loading, reload } = useApi<{ courses: Course[] }>("/instructor/courses");
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  const now = useNow();
  const isPast = (utc: string) => deadlineMs(utc) < now;

  const terms = useMemo(
    () => Array.from(new Set(data?.courses.map((c) => c.term) ?? [])).sort(compareTerms).reverse(),
    [data],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.courses ?? []).filter(
      (c) =>
        (!term || c.term === term) &&
        (!q || c.course_code.toLowerCase().includes(q) || c.title.toLowerCase().includes(q)),
    );
  }, [data, term, search]);

  const filtering = Boolean(term || search.trim());

  return (
    <section>
      <PageHeader
        title="My courses"
        subtitle="Open a course to enter draft grades, import grades from a CSV file, or submit final grades."
        actions={
          <Link className="btn btn-secondary" to="/instructor/corrections">
            Correction requests
          </Link>
        }
      />
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.courses.length === 0}
        empty={{ title: "No courses are assigned to you" }}
      >
        {(d) => (
          <>
            {d.courses.length > 1 && (
              <div className="toolbar" role="group" aria-label="Filter courses">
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
                  {terms.length > 1 && (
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
                  )}
                </div>
                {filtering && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setTerm("");
                      setSearch("");
                    }}
                  >
                    Clear filters
                  </button>
                )}
              </div>
            )}

            {filtered.length === 0 ? (
              <EmptyState
                title="No courses match these filters"
                action={
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setTerm("");
                      setSearch("");
                    }}
                  >
                    Clear filters
                  </button>
                }
              />
            ) : (
              <DataTable caption="Courses you teach, newest term first" columns={["Term", "Course", "Section", "Grading progress", "Deadline", ""]} numericColumns={[3]}>
                {filtered.map((c) => {
                  const enrolled = Number(c.enrolled);
                  const graded = Number(c.graded);
                  const pct = enrolled > 0 ? Math.min(100, Math.round((graded / enrolled) * 100)) : 0;
                  const closed = c.submission_deadline ? isPast(c.submission_deadline) : false;
                  const rel = c.submission_deadline ? formatRelative(c.submission_deadline, now) : null;
                  return (
                    <tr key={c.course_id}>
                      <td>{c.term}</td>
                      <td>
                        <Link to={`/instructor/courses/${c.course_id}`}>
                          {c.course_code}: {c.title}
                        </Link>
                      </td>
                      <td>{c.section}</td>
                      <td className="number">
                        <div className="progress-wrap">
                          <progress className="progress-track" value={pct} max={100} aria-hidden="true" />
                          <span>
                            {graded} / {enrolled}
                          </span>
                        </div>
                      </td>
                      <td>
                        {formatUtc(c.submission_deadline)}{" "}
                        {c.archived ? <span className="status status-open">Archived</span> : c.submission_deadline && (
                          <span className={`status ${closed ? "status-open" : "status-waiting"}`}>
                            {closed ? "Closed" : "Open"}
                          </span>
                        )}
                        {rel && <div className="muted small">{closed ? `Ended ${rel}` : `Closes ${rel}`}</div>}
                      </td>
                      <td className="table-actions">
                        <Link className="btn-secondary btn-small" to={`/instructor/courses/${c.course_id}`}>
                          {closed || (enrolled > 0 && graded >= enrolled) ? "View roster" : "Enter grades"}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
          </>
        )}
      </PageState>
    </section>
  );
}
