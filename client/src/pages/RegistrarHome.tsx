// Registrar area (Mohammad): screen 9 dashboard. TODO: screens 10-12.
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { useApi } from "../useApi";

interface Overview {
  terms: { term: string; unpublished: number; sealed: number }[];
  pendingCorrections: number;
}

export function RegistrarHome() {
  const { data, apiError, loading, reload } = useApi<Overview>("/registrar/overview");
  return (
    <section>
      <PageHeader title="Registrar dashboard" />
      <PageState loading={loading} error={apiError} data={data} onRetry={reload}>
        {(d) => (
          <>
            <p>
              Pending correction requests: <strong>{d.pendingCorrections}</strong>
            </p>
            {d.terms.length === 0 ? (
              <p className="muted">No terms have grades yet.</p>
            ) : (
              <DataTable caption="Grades by term" columns={["Term", "Unpublished grades", "Sealed grades"]}>
                {d.terms.map((t) => (
                  <tr key={t.term}>
                    <td>{t.term}</td>
                    <td>{t.unpublished}</td>
                    <td>{t.sealed}</td>
                  </tr>
                ))}
              </DataTable>
            )}
          </>
        )}
      </PageState>
    </section>
  );
}
