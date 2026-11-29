// Screens 13, 14 and 16 (Harsh): a verifier opens or pastes a share link and sees
// the result. Each grade is checked in the browser against the published Merkle root
// and the university's Ed25519 signature.
// Layout is cards (not a table) so it reads well on a phone (screen 16).
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner } from "../components/PageState";
import { QrCode } from "../components/QrCode";
import { Skeleton } from "../components/Skeleton";
import { StatusBanner, type BannerKind } from "../components/StatusBanner";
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
  proof: { organization: string; createdAt: string; expiresAt: string; status: string };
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

export function Verify() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [input, setInput] = useState(token ?? "");
  const [inputError, setInputError] = useState<string | null>(null);
  // Keep the box in sync when Back/Forward changes the token in the URL.
  useEffect(() => setInput(token ?? ""), [token]);
  // Bumped on every Verify click so re-checking the same link always asks the server again
  // (the proof may have been revoked or expired since the last check).
  const [attempt, setAttempt] = useState(0);
  const { data, apiError, loading, reload } = useApi<Result>(
    token ? `/public/proofs/${encodeURIComponent(token)}` : null,
    attempt,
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

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const parsed = parseToken(input);
    if (!parsed) {
      setInputError("Paste a share link or token first.");
      return;
    }
    setInputError(null);
    setAttempt((n) => n + 1);
    navigate(`/verify/${encodeURIComponent(parsed)}`);
  }

  const shareUrl = token ? `${window.location.origin}/verify/${encodeURIComponent(token)}` : "";

  function flash(text: string) {
    setCopied(text);
    setTimeout(() => setCopied(null), 2500);
  }

  async function share() {
    const url = window.location.href;
    if (navigator.share) {
      await navigator.share({ title: "Sigil grade proof", url }).catch(() => undefined);
    } else {
      flash((await copyText(url)) ? "Link copied" : "Copy the link from the address bar");
    }
  }

  async function copyLink() {
    flash((await copyText(shareUrl)) ? "Link copied" : "Copy the link from the address bar");
  }

  const merkleOk = checks !== null && checks.every((c) => c.leafOk && c.pathOk && c.registryOk);
  const anyBadSig = checks !== null && checks.some((c) => c.signature === "invalid");
  // Signatures made with the public demo key prove nothing about who signed.
  const demoKey = data?.signingKey === "demo";
  const allSigned = checks !== null && checks.every((c) => c.signature === "valid") && !demoKey;
  const failed = !!checkError || (checks !== null && (!merkleOk || anyBadSig));

  // "Valid" only when every Merkle check passes and every signature verifies;
  // demo or uncheckable signatures only show that the data matches our registry.
  const headline = (r: Result) => {
    if (r.proof.status !== "Valid") return { text: r.proof.status, cls: "error" };
    if (r.grades.length === 0) return { text: "No grades disclosed", cls: "muted" };
    if (failed) return { text: "Failed verification", cls: "error" };
    if (checks === null) return { text: "Checking…", cls: "muted" };
    if (allSigned) return { text: "Valid", cls: "ok" };
    return { text: "Matches the Sigil registry", cls: "ok" };
  };

  const summary = (): { kind: BannerKind; text: string } => {
    if (checkError) return { kind: "error", text: `Couldn't run the checks: ${checkError}` };
    if (checks === null) return { kind: "info", text: "Checking hashes and signatures in your browser…" };
    if (!merkleOk) return { kind: "error", text: "Some grades failed the cryptographic check. Don't trust them." };
    if (anyBadSig)
      return {
        kind: "error",
        text: "The grades match the registry, but a university signature does not verify. Don't trust this proof.",
      };
    if (demoKey && checks.every((c) => c.signature === "valid"))
      return {
        kind: "info",
        text: "Every grade matches the Merkle root in the public registry and its Ed25519 signature checks out, but this site signs with the public demo key, so the signature doesn't prove which university signed it.",
      };
    if (allSigned)
      return {
        kind: "success",
        text: "Every grade matches the Merkle root in the public registry, and each root carries a valid Ed25519 signature from the university key.",
      };
    if (checks.every((c) => c.signature === "demo"))
      return {
        kind: "info",
        text: "Every grade matches the Merkle root in the public registry. University signatures are demo placeholders, so this shows the data is consistent with what was published here, not independently signed.",
      };
    return {
      kind: "info",
      text: "Every grade matches the Merkle root in the public registry. Some university signatures couldn't be checked (demo placeholders, or this browser doesn't support Ed25519).",
    };
  };

  return (
    <section>
      <PageHeader title="Verify a proof" subtitle="Checks run in your browser, so you don't have to trust our server." />
      <form className="field" onSubmit={onSubmit} noValidate>
        <label htmlFor="proof-input">Share link or token</label>
        <p id="proof-hint" className="muted small">
          For example https://sigil.example/verify/demo-token-1, or just demo-token-1
        </p>
        <div className="row">
          <input
            id="proof-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-describedby={inputError ? "proof-hint proof-error" : "proof-hint"}
            aria-invalid={inputError ? true : undefined}
          />
          <button type="submit">Verify</button>
        </div>
        {inputError && (
          <p id="proof-error" className="error">
            {inputError}
          </p>
        )}
      </form>
      {loading && <Skeleton variant="card" />}
      {apiError && <ErrorBanner error={apiError} onRetry={reload} />}
      {data && (
        <div className="card">
          <div className="result-head">
            <h2 className={headline(data).cls}>{headline(data).text}</h2>
            {token && (
              <div className="share-tools">
                <QrCode value={shareUrl} alt={`QR code linking to this proof: ${shareUrl}`} />
                <div className="share-buttons">
                  <button type="button" className="btn-secondary" onClick={share}>
                    Share
                  </button>
                  <button type="button" className="btn-secondary" onClick={copyLink}>
                    Copy link
                  </button>
                  <span className="small muted" role="status">
                    {copied ?? ""}
                  </span>
                </div>
              </div>
            )}
          </div>
          <p className="muted">
            Shared with {data.proof.organization} · expires {formatUtc(data.proof.expiresAt)}
          </p>
          <p className="sr-only" role="status" aria-atomic="true">
            Result: {headline(data).text}
          </p>
          <div aria-live="polite">
            {data.grades.length > 0 && (
              <StatusBanner kind={summary().kind} live="none">
                {summary().text}
              </StatusBanner>
            )}
          </div>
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
                    <Check
                      ok={checks[i].pathOk}
                      label={`Hash path leads to the root (${g.merkle_path.length} ${g.merkle_path.length === 1 ? "step" : "steps"})`}
                    />
                    <Check ok={checks[i].registryOk} label={`Root is published in the registry (checkpoint v${g.version_no})`} />
                    <SignatureLine check={checks[i]} />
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
                  {checks?.[i]?.keyFingerprint && (
                    <p className="mono small">university key fingerprint {checks[i].keyFingerprint}</p>
                  )}
                </details>
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
