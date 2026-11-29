// Instructor area (Pratyush): screen 6 courses. TODO: screens 7-8.
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { formatUtc } from "../format";
import { useApi } from "../useApi";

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

// Deadlines come as UTC "YYYY-MM-DD HH:MM:SS".
const isPast = (utc: string) => new Date(utc.replace(" ", "T") + (utc.endsWith("Z") ? "" : "Z")).getTime() < Date.now();

export function InstructorHome() {
  const { data, apiError, loading, reload } = useApi<{ courses: Course[] }>("/instructor/courses");
  return (
    <section>
      <PageHeader title="My courses" />
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.courses.length === 0}
        empty={{ title: "No courses assigned to you yet" }}
      >
        {(d) => (
          <DataTable caption="Courses you teach, newest term first" columns={["Term", "Course", "Section", "Graded", "Deadline"]}>
            {d.courses.map((c) => (
              <tr key={c.course_id}>
                <td>{c.term}</td>
                <td>
                  {c.course_code}: {c.title}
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
