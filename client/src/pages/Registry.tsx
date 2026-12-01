// Screen 15 (Harsh): public list of published Merkle checkpoints, filterable by
// university, term, and root hash prefix. Filters live in the URL so links are shareable.
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { copyText, formatUtc } from "../format";
import { useApi } from "../useApi";

interface Checkpoint {
  checkpoint_id: number;
  university_id: number;
  university_name: string;
  term: string;
  version_no: number;
  root_hash: string;
  leaf_count: number;
  published_at: string;
}

// Short hash with a labelled Copy button and a reveal for the full value.
function HashCell({ hash }: { hash: string }) {
  const [note, setNote] = useState<string | null>(null);
  async function copy() {
    setNote((await copyText(hash)) ? "Copied" : "Copy failed");
    setTimeout(() => setNote(null), 2000);
  }
  return (
    <td>
      <div className="hash-cell">
        <details>
          <summary className="mono">{hash.slice(0, 16)}…</summary>
          <span className="mono small hash">{hash}</span>
        </details>
        <button type="button" className="btn-secondary btn-small" onClick={copy} aria-label={`Copy root hash ${hash.slice(0, 16)}`}>
          {note ?? "Copy"}
        </button>
      </div>
      <span className="sr-only" aria-live="polite">
        {note ?? ""}
      </span>
    </td>
  );
}

export function Registry() {
  const [params, setParams] = useSearchParams();
  const university = params.get("university") ?? "";
  const term = params.get("term") ?? "";
  const hashQuery = params.get("q") ?? "";
  const before = params.get("before");
  const filters = new URLSearchParams();
  if (university) filters.set("university_id", university);
  if (term) filters.set("term", term);
  if (hashQuery.trim()) filters.set("q", hashQuery.trim());
  if (before) filters.set("before", before);
  const { data, apiError, loading, reload } = useApi<{ checkpoints: Checkpoint[]; next: number | null }>(
    "/public/checkpoints?" + filters.toString(),
  );

  function setFilter(key: "university" | "term" | "q" | "before", value: string) {
    const next = new URLSearchParams(params);
    if (key !== "before") next.delete("before");
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key !== "before" });
  }

  const filtering = Boolean(university || term || hashQuery.trim());

  return (
    <section>
      <PageHeader
        title="Checkpoint registry"
        subtitle="The Merkle root of each sealed term, published and signed by the university. A proof is valid only if its root is in this list."
      />
      <div className="filters" role="group" aria-label="Filter checkpoints">
        <label>
          University ID
          <input value={university} inputMode="numeric" onChange={(e) => setFilter("university", e.target.value)} />
        </label>
        <label>
          Term
          <input value={term} maxLength={50} placeholder="Spring 2026" onChange={(e) => setFilter("term", e.target.value)} />
        </label>
        <label>
          Root hash or university
          <input
            type="search"
            value={hashQuery}
            onChange={(e) => setFilter("q", e.target.value)}
            placeholder="Start of the root hash or university name"
          />
        </label>
        {filtering && (
          <button type="button" className="btn-secondary" onClick={() => setParams({}, { replace: true })}>
            Clear filters
          </button>
        )}
      </div>
      {data && (
        <p className="muted" role="status">
          Showing {data.checkpoints.length} checkpoints
        </p>
      )}
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.checkpoints.length === 0}
        empty={{
          title: filtering ? "No checkpoints match these filters" : "No checkpoints are published",
          hint: filtering ? "Clear the filters to see all checkpoints." : undefined,
        }}
      >
        {(d) => (
          <DataTable
            caption="Published Merkle checkpoints, latest checkpoint ID first"
            columns={["University", "Term", "Version", "Grades", "Root hash", "Published"]}
            numericColumns={[2, 3]}
          >
            {d.checkpoints.map((c) => (
              <tr key={c.checkpoint_id}>
                <td>{c.university_name}</td>
                <td>{c.term}</td>
                <td className="number">v{c.version_no}</td>
                <td className="number">{c.leaf_count}</td>
                <HashCell hash={c.root_hash} />
                <td>{formatUtc(c.published_at)}</td>
              </tr>
            ))}
          </DataTable>
        )}
      </PageState>
      {(before || data?.next) && (
        <div className="row">
          {before && <button type="button" className="btn-secondary" onClick={() => setFilter("before", "")}>First page</button>}
          {data?.next && <button type="button" className="btn-secondary" onClick={() => setFilter("before", String(data.next))}>Next page</button>}
        </div>
      )}
    </section>
  );
}
