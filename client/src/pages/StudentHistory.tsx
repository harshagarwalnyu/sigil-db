// Screen 3 (Khalid's area): every version of one course's grade. Corrections never
// overwrite a grade; they add a new version that points back at the old one.
import { Link, useParams } from "react-router-dom";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { formatRelative, formatUtc } from "../format";
import { useApi } from "../useApi";
import { useNow } from "../useNow";

interface Version {
  grade_id: number;
  letter_grade: string;
  recorded_at: string;
  supersedes_grade_id: number | null;
  change_reason: string | null;
  checkpoint_id: number | null;
  version_no: number | null;
  published_at: string | null;
  checkpoint_term: string | null;
  university_id: number | null;
  is_current: number;
}

interface History {
  course: { course_code: string; title: string; term: string; credit_hours: number; instructor: string };
  versions: Version[];
}

export function StudentHistory() {
  const now = useNow(); // keeps the relative times current on an open page
  const { courseId } = useParams();
  const { data, apiError, loading, reload } = useApi<History>(`/student/courses/${encodeURIComponent(courseId ?? "")}/history`);
  const title = data ? `${data.course.course_code} grade history` : "Grade history";
  const currentSealed = data?.versions.find((v) => v.is_current && v.checkpoint_id !== null);

  return (
    <section>
      <p className="breadcrumb">
        <Link to="/student">← My transcript</Link>
      </p>
      <PageHeader
        title={title}
        subtitle={data ? `${data.course.title} · ${data.course.term} · ${data.course.credit_hours} credits · ${data.course.instructor}` : undefined}
        actions={
          currentSealed ? (
            <Link className="btn" to={`/student/proofs/new?grade=${currentSealed.grade_id}`}>
              Share this grade
            </Link>
          ) : undefined
        }
      />
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.versions.length === 0}
        empty={{ title: "No grade", hint: "Your instructor did not submit a grade for this course." }}
      >
        {(d) => (
          <>
            <p className="muted">
              Grades are never edited. A correction adds a new version that the registrar approves. The old version stays
              in the record.
            </p>
            <ol className="timeline">
              {d.versions.map((v) => {
                const recordedRel = formatRelative(v.recorded_at, now);
                return (
                  <li key={v.grade_id} className={v.is_current ? "current" : undefined}>
                    <div className="timeline-head">
                      <span className="grade-letter">{v.letter_grade}</span>
                      <div>
                        <strong>
                          {v.supersedes_grade_id ? "Correction" : "Original grade"}
                        </strong>{" "}
                        <span className={`status ${v.is_current ? "status-sealed" : "status-open"}`}>
                          {v.is_current ? "Current" : "Replaced"}
                        </span>
                        <div className="muted">
                          Recorded {formatUtc(v.recorded_at)}
                          {recordedRel ? ` (${recordedRel})` : ""}
                        </div>
                      </div>
                    </div>
                    {v.change_reason && <p>Reason: {v.change_reason}</p>}
                    <p className="muted">
                      {v.checkpoint_id ? (
                        <>
                          Sealed {formatUtc(v.published_at)} in{" "}
                          <Link to={`/registry?university=${v.university_id ?? ""}&term=${encodeURIComponent(v.checkpoint_term ?? "")}`}>
                            checkpoint v{v.version_no}
                          </Link>
                        </>
                      ) : (
                        "Not sealed. The registrar publishes it with the next checkpoint."
                      )}
                    </p>
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </PageState>
    </section>
  );
}
