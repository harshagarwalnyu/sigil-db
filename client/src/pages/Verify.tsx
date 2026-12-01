// Screens 13, 14 and 16 (Harsh): a verifier opens or pastes a share link and sees
// the result. Each grade is checked in the browser against the published Merkle root
// and the university's Ed25519 signature.
// Layout: one plain-language verdict first (what a verifier came for), then the grades,
// then the technical detail behind disclosure widgets. Cards, not a table, so it reads
// well on a phone (screen 16).
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api } from "../api";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner } from "../components/PageState";
import { QrCode } from "../components/QrCode";
import { Skeleton } from "../components/Skeleton";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { copyText, formatUtc, parseUtcMs } from "../format";
import { checkGrade, type DisclosedGrade, type GradeCheck, type PublishedCheckpoint } from "../merkle";
import { parseProofInput, proofLink, readProofToken } from "../proofLink";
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
  proof: { organization: string; student?: string | null; createdAt: string; expiresAt: string; checkedAt: string; status: string };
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

type Registry = { checkpoints: PublishedCheckpoint[] };
const rawIssuerKeys = import.meta.env.VITE_ISSUER_KEYS;
const issuerKeys: Record<number, string> | undefined = rawIssuerKeys ? JSON.parse(rawIssuerKeys) : undefined;

export function proofCheckDelay(expiresAt: string, checkedAt: string, elapsed: number): number {
  const expiry = parseUtcMs(expiresAt);
  const checked = parseUtcMs(checkedAt);
  if (expiry === null || checked === null) return 0;
  return Math.max(0, Math.min(expiry - checked, 60_000) - elapsed);
}
type VerdictKind = "ok" | "warn" | "bad" | "info" | "revoked";
interface Verdict {
  kind: VerdictKind;
  headline: string;
  text: string;
  note?: string;
}

const icon: Record<VerdictKind, string> = { ok: "✓", warn: "!", bad: "✗", info: "…", revoked: "−" };

async function loadCheckpoints(ids: number[]): Promise<Map<number, PublishedCheckpoint>> {
  const unique = [...new Set(ids)];
  const checkpoints = new Map<number, PublishedCheckpoint>();
  for (let i = 0; i < unique.length; i += 50) {
    const result = await api<Registry>("/public/checkpoints?ids=" + unique.slice(i, i + 50).join(","));
    for (const c of result.checkpoints) checkpoints.set(c.checkpoint_id, c);
  }
  return checkpoints;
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
    case "untrusted":
      return <li className="muted">The signature matches the supplied key. The university key is unconfirmed.</li>;
    case "demo":
      return <li className="muted">• Not checked: university signature is a demo placeholder</li>;
    default:
      return <li className="muted">• Not checked: this browser cannot verify Ed25519 signatures, or the signature is not available</li>;
  }
}

// One line per grade: the outcome in words, with the individual checks one click away.
function GradeOutcome({ check }: { check: GradeCheck }) {
  const failed = [
    !check.leafOk && "grade data does not match its hash",
    !check.pathOk && "hash path does not lead to the root",
    !check.registryOk && "root is not in the registry",
    check.signature === "invalid" && "signature does not verify",
  ].filter(Boolean);
  if (failed.length > 0) {
    return (
      <p className="grade-outcome error">
        <span aria-hidden="true">✗ </span>Does not match: {failed.join(", ")}
      </p>
    );
  }
  return (
    <p className="grade-outcome ok">
      <span aria-hidden="true">✓ </span>Matches the published record
      {check.signature === "untrusted" && <span className="muted"> (unconfirmed university key)</span>}
      {(check.signature === "demo" || check.signature === "unsupported") && <span className="muted"> (signature not checked)</span>}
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
    const parsed = parseProofInput(input);
    if (!parsed) {
      setInputError("Paste the proof link that you received, or the last part of it.");
      return;
    }
    setInputError(null);
    // The state makes re-checking the same link ask the server again (it may have been revoked since).
    navigate(proofLink(parsed), { state: { at: Date.now() } });
  }

  return (
    <form className="card field proof-form" onSubmit={onSubmit} noValidate>
      <label htmlFor="proof-input">Proof link</label>
      <p id="proof-hint" className="muted small">
        Paste the proof link that the student sent to you. For example: {window.location.origin}{proofLink("demo-token-1")}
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
        <p id="proof-error" className="error" role="alert">
          {inputError}
        </p>
      )}
    </form>
  );
}

export function Verify() {
  useDocumentTitle("Verify a proof");
  // The token is in the URL fragment (#t=...), which browsers never send to a server.
  const location = useLocation();
  const token = readProofToken(location.hash);
  // Each "Check proof" click navigates with a fresh timestamp, so re-checking the same
  // link asks the server again (it may have been revoked or expired since).
  const navState = location.state as { at?: number } | null;
  const navigateTo = useNavigate();
  // "Try again" is a new check: a fresh key drops the old verdict while the new lookup runs.
  const checkAgain = () =>
    navigateTo(location.pathname + location.hash, { replace: true, state: { at: Date.now() } });
  const [refresh, setRefresh] = useState(0);
  const lookup = useMemo(() => ({ method: "POST", body: { token } }), [token, refresh]);
  const startedAt = useMemo(() => performance.now(), [lookup, navState?.at]);
  const { data, apiError, loading } = useApi<Result>(
    token ? "/public/proofs/lookup" : null,
    navState?.at ?? 0,
    lookup,
  );

  useEffect(() => {
    if (!token) return;
    const recheck = () => setRefresh((n) => n + 1);
    const onReturn = () => {
      if (document.visibilityState === "visible") recheck();
    };
    document.addEventListener("visibilitychange", onReturn);
    const delay = data?.proof.status === "Valid"
      ? proofCheckDelay(data.proof.expiresAt, data.proof.checkedAt, performance.now() - startedAt)
      : null;
    const timer = delay === null ? undefined : window.setTimeout(recheck, Math.max(250, delay));
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.clearTimeout(timer);
    };
  }, [token, data, startedAt]);

  const [checkState, setCheckState] = useState<CheckState | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  // Run the cryptographic checks whenever a new result arrives.
  useEffect(() => {
    if (!data || data.grades.length === 0) return;
    let cancelled = false;
    setCheckState({ forData: data, checks: null, error: null });
    (async () => {
      const checkpoints = await loadCheckpoints(data.grades.map((g) => g.checkpoint_id));
      const results = await Promise.all(data.grades.map((g) => checkGrade(g, checkpoints, issuerKeys)));
      if (!cancelled) setCheckState({ forData: data, checks: results, error: null });
    })().catch((e: Error) => !cancelled && setCheckState({ forData: data, checks: null, error: e.message }));
    return () => {
      cancelled = true;
    };
  }, [data]);

  const current = checkState && checkState.forData === data ? checkState : null;
  const checks = current?.checks ?? null;
  const checkError = current?.error ?? null;

  const shareUrl = token ? `${window.location.origin}${proofLink(token)}` : "";

  function flash(text: string) {
    setCopied(text);
    setTimeout(() => setCopied(null), 2500);
  }

  async function share() {
    if (navigator.share) {
      await navigator.share({ title: "Sigil grade proof", url: shareUrl }).catch(() => undefined);
    } else {
      flash((await copyText(shareUrl)) ? "Proof link copied" : "Copy the proof link from the address bar");
    }
  }

  async function copyLink() {
    flash((await copyText(shareUrl)) ? "Proof link copied" : "Copy the proof link from the address bar");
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
          kind: "revoked",
          headline: "Proof link revoked",
          text: "The student revoked this proof link, so the grades are hidden. Ask the student for a new proof link.",
        };
      case "Expired":
        return {
          kind: "warn",
          headline: "Proof link expired",
          text: "A proof link stops working after its expiry date. Ask the student for a new proof link.",
        };
      case "Invalid or outdated grades":
        return {
          kind: "bad",
          headline: "Invalid or outdated proof",
          text: "The proof does not match the current record. A grade can be corrected, or the proof link can change during the check. Ask the student for a new proof link.",
        };
      default:
        return { kind: "bad", headline: r.proof.status, text: "This proof cannot be shown." };
    }
    if (n === 0) return { kind: "info", headline: "No grades disclosed", text: "This proof link has no grades." };
    if (checkError)
      return { kind: "bad", headline: "The check did not finish", text: `An error occurred in your browser: ${checkError}` };
    if (checks === null)
      return { kind: "info", headline: "Checking…", text: "Your browser calculates each hash and signature again." };
    if (!merkleOk)
      return {
        kind: "bad",
        headline: "Invalid proof",
        text: "At least one grade does not match the grade that the university published. The details below show which grade.",
      };
    if (anyBadSig)
      return {
        kind: "bad",
        headline: "Invalid proof",
        text: "The grades match the registry, but the signature of the university does not verify.",
      };
    if (allSigned)
      return {
        kind: "ok",
        headline: "Valid proof",
        text: n === 1
          ? `This grade${who} matches the grade that ${issuer} published and signed. It is not changed.`
          : `These ${n} grades${who} match the grades that ${issuer} published and signed. They are not changed.`,
        note: issuerKeys === undefined ? "Signature checked using the university key from the Sigil registry." : undefined,
      };
    if (!demoKey && checks.some((check) => check.signature === "untrusted"))
      return {
        kind: "warn",
        headline: "University key unconfirmed",
        text: "The grades match the registry and the signature matches the supplied key.",
      };
    return {
      kind: "ok",
      headline: "Matches the published record",
      text: n === 1
        ? `This grade${who} matches the grade in the Sigil registry. It is not changed.`
        : `These ${n} grades${who} match the grades in the Sigil registry. They are not changed.`,
      note: demoKey
        ? "Demo site: the signatures use a public demo key. They cannot show which university signed."
        : "This browser could not check some university signatures.",
    };
  }

  const due = data?.proof.status === "Valid" &&
    proofCheckDelay(data.proof.expiresAt, data.proof.checkedAt, performance.now() - startedAt) === 0;
  const v = data && !due ? verdict(data) : null;

  return (
    <section className="verify">
      <PageHeader title="Verify a proof" subtitle="Your browser checks the grades, registry and signatures." />
      {!token && (
        <>
          <ProofForm initial="" autoFocus />
          <p className="muted">
            No proof link? <Link to={proofLink("demo-token-1")}>Open the sample proof</Link> to see an example of a check.
          </p>
        </>
      )}
      {(loading || due) && <Skeleton variant="card" />}
      {apiError && <ErrorBanner error={apiError} onRetry={checkAgain} />}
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
              <button type="button" className="btn-secondary" onClick={checkAgain}>
                Try again
              </button>
            )}
            <p className="verdict-meta">
              {data.proof.student && (
                <>
                  Name on record: <strong>{data.proof.student}</strong> ·{" "}
                </>
              )}
              Shared with {data.proof.organization} · proof link expires {formatUtc(data.proof.expiresAt)} · last check {formatUtc(data.proof.checkedAt)}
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
                      <summary>How this grade was checked</summary>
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
                        . The hash covers grade ID, student ID, course ID ({g.course_id}), letter grade, and salt. The
                        course name and university name are labels from our database. They are not in the hash.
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
                <summary>How Sigil checks a proof</summary>
                <ol>
                  <li>Sigil hashes each grade with a secret salt. This browser calculates the hash again.</li>
                  <li>The sibling hashes in the proof link lead from that hash to one root (a Merkle tree).</li>
                  <li>The root must be the root that the university published for the term in the public registry.</li>
                  <li>The browser uses the public key of the university to check the Ed25519 signature on the root.</li>
                </ol>
                <p className="muted">
                  If a person changes a grade, its hash changes. The root also changes. The check then fails.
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
                  Copy proof link
                </button>
                <span className="muted" role="status">
                  {copied ?? ""}
                </span>
              </div>
              <details>
                <summary>Show QR code</summary>
                <QrCode value={shareUrl} alt={`QR code for this proof link: ${shareUrl}`} />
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
