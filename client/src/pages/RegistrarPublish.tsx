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
import { formatUtc } from "../format";
import { useApi } from "../useApi";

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
  const { data, apiError, loading, reload } = useApi<{ terms: Term[] }>("/registrar/publish");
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
          action={<Link to={`/registry?university=${result.university_id}&term=${encodeURIComponent(result.term)}`}>See it in the registry</Link>}
        >
          Published {result.term} v{result.version_no}: {result.leaf_count} {Number(result.leaf_count) === 1 ? "grade" : "grades"}, root{" "}
          <span className="mono">{result.root_hash.slice(0, 16)}…</span>
        </StatusBanner>
      )}
      {action.error && <ErrorBanner
          error={action.error}
          onRetry={() => {
            action.clear();
            reload();
          }}
        />}
      <PageState loading={loading} error={apiError} data={data} onRetry={reload} isEmpty={(d) => d.terms.length === 0} empty={{ title: "No grades are recorded" }}>
        {(d) => (
          <DataTable caption="Terms and their checkpoints" columns={["Term", "Waiting to be sealed", "Sealed", "Latest checkpoint", ""]}>
            {d.terms.map((t) => (
              <tr key={t.term}>
                <td>{t.term}</td>
                <td>{Number(t.unpublished) > 0 ? <strong>{t.unpublished}</strong> : "0"}</td>
                <td>{t.sealed}</td>
                <td>{t.latest_version ? `v${t.latest_version}, ${formatUtc(t.last_published)}` : "None"}</td>
                <td>
                  {Number(t.unpublished) > 0 ? (
                    <ConfirmButton
                      label={`Publish v${(t.latest_version ?? 0) + 1}`}
                      confirmLabel="Yes, seal and publish"
                      busyLabel="Publishing…"
                      question={`Seal ${t.unpublished} ${Number(t.unpublished) === 1 ? "grade" : "grades"} for ${t.term}? You cannot change sealed grades.`}
                      disabled={action.busy}
                      onConfirm={() => publish(t.term, Number(t.unpublished), (t.latest_version ?? 0) + 1)}
                    />
                  ) : (
                    <span className="muted">Up to date</span>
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
