// Instructor area (Pratyush): screen 6 courses. TODO: screens 7-8.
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

export function InstructorHome() {
  const { data, error, loading } = useApi<{ courses: Course[] }>("/instructor/courses");
  return (
    <section>
      <h1>My courses</h1>
      {loading && <p className="muted">Loading…</p>}
      {error && <p className="error">{error}</p>}
      {data && (
        <table>
          <thead>
            <tr>
              <th>Term</th>
              <th>Course</th>
              <th>Section</th>
              <th>Graded</th>
              <th>Deadline</th>
            </tr>
          </thead>
          <tbody>
            {data.courses.map((c) => (
              <tr key={c.course_id}>
                <td>{c.term}</td>
                <td>
                  {c.course_code}: {c.title}
                </td>
                <td>{c.section}</td>
                <td>
                  {c.graded} / {c.enrolled}
                </td>
                <td>{c.submission_deadline ?? "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
