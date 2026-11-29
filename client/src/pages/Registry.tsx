// Screen 15 (Harsh): public list of published Merkle checkpoints, filterable by term.
import { useState } from "react";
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

export function Registry() {
  const [term, setTerm] = useState("");
  const path = `/public/checkpoints${term ? `?term=${encodeURIComponent(term)}` : ""}`;
  const { data, error, loading } = useApi<{ checkpoints: Checkpoint[] }>(path);

  return (
    <section>
      <h1>Checkpoint registry</h1>
      <div className="row">
        <input placeholder="Filter by term, e.g. Fall 2025" value={term} onChange={(e) => setTerm(e.target.value)} />
      </div>
      {loading && <p className="muted">Loading…</p>}
      {error && <p className="error">{error}</p>}
      {data && data.checkpoints.length === 0 && <p className="muted">No checkpoints match this term.</p>}
      {data && data.checkpoints.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>University</th>
              <th>Term</th>
              <th>Version</th>
              <th>Grades</th>
              <th>Root hash</th>
              <th>Published</th>
            </tr>
          </thead>
          <tbody>
            {data.checkpoints.map((c) => (
              <tr key={c.checkpoint_id}>
                <td>{c.university_name}</td>
                <td>{c.term}</td>
                <td>v{c.version_no}</td>
                <td>{c.leaf_count}</td>
                <td className="mono" title={c.root_hash}>
                  {c.root_hash.slice(0, 16)}…
                </td>
                <td>{c.published_at}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
