// Screen 11 (Mohammad's area): seal a term's new grades into a signed Merkle checkpoint.
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { formatRelative, formatUtc } from "../format";
import { useApi } from "../useApi";
import { useNow } from "../useNow";

interface Term {
  term: string;
  unpublished: number;
  sealed: number;
  latest_version: number | null;
  last_published: string | null;
}

interface Published {
  term: string;
  version_no: number;
  root_hash: string;
  leaf_count: number;
  university_id: number;
}

export function RegistrarPublish() {
  const now = useNow(); // keeps the relative times current on an open page
  const { data, apiError, loading, refreshing, reload } = useApi<{ terms: Term[] }>("/registrar/publish");
  const [result, setResult] = useState<Published | null>(null);
  const action = useAction();

  async function publish(term: string, expected: number, version: number) {
    await action.run(async () => {
      setResult(await api<Published>("/registrar/publish", { method: "POST", body: { term, expected_count: expected, expected_version: version } }));
      reload();
    });
  }

  return (
    <section>
      <PageHeader
        title="Publish a checkpoint"
        subtitle="When you seal a term, the system hashes the new grades into a Merkle tree. It signs the root and adds the root to the public registry. You cannot undo this action."
      />
      {result && (
        <StatusBanner
          kind="success"
          onDismiss={() => setResult(null)}
          action={<Link to={`/registry?university=${result.university_id}&term=${encodeURIComponent(result.term)}`}>See it in the registry</Link>}
        >
          Published {result.term} v{result.version_no}: {result.leaf_count} {Number(result.leaf_count) === 1 ? "grade" : "grades"}, root{" "}
          <span className="mono">{result.root_hash.slice(0, 16)}…</span>
        </StatusBanner>
      )}
      {action.error && (
        <ErrorBanner
          error={action.error}
          onDismiss={action.clear}
          onRetry={() => {
            action.clear();
            reload();
          }}
        />
      )}
      <PageState loading={loading} error={apiError} data={data} onRetry={reload} isEmpty={(d) => d.terms.length === 0} empty={{ title: "No grades are recorded" }}>
        {(d) => (
          <DataTable caption="Terms and their checkpoints" columns={["Term", "Waiting to be sealed", "Sealed", "Latest checkpoint", ""]} numericColumns={[1, 2]}>
            {d.terms.map((t) => {
              const rel = formatRelative(t.last_published, now);
              return (
                <tr key={t.term}>
                  <td>{t.term}</td>
                  <td className="number">{Number(t.unpublished) > 0 ? <strong>{t.unpublished}</strong> : "0"}</td>
                  <td className="number">{t.sealed}</td>
                  <td>
                    {t.latest_version ? (
                      <>
                        v{t.latest_version}, {formatUtc(t.last_published)}
                        {rel && <div className="muted small">{rel}</div>}
                      </>
                    ) : (
                      "None"
                    )}
                  </td>
                  <td className="table-actions">
                    <div className="share-buttons">
                      {Number(t.unpublished) > 0 ? (
                        <ConfirmButton
                          // A changed count or version closes an open confirmation; the registrar confirms again.
                          key={`${t.term}:${t.unpublished}:${(t.latest_version ?? 0) + 1}`}
                          label={`Publish v${(t.latest_version ?? 0) + 1}`}
                          confirmLabel="Yes, seal and publish"
                          busyLabel="Publishing…"
                          question={`Seal ${t.unpublished} ${Number(t.unpublished) === 1 ? "grade" : "grades"} for ${t.term}? You cannot change sealed grades.`}
                          disabled={action.busy || refreshing}
                          onConfirm={() => publish(t.term, Number(t.unpublished), (t.latest_version ?? 0) + 1)}
                        />
                      ) : (
                        <span className="status status-sealed">Up to date</span>
                      )}
                      <Link className="btn-secondary btn-small" to={`/registrar/ledger?term=${encodeURIComponent(t.term)}`}>
                        Ledger
                      </Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </PageState>
    </section>
  );
}
