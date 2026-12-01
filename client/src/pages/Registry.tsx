// Screen 15 (Harsh): public list of published Merkle checkpoints, filterable by
// university, term, and root hash prefix. Filters live in the URL so links are shareable.
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { DemoDataNote } from "../demo";
import { copyText, formatUtc, compareTerms } from "../format";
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
  // The whole registry is small and cached for 30s, so it is filtered here.
  const { data, apiError, loading, reload } = useApi<{ checkpoints: Checkpoint[] }>("/public/checkpoints");

  const universities = useMemo(() => {
    const seen = new Map<number, string>();
    data?.checkpoints.forEach((c) => seen.set(c.university_id, c.university_name));
    return Array.from(seen, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [data]);
  const terms = useMemo(
    () => Array.from(new Set(data?.checkpoints.map((c) => c.term) ?? [])).sort(compareTerms).reverse(),
    [data],
  );

  function setFilter(key: "university" | "term" | "q", value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  const normalizedQ = hashQuery.trim().toLowerCase();
  const filtered = data?.checkpoints.filter(
    (c) =>
      (!university || String(c.university_id) === university) &&
      (!term || c.term === term) &&
      (!normalizedQ ||
        c.root_hash.toLowerCase().includes(normalizedQ) ||
        c.university_name.toLowerCase().includes(normalizedQ)),
  );
  const filtering = Boolean(university || term || hashQuery.trim());

  return (
    <section>
      <PageHeader
        title="Checkpoint registry"
        subtitle="The Merkle root of each sealed term, published and signed by the university. A proof is valid only if its root is in this list."
      />
      <DemoDataNote />
      <div className="filters" role="group" aria-label="Filter checkpoints">
        <label>
          University
          <select value={university} onChange={(e) => setFilter("university", e.target.value)}>
            <option value="">All universities</option>
            {university && !universities.some((u) => String(u.id) === university) && (
              <option value={university}>University #{university} (no checkpoints)</option>
            )}
            {universities.map((u) => (
              <option key={u.id} value={String(u.id)}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Term
          <select value={term} onChange={(e) => setFilter("term", e.target.value)}>
            <option value="">All terms</option>
            {term && !terms.includes(term) && <option value={term}>{term} (no checkpoints)</option>}
            {terms.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          Root hash or university
          <input
            type="search"
            value={hashQuery}
            onChange={(e) => setFilter("q", e.target.value)}
            placeholder="Start of the root hash, or a name"
          />
        </label>
        {filtering && (
          <button type="button" className="btn-secondary" onClick={() => setParams({}, { replace: true })}>
            Clear filters
          </button>
        )}
      </div>
      {filtered && (
        <p className="muted" role="status">
          Showing {filtered.length} of {data!.checkpoints.length} checkpoints
        </p>
      )}
      <PageState
        loading={loading}
        error={apiError}
        data={filtered ? { checkpoints: filtered } : null}
        onRetry={reload}
        isEmpty={(d) => d.checkpoints.length === 0}
        empty={{
          title: filtering ? "No checkpoints match these filters" : "No checkpoints are published",
          hint: filtering ? "Clear the filters to see all checkpoints." : undefined,
        }}
      >
        {(d) => (
          <DataTable
            caption="Published Merkle checkpoints, newest term first within each university"
            columns={["University", "Term", "Version", "Grades", "Root hash", "Published"]}
            numericColumns={[2, 3]}
            grow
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
    </section>
  );
}
