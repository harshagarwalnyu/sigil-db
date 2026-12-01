// Instructor area: screen 6 courses (grade entry: InstructorGrades; corrections: InstructorCorrections).
import { Link } from "react-router-dom";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { formatUtc } from "../format";
import { useApi } from "../useApi";
import { deadlineMs, useNow } from "../useNow";

interface Course {
  course_id: number;
  course_code: string;
  title: string;
  term: string;
  section: string;
  submission_deadline: string | null;
  enrolled: number;
  graded: number;
}

export function InstructorHome() {
  const { data, apiError, loading, reload } = useApi<{ courses: Course[] }>("/instructor/courses");
  const now = useNow();
  const isPast = (utc: string) => deadlineMs(utc) < now;
  return (
    <section>
      <PageHeader title="My courses" subtitle="Open a course to enter or submit grades." />
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.courses.length === 0}
        empty={{ title: "No courses are assigned to you" }}
      >
        {(d) => (
          <DataTable caption="Courses you teach, newest term first" columns={["Term", "Course", "Section", "Graded", "Deadline"]}>
            {d.courses.map((c) => (
              <tr key={c.course_id}>
                <td>{c.term}</td>
                <td>
                  <Link to={`/instructor/courses/${c.course_id}`}>
                    {c.course_code}: {c.title}
                  </Link>
                </td>
                <td>{c.section}</td>
                <td>
                  {c.graded} / {c.enrolled}
                </td>
                <td>
                  {formatUtc(c.submission_deadline)}{" "}
                  {c.submission_deadline && (
                    <span className={`status ${isPast(c.submission_deadline) ? "status-open" : "status-waiting"}`}>
                      {isPast(c.submission_deadline) ? "Closed" : "Open"}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </PageState>
    </section>
  );
}
