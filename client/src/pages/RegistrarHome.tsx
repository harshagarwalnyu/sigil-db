// Registrar area: screen 9 dashboard (screens 10-12: RegistrarCorrections, RegistrarPublish, RegistrarLedger).
import { Link } from "react-router-dom";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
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
      <PageHeader
        title="Registrar dashboard"
        subtitle="Approve or reject correction requests, publish signed checkpoints, and search the grade ledger."
      />
      <PageState loading={loading} error={apiError} data={data} onRetry={reload}>
        {(d) => {
          const totalUnpublished = d.terms.reduce((n, t) => n + Number(t.unpublished), 0);
          return (
            <>
              <ul className="stats" aria-label="Tasks">
                <li>
                  <strong>{d.pendingCorrections}</strong>{" "}
                  <Link to="/registrar/corrections">
                    {d.pendingCorrections === 1 ? "correction request waiting" : "correction requests waiting"}
                  </Link>
                </li>
                <li>
                  <strong>{totalUnpublished}</strong>{" "}
                  <Link to="/registrar/publish">
                    {totalUnpublished === 1 ? "grade waiting to be sealed" : "grades waiting to be sealed"}
                  </Link>
                </li>
                <li>
                  <Link to="/registrar/ledger">Search and export the ledger</Link>
                </li>
              </ul>
              {d.terms.length === 0 ? (
                <EmptyState title="No terms have grades." />
              ) : (
                <DataTable caption="Grades by term" columns={["Term", "Unpublished grades", "Sealed grades", ""]} numericColumns={[1, 2]}>
                  {d.terms.map((t) => (
                    <tr key={t.term}>
                      <td>{t.term}</td>
                      <td className="number">{Number(t.unpublished) > 0 ? <strong>{t.unpublished}</strong> : "0"}</td>
                      <td className="number">{t.sealed}</td>
                      <td className="table-actions">
                        <div className="share-buttons">
                          {Number(t.unpublished) > 0 && (
                            <Link className="btn btn-small" to="/registrar/publish">
                              Publish
                            </Link>
                          )}
                          <Link className="btn-secondary btn-small" to={`/registrar/ledger?term=${encodeURIComponent(t.term)}`}>
                            View ledger
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </DataTable>
              )}
            </>
          );
        }}
      </PageState>
    </section>
  );
}
