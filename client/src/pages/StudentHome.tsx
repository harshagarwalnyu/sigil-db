// Student area: screen 2 transcript (grade history, proofs: StudentHistory, CreateProof, StudentProofs).
import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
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
  const firstName = user?.displayName?.split(" ")[0];
  return (
    <section>
      <PageHeader title="My transcript" subtitle={firstName ? `Welcome, ${firstName}. Your courses show with the oldest term first. Open a course to see its grade history.` : undefined}
        actions={
          <Link className="btn" to="/student/proofs/new">
            Share grades
          </Link>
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
          return (
            <>
              <ul className="stats" aria-label="Summary">
                <li>
                  <strong>{d.transcript.length}</strong> courses
                </li>
                <li>
                  <strong>{sealed.length}</strong> sealed grades
                </li>
                <li>
                  <strong>{credits}</strong> sealed credits
                </li>
              </ul>
              <DataTable caption="Your courses and grades" columns={["Term", "Course", "Credits", "Grade", "Status"]}>
                {d.transcript.map((r) => (
                  <tr key={r.course_id}>
                    <td>{r.term}</td>
                    <td>
                      <Link to={`/student/courses/${r.course_id}`}>
                        {r.course_code}: {r.title}
                      </Link>
                    </td>
                    <td>{r.credit_hours}</td>
                    <td>
                      {r.letter_grade ?? "-"}
                      {r.corrected ? " (corrected)" : ""}
                    </td>
                    <td>
                      <span className={`status ${statusClass[r.grade_status] ?? ""}`}>{r.grade_status}</span>
                    </td>
                  </tr>
                ))}
              </DataTable>
              <dl className="legend">
                {statusHelp.map(([term, meaning]) => (
                  <div key={term}>
                    <dt>
                      <span className={`status ${statusClass[term]}`}>{term}</span>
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
