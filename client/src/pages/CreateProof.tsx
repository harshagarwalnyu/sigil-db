// Screen 4 (Khalid's area): pick grades and an organization, get a share link.
// The link is shown once (the server keeps only its fingerprint), with Copy and a QR code.
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { QrCode } from "../components/QrCode";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { copyText } from "../format";
import { proofLink } from "../proofLink";
import { useApi } from "../useApi";

interface Options {
  grades: { grade_id: number; course_code: string; title: string; term: string; credit_hours: number; letter_grade: string }[];
  verifiers: { verifier_id: number; organization_name: string }[];
}

const NEW = "new";
const MAX_GRADES = 100; // same limit as the API

export function CreateProof() {
  const { data, apiError, loading, reload } = useApi<Options>("/student/proof-options");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [verifier, setVerifier] = useState("");
  const [orgName, setOrgName] = useState("");
  const [orgEmail, setOrgEmail] = useState("");
  const [days, setDays] = useState(30);
  const [formError, setFormError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const action = useAction();

  function toggle(id: number) {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (picked.size === 0) return setFormError("Select at least one grade to share.");
    if (picked.size > MAX_GRADES) return setFormError(`A proof can have a maximum of ${MAX_GRADES} grades.`);
    if (!verifier) return setFormError("Select the organization that gets the proof link.");
    if (verifier === NEW && (!orgName.trim() || !orgEmail.trim()))
      return setFormError("Enter the name and contact email of the organization.");
    setFormError(null);
    const body =
      verifier === NEW
        ? { grade_ids: [...picked], organization_name: orgName.trim(), contact_email: orgEmail.trim(), expires_in_days: days }
        : { grade_ids: [...picked], verifier_id: Number(verifier), expires_in_days: days };
    await action.run(async () => {
      const r = await api<{ token: string }>("/student/proofs", { method: "POST", body });
      setLink(`${window.location.origin}${proofLink(r.token)}`);
    });
  }

  if (link) {
    return (
      <section>
        <PageHeader title="Your proof link is ready" />
        <StatusBanner kind="success">
          Copy the proof link now. Sigil keeps only a fingerprint of the proof link, so it cannot show the proof link
          again. Each person who has the proof link can open it until it expires or you revoke it.
        </StatusBanner>
        <div className="link-box">
          <code className="hash">{link}</code>
          <div className="share-buttons">
            <button type="button" onClick={async () => setCopied((await copyText(link)) ? "Proof link copied" : "Select the proof link and copy it")}>
              Copy proof link
            </button>
            <a className="btn btn-secondary" href={link} target="_blank" rel="noreferrer">
              Open as a verifier
            </a>
            <span className="muted" role="status">
              {copied ?? ""}
            </span>
          </div>
          <QrCode value={link} alt={`QR code for your proof link: ${link}`} />
        </div>
        <p>
          <Link to="/student/proofs">See all my proof links</Link>
        </p>
      </section>
    );
  }

  return (
    <section>
      <p className="breadcrumb">
        <Link to="/student/proofs">← My proof links</Link>
      </p>
      <PageHeader title="Share grades" subtitle="The proof link shows only the grades that you select. You can revoke it at any time." />
      <PageState
        loading={loading}
        error={apiError}
        data={data}
        onRetry={reload}
        isEmpty={(d) => d.grades.length === 0}
        empty={{ title: "Nothing to share yet", hint: "A proof can have only sealed grades. Sealed grades show after the registrar publishes the term." }}
      >
        {(d) => (
          <form onSubmit={onSubmit} noValidate className="stack">
            <fieldset>
              <legend>1. Grades to include</legend>
              <div className="pick-actions">
                <button type="button" className="btn-link" onClick={() => setPicked(new Set(d.grades.slice(0, MAX_GRADES).map((g) => g.grade_id)))}>
                  Select all
                </button>
                {picked.size > 0 && (
                  <button type="button" className="btn-link" onClick={() => setPicked(new Set())}>
                    Clear
                  </button>
                )}
                <span className="muted">{picked.size} selected</span>
                {d.grades.length > MAX_GRADES && (
                  <span className="muted">A proof link can have a maximum of {MAX_GRADES} grades. Select all selects the first {MAX_GRADES}.</span>
                )}
              </div>
              <ul className="pick-list">
                {d.grades.map((g) => (
                  <li key={g.grade_id}>
                    <label className="check-row">
                      <input type="checkbox" checked={picked.has(g.grade_id)} onChange={() => toggle(g.grade_id)} />
                      <span>
                        <strong>
                          {g.course_code}: {g.title}
                        </strong>{" "}
                        <span className="muted">
                          {g.term} · {g.credit_hours} credits
                        </span>
                      </span>
                      <span className="grade-letter small-letter">{g.letter_grade}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>

            <fieldset>
              <legend>2. Organization that gets the proof link</legend>
              <label>
                Organization
                <select value={verifier} onChange={(e) => setVerifier(e.target.value)}>
                  <option value="">Select…</option>
                  {d.verifiers.map((v) => (
                    <option key={v.verifier_id} value={String(v.verifier_id)}>
                      {v.organization_name}
                    </option>
                  ))}
                  <option value={NEW}>Other organization…</option>
                </select>
              </label>
              {verifier === NEW && (
                <div className="two-col">
                  <label>
                    Organization name
                    <input value={orgName} onChange={(e) => setOrgName(e.target.value)} autoComplete="organization" />
                  </label>
                  <label>
                    Contact email
                    <input type="email" value={orgEmail} onChange={(e) => setOrgEmail(e.target.value)} autoComplete="off" />
                  </label>
                </div>
              )}
            </fieldset>

            <fieldset>
              <legend>3. Time before the proof link expires</legend>
              <div className="radio-row">
                {[7, 30, 90, 365].map((n) => (
                  <label key={n} className="radio">
                    <input type="radio" name="days" checked={days === n} onChange={() => setDays(n)} />
                    {n === 365 ? "1 year" : `${n} days`}
                  </label>
                ))}
              </div>
            </fieldset>

            {formError && <StatusBanner kind="error">{formError}</StatusBanner>}
            {action.error && <ErrorBanner error={action.error} />}
            <div>
              <button type="submit" disabled={action.busy}>
                {action.busy ? "Creating proof link…" : "Create proof link"}
              </button>
            </div>
          </form>
        )}
      </PageState>
    </section>
  );
}
