// Screen 15 (Harsh): public list of published Merkle checkpoints, filterable by term.
import { useEffect, useState } from "react";
import { DataTable } from "../components/DataTable";
import { PageHeader } from "../components/PageHeader";
import { PageState } from "../components/PageState";
import { copyText, formatUtc } from "../format";
import { useApi } from "../useApi";

interface Checkpoint {
  checkpoint_id: number;
  university_name: string;
  term: string;
  version_no: number;
  root_hash: string;
  leaf_count: number;
  published_at: string;
}

// Short hash with a keyboard-operable Copy button and a reveal for the full value.
function HashCell({ hash }: { hash: string }) {
  const [note, setNote] = useState<string | null>(null);
  async function copy() {
    setNote((await copyText(hash)) ? "Copied" : "Copy failed");
    setTimeout(() => setNote(null), 2000);
  }
  return (
    <td>
      <details>
        <summary className="mono">{hash.slice(0, 16)}…</summary>
        <span className="mono small">{hash}</span>
      </details>
      <button type="button" className="btn-link small" onClick={copy} aria-label={`Copy root hash ${hash.slice(0, 16)}`}>
        {note ?? "Copy"}
      </button>
      <span className="sr-only" aria-live="polite">
        {note ?? ""}
      </span>
    </td>
  );
}

export function Registry() {
  const [term, setTerm] = useState("");
  const path = `/public/checkpoints${term ? `?term=${encodeURIComponent(term)}` : ""}`;
  const { data, apiError, loading, reload } = useApi<{ checkpoints: Checkpoint[] }>(path);

  // Terms seen so far feed the filter's suggestion list.
  const [knownTerms, setKnownTerms] = useState<string[]>([]);
  useEffect(() => {
    if (!data) return;
    setKnownTerms((prev) => Array.from(new Set([...prev, ...data.checkpoints.map((c) => c.term)])).sort());
  }, [data]);

  return (
    <section>
      <PageHeader title="Checkpoint registry" subtitle="Every sealed term's Merkle root, as published by the university." />
      <div className="field">
        <label htmlFor="term-filter">Filter by term</label>
        <div className="row">
          <input
            id="term-filter"
            list="known-terms"
            placeholder="e.g. Fall 2025"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
          {term && (
            <button type="button" className="btn-secondary" onClick={() => setTerm("")}>
              Clear filter
            </button>
          )}
        </div>
        <datalist id="known-terms">
          {knownTerms.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
      </div>
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.checkpoints.length === 0}
        empty={{
          title: term ? "No checkpoints match this term" : "No checkpoints published yet",
          hint: term ? "Check the spelling, or clear the filter to see every term." : undefined,
        }}
      >
        {(d) => (
          <DataTable
            caption="Published Merkle checkpoints"
            columns={["University", "Term", "Version", "Grades", "Root hash", "Published"]}
          >
            {d.checkpoints.map((c) => (
              <tr key={c.checkpoint_id}>
                <td>{c.university_name}</td>
                <td>{c.term}</td>
                <td>v{c.version_no}</td>
                <td>{c.leaf_count}</td>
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
