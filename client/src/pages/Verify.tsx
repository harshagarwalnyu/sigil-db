// Screens 13, 14 and 16 (Harsh): a verifier opens or pastes a share link and sees
// the result. Each grade is checked in the browser against the published Merkle root.
// Layout is cards (not a table) so it reads well on a phone (screen 16).
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { checkGrade, type DisclosedGrade, type GradeCheck } from "../merkle";
import { useApi } from "../useApi";

interface Grade extends DisclosedGrade {
  course_code: string;
  title: string;
  credit_hours: number;
  term: string;
  version_no: number;
  university_name: string;
  published_at: string;
}

interface Result {
  proof: { organization: string; createdAt: string; expiresAt: string; status: string };
  grades: Grade[];
}

// Accepts a full share link (https://…/verify/<token>, with or without ?query, #hash
// or a trailing slash) or just the token itself.
function parseToken(raw: string): string {
  const text = raw.trim();
  let pathname = text;
  try {
    pathname = new URL(text).pathname;
  } catch {
    pathname = text.split(/[?#]/)[0];
  }
  const last = pathname.split("/").filter(Boolean).pop() ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className={ok ? "ok" : "error"}>
      {ok ? "✓" : "✗"} {label}
    </li>
  );
}

export function Verify() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [input, setInput] = useState(token ?? "");
  // Keep the box in sync when Back/Forward changes the token in the URL.
  useEffect(() => setInput(token ?? ""), [token]);
  // Bumped on every Verify click so re-checking the same link always asks the server again
  // (the proof may have been revoked or expired since the last check).
  const [attempt, setAttempt] = useState(0);
  const { data, error, loading } = useApi<Result>(
    token ? `/public/proofs/${encodeURIComponent(token)}` : null,
    attempt,
  );

  const [checks, setChecks] = useState<GradeCheck[] | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  // Run the cryptographic checks whenever a new result arrives.
  useEffect(() => {
    setChecks(null);
    setCheckError(null);
    if (!data || data.grades.length === 0) return;
    let cancelled = false;
    (async () => {
      const registry = await api<{ checkpoints: { checkpoint_id: number; root_hash: string }[] }>(
        "/public/checkpoints",
      );
      const roots = new Map(registry.checkpoints.map((c) => [c.checkpoint_id, c.root_hash]));
      const results = await Promise.all(data.grades.map((g) => checkGrade(g, roots)));
      if (!cancelled) setChecks(results);
    })().catch((e: Error) => !cancelled && setCheckError(e.message));
    return () => {
      cancelled = true;
    };
  }, [data]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setAttempt((n) => n + 1);
    navigate(`/verify/${encodeURIComponent(parseToken(input))}`);
  }

  async function share() {
    const url = window.location.href;
    if (navigator.share) {
      await navigator.share({ title: "Sigil grade proof", url }).catch(() => undefined);
    } else {
      try {
        await navigator.clipboard.writeText(url);
        setCopied("Link copied");
      } catch {
        setCopied("Copy the link from the address bar");
      }
      setTimeout(() => setCopied(null), 2500);
    }
  }

  const allVerified = checks !== null && checks.every((c) => c.leafOk && c.pathOk && c.registryOk);
  // The headline only says "Valid" once the browser checks have passed too.
  const headline = (r: Result) => {
    if (r.proof.status !== "Valid") return { text: r.proof.status, cls: "error" };
    if (checkError || (checks !== null && !allVerified)) return { text: "Failed verification", cls: "error" };
    if (checks === null) return { text: "Checking…", cls: "muted" };
    return { text: "Valid", cls: "ok" };
  };

  return (
    <section>
      <h1>Verify a proof</h1>
      <form className="row" onSubmit={onSubmit}>
        <input placeholder="Paste the share link or token" value={input} onChange={(e) => setInput(e.target.value)} />
        <button>Verify</button>
      </form>
      {loading && <p className="muted">Checking…</p>}
      {error && <p className="error">{error}</p>}
      {data && (
        <div className="card">
          <div className="result-head">
            <h2 className={headline(data).cls}>{headline(data).text}</h2>
            {token && (
              <button className="secondary" onClick={share}>
                {copied ?? "Share"}
              </button>
            )}
          </div>
          <p className="muted">
            Shared with {data.proof.organization} · expires {data.proof.expiresAt}
          </p>
          {data.grades.length > 0 && (
            <p className={checkError || (checks !== null && !allVerified) ? "error" : checks ? "ok" : "muted"}>
              {checkError
                ? `Couldn't run the checks: ${checkError}`
                : checks === null
                  ? "Checking hashes in your browser…"
                  : allVerified
                    ? checks.every((c) => c.signature === "demo")
                      ? "Every grade matches the Merkle root in the public registry. University signatures are demo placeholders, so this shows the data is consistent with what was published here, not independently signed."
                      : "Every grade matches the Merkle root in the public registry. University signatures were not verified."
                    : "Some grades failed the cryptographic check. Don't trust them."}
            </p>
          )}
          <div className="grade-cards">
            {data.grades.map((g, i) => (
              <article key={g.grade_id} className="grade-card">
                <div className="grade-top">
                  <div>
                    <strong>{g.course_code}</strong> {g.title}
                    <div className="muted">
                      {g.university_name} · {g.term} · {g.credit_hours} credits
                    </div>
                  </div>
                  <span className="grade-letter">{g.letter_grade}</span>
                </div>
                {checks?.[i] && (
                  <ul className="checks">
                    <Check ok={checks[i].leafOk} label="Grade data matches its hash" />
                    <Check ok={checks[i].pathOk} label={`Hash path leads to the root (${g.merkle_path.length} ${g.merkle_path.length === 1 ? "step" : "steps"})`} />
                    <Check
                      ok={checks[i].registryOk}
                      label={`Root is published in the registry (checkpoint v${g.version_no})`}
                    />
                    <li className="muted">
                      {checks[i].signature === "demo"
                        ? "• University signature: demo placeholder, not checked"
                        : "• University signature: not checked yet"}
                    </li>
                  </ul>
                )}
                <details>
                  <summary>Technical details</summary>
                  <p className="muted small">
                    The hash covers grade ID, student ID, course ID ({g.course_id}), letter grade and salt. The course
                    name and university shown above are labels from our database and are not part of the hash.
                  </p>
                  <p className="mono small">leaf {g.leaf_hash}</p>
                  <p className="mono small">root {g.root_hash}</p>
                </details>
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
