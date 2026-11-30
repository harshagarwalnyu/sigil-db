// Registrar area: screen 9 dashboard (screens 10-12: RegistrarCorrections, RegistrarPublish, RegistrarLedger).
import { Link } from "react-router-dom";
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
            <ul className="stats" aria-label="To do">
              <li>
                <strong>{d.pendingCorrections}</strong> <Link to="/registrar/corrections">correction requests waiting</Link>
              </li>
              <li>
                <strong>{d.terms.reduce((n, t) => n + Number(t.unpublished), 0)}</strong>{" "}
                <Link to="/registrar/publish">grades waiting to be sealed</Link>
              </li>
              <li>
                <Link to="/registrar/ledger">Search the grade ledger</Link>
              </li>
            </ul>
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
