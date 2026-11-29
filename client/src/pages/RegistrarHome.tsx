// Registrar area (Mohammad): screen 9 dashboard. TODO: screens 10-12.
import { useApi } from "../useApi";

interface Overview {
  terms: { term: string; unpublished: number; sealed: number }[];
  pendingCorrections: number;
}

export function RegistrarHome() {
  const { data, error, loading } = useApi<Overview>("/registrar/overview");
  return (
    <section>
      <h1>Registrar dashboard</h1>
      {loading && <p className="muted">Loading…</p>}
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <p>
            Pending correction requests: <strong>{data.pendingCorrections}</strong>
          </p>
          <table>
            <thead>
              <tr>
                <th>Term</th>
                <th>Unpublished grades</th>
                <th>Sealed grades</th>
              </tr>
            </thead>
            <tbody>
              {data.terms.map((t) => (
                <tr key={t.term}>
                  <td>{t.term}</td>
                  <td>{t.unpublished}</td>
                  <td>{t.sealed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
