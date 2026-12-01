// Screens 13, 14 and 16 (Harsh): a verifier opens or pastes a share link and sees
// the result. Each grade is checked in the browser against the published Merkle root
// and the university's Ed25519 signature.
// Layout: one plain-language verdict first (what a verifier came for), then the grades,
// then the technical detail behind disclosure widgets. Cards, not a table, so it reads
// well on a phone (screen 16).
import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner } from "../components/PageState";
import { QrCode } from "../components/QrCode";
import { Skeleton } from "../components/Skeleton";
import { copyText, formatUtc } from "../format";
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
  proof: { organization: string; student?: string | null; createdAt: string; expiresAt: string; status: string };
  grades: Grade[];
  signingKey?: "demo" | "configured";
}

// Browser check results, tied to the response they were computed for so a newer
// response never shows an older proof's checks.
interface CheckState {
  forData: Result;
  checks: GradeCheck[] | null;
  error: string | null;
}

type Registry = { checkpoints: { checkpoint_id: number; root_hash: string }[] };
type VerdictKind = "ok" | "warn" | "bad" | "info";
interface Verdict {
  kind: VerdictKind;
  headline: string;
  text: string;
  note?: string;
}

const icon: Record<VerdictKind, string> = { ok: "✓", warn: "!", bad: "✗", info: "…" };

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

// Only the checkpoints this proof needs (server caps ?ids at 50); falls back to the
// full registry if the answer doesn't include them (e.g. an older server).
async function loadRoots(ids: number[]): Promise<Map<number, string>> {
  const unique = Array.from(new Set(ids)).sort((a, b) => a - b);
  const toMap = (r: Registry) => new Map(r.checkpoints.map((c) => [c.checkpoint_id, c.root_hash]));
  if (unique.length > 0 && unique.length <= 50) {
    const some = toMap(await api<Registry>(`/public/checkpoints?ids=${unique.join(",")}`));
    if (unique.every((id) => some.has(id))) return some;
  }
  return toMap(await api<Registry>("/public/checkpoints"));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className={ok ? "ok" : "error"}>
      <span aria-hidden="true">{ok ? "✓" : "✗"}</span> <span className="check-word">{ok ? "Passed" : "Failed"}:</span>{" "}
      {label}
    </li>
  );
}

function SignatureLine({ check }: { check: GradeCheck }) {
  switch (check.signature) {
    case "valid":
      return <Check ok label="University signature is valid (Ed25519)" />;
    case "invalid":
      return <Check ok={false} label="University signature does not match this checkpoint" />;
    case "demo":
      return <li className="muted">• Not checked: university signature is a demo placeholder</li>;
    default:
      return <li className="muted">• Not checked: this browser can't verify Ed25519 signatures, or the signature was not provided</li>;
  }
}

// One line per grade: the outcome in words, with the individual checks one click away.
function GradeOutcome({ check }: { check: GradeCheck }) {
  const failed = [
    !check.leafOk && "grade data doesn't match its hash",
    !check.pathOk && "hash path doesn't lead to the root",
    !check.registryOk && "root isn't in the registry",
    check.signature === "invalid" && "signature doesn't verify",
  ].filter(Boolean);
  if (failed.length > 0) {
    return (
      <p className="grade-outcome error">
        <span aria-hidden="true">✗ </span>Doesn't match: {failed.join(", ")}
      </p>
    );
  }
  return (
    <p className="grade-outcome ok">
      <span aria-hidden="true">✓ </span>Matches the published record
      {check.signature !== "valid" && <span className="muted"> (signature not checked)</span>}
    </p>
  );
}

function ProofForm({ initial, autoFocus }: { initial: string; autoFocus?: boolean }) {
  const navigate = useNavigate();
  const [input, setInput] = useState(initial);
  const [inputError, setInputError] = useState<string | null>(null);
  // Keep the box in sync when Back/Forward changes the token in the URL.
  useEffect(() => setInput(initial), [initial]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const parsed = parseToken(input);
    if (!parsed) {
      setInputError("Paste the link you were sent, or its last part.");
      return;
    }
    setInputError(null);
    // The state makes re-checking the same link ask the server again (it may have been revoked since).
    navigate(`/verify/${encodeURIComponent(parsed)}`, { state: { at: Date.now() } });
  }

  return (
    <form className="field" onSubmit={onSubmit} noValidate>
      <label htmlFor="proof-input">Proof link</label>
      <p id="proof-hint" className="muted small">
        Paste the link the student sent you, for example {window.location.origin}/verify/demo-token-1
      </p>
      <div className="row">
        <input
          id="proof-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-describedby={inputError ? "proof-hint proof-error" : "proof-hint"}
          aria-invalid={inputError ? true : undefined}
          autoFocus={autoFocus}
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit">Check proof</button>
        {!initial && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => navigate("/verify/demo-token-1", { state: { at: Date.now() } })}
          >
            Try demo proof
          </button>
        )}
      </div>
      {inputError && (
        <p id="proof-error" className="error">
          {inputError}
        </p>
      )}
    </form>
  );
}

export function Verify() {
  const { token } = useParams();
  // Each "Check proof" click navigates with a fresh timestamp, so re-checking the same
  // link asks the server again (it may have been revoked or expired since).
  const navState = useLocation().state as { at?: number } | null;
  const { data, apiError, loading, reload } = useApi<Result>(
    token ? `/public/proofs/${encodeURIComponent(token)}` : null,
    navState?.at ?? 0,
  );

  const [checkState, setCheckState] = useState<CheckState | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  // Run the cryptographic checks whenever a new result arrives.
  useEffect(() => {
    if (!data || data.grades.length === 0) return;
    let cancelled = false;
    setCheckState({ forData: data, checks: null, error: null });
    (async () => {
      const roots = await loadRoots(data.grades.map((g) => g.checkpoint_id));
      const results = await Promise.all(data.grades.map((g) => checkGrade(g, roots)));
      if (!cancelled) setCheckState({ forData: data, checks: results, error: null });
    })().catch((e: Error) => !cancelled && setCheckState({ forData: data, checks: null, error: e.message }));
    return () => {
      cancelled = true;
    };
  }, [data]);

  const current = checkState && checkState.forData === data ? checkState : null;
  const checks = current?.checks ?? null;
  const checkError = current?.error ?? null;

  const shareUrl = token ? `${window.location.origin}/verify/${encodeURIComponent(token)}` : "";

  function flash(text: string) {
    setCopied(text);
    setTimeout(() => setCopied(null), 2500);
  }

  async function share() {
    if (navigator.share) {
      await navigator.share({ title: "Sigil grade proof", url: shareUrl }).catch(() => undefined);
    } else {
      flash((await copyText(shareUrl)) ? "Link copied" : "Copy the link from the address bar");
    }
  }

  async function copyLink() {
    flash((await copyText(shareUrl)) ? "Link copied" : "Copy the link from the address bar");
  }

  const merkleOk = checks !== null && checks.every((c) => c.leafOk && c.pathOk && c.registryOk);
  const anyBadSig = checks !== null && checks.some((c) => c.signature === "invalid");
  // Signatures made with the public demo key prove nothing about who signed.
  const demoKey = data?.signingKey === "demo";
  const sigsValid = checks !== null && checks.every((c) => c.signature === "valid");
  const allSigned = sigsValid && !demoKey;

  // "Verified" only when every Merkle check passes and every signature verifies with a
  // configured key; demo or uncheckable signatures only show the data matches our registry.
  function verdict(r: Result): Verdict {
    const n = r.grades.length;
    // The hash binds the student ID; the name is a label from our records (shown separately).
    const ids = Array.from(new Set(r.grades.map((g) => g.student_id)));
    const who = ids.length === 1 ? ` for student ID ${ids[0]}` : "";
    const universities = Array.from(new Set(r.grades.map((g) => g.university_name)));
    const issuer = universities.length === 1 ? universities[0] : "the university";
    switch (r.proof.status) {
      case "Valid":
        break;
      case "Revoked":
        return {
          kind: "bad",
          headline: "This link was withdrawn",
          text: "The student revoked this proof link, so its grades are hidden. Ask them for a new link.",
        };
      case "Expired":
        return {
          kind: "warn",
          headline: "This link has expired",
          text: "Proof links stop working after their expiry date. Ask the student for a new link.",
        };
      case "Invalid or outdated grades":
        return {
          kind: "warn",
          headline: "This proof can't be confirmed",
          text: "It no longer matches the current record: a grade may have been corrected, or the link changed while we checked. Ask the student for a new link.",
        };
      default:
        return { kind: "bad", headline: r.proof.status, text: "This proof can't be shown." };
    }
    if (n === 0) return { kind: "info", headline: "No grades disclosed", text: "This link doesn't include any grades." };
    if (checkError)
      return { kind: "bad", headline: "Couldn't finish the check", text: `Something went wrong in your browser: ${checkError}` };
    if (checks === null)
      return { kind: "info", headline: "Checking…", text: "Recomputing every hash and signature in your browser." };
    if (!merkleOk)
      return {
        kind: "bad",
        headline: "Don't trust these grades",
        text: "At least one grade doesn't match what the university published. The details below show which.",
      };
    if (anyBadSig)
      return {
        kind: "bad",
        headline: "Don't trust these grades",
        text: "The grades match the registry, but the university's signature on it doesn't verify.",
      };
    if (allSigned)
      return {
        kind: "ok",
        headline: "Verified",
        text: n === 1
          ? `This grade${who} matches what ${issuer} published and signed, and hasn't been changed since.`
          : `These ${n} grades${who} match what ${issuer} published and signed, and haven't been changed since.`,
      };
    return {
      kind: "ok",
      headline: "Matches the published record",
      text: n === 1
        ? `This grade${who} matches what was published in Sigil's registry and hasn't been changed since.`
        : `These ${n} grades${who} match what was published in Sigil's registry and haven't been changed since.`,
      note: sigsValid
        ? "Demo site: signatures use a public demo key, so they can't prove which university signed."
        : "Some university signatures couldn't be checked (demo placeholders, or this browser doesn't support Ed25519).",
    };
  }

  const v = data ? verdict(data) : null;

  return (
    <section>
      <PageHeader title="Verify a proof" subtitle="Checks run in your browser, so you don't have to trust our server." />
      {!token && (
        <>
          <ProofForm initial="" autoFocus />
          <p className="muted">
            No link yet? <Link to="/verify/demo-token-1">Open the sample proof</Link> to see what a check looks like.
          </p>
        </>
      )}
      {loading && <Skeleton variant="card" />}
      {apiError && <ErrorBanner error={apiError} onRetry={reload} />}
      {data && v && (
        <>
          <div className={`verdict verdict-${v.kind}`}>
            <h2>
              <span className="verdict-icon" aria-hidden="true">
                {icon[v.kind]}
              </span>
              {v.headline}
            </h2>
            <p>{v.text}</p>
            {v.note && <p className="verdict-note">{v.note}</p>}
            {checkError && (
              <button type="button" className="btn-secondary" onClick={reload}>
                Try again
              </button>
            )}
            <p className="verdict-meta">
              {data.proof.student && (
                <>
                  Name on record: <strong>{data.proof.student}</strong> ·{" "}
                </>
              )}
              Shared with {data.proof.organization} · link expires {formatUtc(data.proof.expiresAt)}
            </p>
          </div>
          <p className="sr-only" role="status" aria-atomic="true">
            Result: {v.headline}. {v.note ?? ""}
          </p>

          {data.grades.length > 0 && (
            <>
              <h2 className="section-title">{plural(data.grades.length, "grade")} in this proof</h2>
              <div className="grade-cards">
                {data.grades.map((g, i) => (
                  <article key={g.grade_id} className="grade-card">
                    <div className="grade-top">
                      <div>
                        <h3 className="grade-course">
                          {g.course_code}: {g.title}
                        </h3>
                        <div className="muted">
                          {g.university_name} · {g.term} · {plural(g.credit_hours, "credit")}
                        </div>
                      </div>
                      <span className="grade-letter" aria-label={`Grade ${g.letter_grade}`}>
                        {g.letter_grade}
                      </span>
                    </div>
                    {checks?.[i] ? (
                      <GradeOutcome check={checks[i]} />
                    ) : (
                      <p className="grade-outcome muted">{checkError ? "Not checked" : "Checking…"}</p>
                    )}
                    <details>
                      <summary>How we checked this grade</summary>
                      {checks?.[i] && (
                        <ul className="checks">
                          <Check ok={checks[i].leafOk} label="Grade data matches its hash" />
                          <Check
                            ok={checks[i].pathOk}
                            label={`Hash path leads to the root (${plural(g.merkle_path.length, "step")})`}
                          />
                          <Check ok={checks[i].registryOk} label="Root is published in the registry" />
                          <SignatureLine check={checks[i]} />
                        </ul>
                      )}
                      <p className="muted small">
                        Sealed {formatUtc(g.published_at)} in{" "}
                        <Link
                          to={`/registry?university=${g.university_id ?? ""}&term=${encodeURIComponent(g.checkpoint_term ?? g.term)}`}
                        >
                          checkpoint v{g.version_no} for {g.checkpoint_term ?? g.term}
                        </Link>
                        . The hash covers grade ID, student ID, course ID ({g.course_id}), letter grade and salt; the
                        course name and university are labels from our database, not part of the hash.
                      </p>
                      <p className="mono small hash">leaf {g.leaf_hash}</p>
                      <p className="mono small hash">root {g.root_hash}</p>
                      {checks?.[i]?.keyFingerprint && (
                        <p className="mono small hash">university key fingerprint {checks[i].keyFingerprint}</p>
                      )}
                    </details>
                  </article>
                ))}
              </div>
              <details className="explainer">
                <summary>How does Sigil check a proof?</summary>
                <ol>
                  <li>Each grade is hashed together with a secret salt, and the hash is recomputed here.</li>
                  <li>The sibling hashes in the link lead from that hash up to one root (a Merkle tree).</li>
                  <li>That root must be the one the university published for the term, in the public registry.</li>
                  <li>The university's Ed25519 signature on the root is checked with its public key.</li>
                </ol>
                <p className="muted">
                  If any grade had been edited, its hash, and so the root, would change and the check would fail.
                </p>
              </details>
            </>
          )}

          {token && (
            <div className="share-panel">
              <h2 className="section-title">Share this proof</h2>
              <div className="share-buttons">
                <button type="button" className="btn-secondary" onClick={share}>
                  Share
                </button>
                <button type="button" className="btn-secondary" onClick={copyLink}>
                  Copy link
                </button>
                <span className="muted" role="status">
                  {copied ?? ""}
                </span>
              </div>
              <details>
                <summary>Show QR code</summary>
                <QrCode value={shareUrl} alt={`QR code linking to this proof: ${shareUrl}`} />
              </details>
            </div>
          )}
        </>
      )}
      {token && (
        <details className="other-proof">
          <summary>Check a different proof</summary>
          <ProofForm initial={token} />
        </details>
      )}
    </section>
  );
}
