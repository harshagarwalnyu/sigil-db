// Screen 4 (Khalid's area): pick grades and an organization, get a share link.
// The link is shown once (the server keeps only its fingerprint), with Copy and a QR code.
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";
import { PageHeader } from "../components/PageHeader";
import { ErrorBanner, PageState } from "../components/PageState";
import { QrCode } from "../components/QrCode";
import { StatusBanner } from "../components/StatusBanner";
import { useAction } from "../components/useAction";
import { compareTerms, copyText } from "../format";
import { proofLink } from "../proofLink";
import { useApi } from "../useApi";

interface Options {
  grades: { grade_id: number; course_code: string; title: string; term: string; credit_hours: number; letter_grade: string }[];
  verifiers: { verifier_id: number; organization_name: string }[];
}

const NEW = "new";
const MAX_GRADES = 100; // same limit as the API

export function CreateProof() {
  const { data, apiError, loading, refreshing, reload } = useApi<Options>("/student/proof-options");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [gradeSearch, setGradeSearch] = useState("");
  const [termFilter, setTermFilter] = useState("");
  const [verifier, setVerifier] = useState("");
  const [orgName, setOrgName] = useState("");
  const [orgEmail, setOrgEmail] = useState("");
  const [days, setDays] = useState(30);
  const [formError, setFormError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const action = useAction();

  // "Share this grade" on the grade history page links here with ?grade=<id>.
  // Preselect that grade once, if it is still one the student can share.
  const [params, setParams] = useSearchParams();
  const wantedGrade = Number(params.get("grade"));
  const [preselected, setPreselected] = useState(false);
  const [selectNote, setSelectNote] = useState<string | null>(null);
  useEffect(() => {
    if (!data || preselected) return;
    setPreselected(true);
    if (data.grades.some((g) => g.grade_id === wantedGrade)) setPicked(new Set([wantedGrade]));
  }, [data, preselected, wantedGrade]);

  // When the options reload, drop selected grades that can no longer be shared.
  useEffect(() => {
    if (!data) return;
    const ok = new Set(data.grades.map((g) => g.grade_id));
    setPicked((prev) => {
      const kept = [...prev].filter((id) => ok.has(id));
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [data]);

  const terms = useMemo(
    () => Array.from(new Set(data?.grades.map((g) => g.term) ?? [])).sort(compareTerms),
    [data],
  );

  const visibleGrades = useMemo(() => {
    const q = gradeSearch.trim().toLowerCase();
    return (data?.grades ?? []).filter(
      (g) =>
        (!termFilter || g.term === termFilter) &&
        (!q || g.course_code.toLowerCase().includes(q) || g.title.toLowerCase().includes(q)),
    );
  }, [data, gradeSearch, termFilter]);

  function toggle(id: number) {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else if (next.size >= MAX_GRADES) {
      setSelectNote(`A link holds up to ${MAX_GRADES} grades. Clear a grade before you add one.`);
      return;
    } else next.add(id);
    setSelectNote(null);
    setPicked(next);
  }

  function resetForm() {
    setPicked(new Set());
    setGradeSearch("");
    setTermFilter("");
    setSelectNote(null);
    // A new proof starts blank, also after a page reload.
    if (params.has("grade")) {
      const next = new URLSearchParams(params);
      next.delete("grade");
      setParams(next, { replace: true });
    }
    setVerifier("");
    setOrgName("");
    setOrgEmail("");
    setDays(30);
    setFormError(null);
    setLink(null);
    setCopied(null);
    action.clear();
    reload(); // a new organization from the last link is now in the list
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
            <ConfirmButton
              label="Create another link"
              confirmLabel="Yes, create another"
              question="Sigil shows this link only one time. Copy it before you continue. You cannot see it again."
              onConfirm={resetForm}
            />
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

  const pickedGrades = (data?.grades ?? []).filter((g) => picked.has(g.grade_id));
  const visibleIds = new Set(visibleGrades.map((g) => g.grade_id));
  const hiddenPicked = pickedGrades.filter((g) => !visibleIds.has(g.grade_id)).length;
  const chosenOrgName =
    verifier === NEW
      ? orgName.trim() || "new organization"
      : data?.verifiers.find((v) => String(v.verifier_id) === verifier)?.organization_name ?? null;
  const expiryPreview = new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);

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
              {d.grades.length > 2 && (
                <div className="toolbar">
                  <div className="toolbar-group">
                    <label>
                      Find course
                      <input
                        type="search"
                        value={gradeSearch}
                        onChange={(e) => setGradeSearch(e.target.value)}
                        // Enter in the filter must not submit the proof form.
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.preventDefault();
                        }}
                        placeholder="Course code or title"
                      />
                    </label>
                    {terms.length > 1 && (
                      <label>
                        Term
                        <select value={termFilter} onChange={(e) => setTermFilter(e.target.value)}>
                          <option value="">All terms</option>
                          {terms.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                </div>
              )}
              <div className="pick-actions">
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => {
                    // Keep every grade that is already selected; add shown grades only into free slots.
                    const toAdd = visibleGrades.map((g) => g.grade_id).filter((id) => !picked.has(id));
                    const free = Math.max(0, MAX_GRADES - picked.size);
                    const skipped = Math.max(0, toAdd.length - free);
                    setPicked(new Set([...picked, ...toAdd.slice(0, free)]));
                    setSelectNote(
                      skipped > 0
                        ? `${skipped} shown ${skipped === 1 ? "grade is" : "grades are"} not selected. A link holds up to ${MAX_GRADES} grades.`
                        : null,
                    );
                  }}
                >
                  Select shown
                </button>
                {picked.size > 0 && (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => {
                      setPicked(new Set());
                      setSelectNote(null);
                    }}
                  >
                    Clear
                  </button>
                )}
                <span className="muted">{picked.size} selected</span>
                {selectNote && (
                  <span className="error" role="alert">
                    {selectNote}
                  </span>
                )}
                {d.grades.length > MAX_GRADES && (
                  <span className="muted">A link holds up to {MAX_GRADES} grades.</span>
                )}
              </div>
              {visibleGrades.length === 0 ? (
                <p className="muted">No sealed grades match that filter.</p>
              ) : (
                <ul className="pick-list">
                  {visibleGrades.map((g) => (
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
              )}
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
              <p className="muted small">Expires on about {expiryPreview} (UTC). Sigil sets the exact time when it creates the link.</p>
            </fieldset>

            {formError && (
              <StatusBanner kind="error" onDismiss={() => setFormError(null)}>
                {formError}
              </StatusBanner>
            )}
            {action.error && <ErrorBanner error={action.error} onDismiss={action.clear} />}
            <div className="summary-box">
              <div className="muted small">
                {picked.size === 0 ? (
                  "Select one or more sealed grades and an organization."
                ) : (
                  <>
                    {`Sharing ${picked.size} ${picked.size === 1 ? "grade" : "grades"}${chosenOrgName ? ` with ${chosenOrgName}` : ""} · expires about ${expiryPreview}`}
                    {/* Every selected grade is listed, also the ones the filter hides. */}
                    <ul className="list" aria-label="Grades in this proof link">
                      {pickedGrades.map((g) => (
                        <li key={g.grade_id}>
                          {g.course_code}: {g.title} ({g.term}) <strong>{g.letter_grade}</strong>
                        </li>
                      ))}
                    </ul>
                    {hiddenPicked > 0 && (
                      <p>
                        {hiddenPicked} selected {hiddenPicked === 1 ? "grade is" : "grades are"} not shown by the filter.{" "}
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() => {
                            setGradeSearch("");
                            setTermFilter("");
                          }}
                        >
                          Show all grades
                        </button>
                      </p>
                    )}
                  </>
                )}
              </div>
              <button type="submit" disabled={action.busy || refreshing}>
                {action.busy ? "Creating proof link…" : "Create proof link"}
              </button>
            </div>
          </form>
        )}
      </PageState>
    </section>
  );
}
