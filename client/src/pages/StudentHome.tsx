// Student area (Khalid): screen 2 transcript. TODO: screens 3-5.
import { useApi } from "../useApi";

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

export function StudentHome() {
  const { data, error, loading } = useApi<{ transcript: Row[] }>("/student/transcript");
  return (
    <section>
      <h1>My transcript</h1>
      {loading && <p className="muted">Loading…</p>}
      {error && <p className="error">{error}</p>}
      {data && (
        <table>
          <thead>
            <tr>
              <th>Term</th>
              <th>Course</th>
              <th>Credits</th>
              <th>Grade</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {data.transcript.map((r) => (
              <tr key={r.course_id}>
                <td>{r.term}</td>
                <td>
                  {r.course_code}: {r.title}
                </td>
                <td>{r.credit_hours}</td>
                <td>
                  {r.letter_grade ?? "-"}
                  {r.corrected ? " (corrected)" : ""}
                </td>
                <td>{r.grade_status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
