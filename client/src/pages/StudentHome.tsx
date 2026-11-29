// Student area (Khalid): screen 2 transcript. TODO: screens 3-5.
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { useApi } from "../useApi";
import { Notifications, ProofViews } from "./StudentSections";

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
  const { data, apiError, loading, reload } = useApi<{ transcript: Row[] }>("/student/transcript");
  return (
    <section>
      <PageHeader title="My transcript" />
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.transcript.length === 0}
        empty={{ title: "No courses on your transcript yet" }}
      >
        {(d) => (
          <DataTable caption="Your courses and grades" columns={["Term", "Course", "Credits", "Grade", "Status"]}>
            {d.transcript.map((r) => (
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
          </DataTable>
        )}
      </PageState>
      <Notifications />
      <ProofViews />
    </section>
  );
}
