// Guided demo landing page for signed-out visitors: what Sigil does, then one-click demo roles.
import { Link } from "react-router-dom";
import type { Role } from "../api";
import { StatusBanner } from "../components/StatusBanner";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { roleLabel, useDemoAccounts, useDemoLogin } from "../demo";

const roleBlurb: Record<Role, string> = {
  student: "See your transcript. Create a proof link for an employer.",
  instructor: "Record grades for your courses before the deadline.",
  registrar: "Publish grades. Seal a term with a Merkle checkpoint.",
};

const roles: Role[] = ["student", "instructor", "registrar"];

export function Landing() {
  useDocumentTitle("Verifiable grades");
  const demo = useDemoAccounts();
  const { signInAs, busy, error } = useDemoLogin();

  return (
    <section>
      <div className="hero">
        <div className="hero-copy">
          <h1 tabIndex={-1}>Grades anyone can verify</h1>
          <p>
            Sigil lets a university publish grades. A student can then prove the grades to an employer. The employer can
            check the proof in the browser.
          </p>
          <Link className="btn" to="/verify/demo-token-1">
            Open sample proof
          </Link>
        </div>
        <div className="hero-workflow">
          <h2>How it works</h2>
          <ol className="steps">
            <li>An instructor records the grade of each student for the course.</li>
            <li>The registrar seals the term. Each grade becomes a leaf in a Merkle tree. The registrar signs and publishes the root.</li>
            <li>The student shares a proof link. Anyone can calculate the hashes again and check the signature.</li>
          </ol>
        </div>
      </div>

      <p className="muted small demo-note">
        Demo site: all people, grades, and university keys are synthetic. This site publishes the signing keys. A
        valid signature shows only that the proof matches the Sigil registry. It does not show a check by an
        independent university.
      </p>

      <h2 className="section">Try the demo</h2>
      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      <div className="role-cards">
        {roles.map((role) => {
          const account = demo.accounts.find((a) => a.role === role);
          return (
            <article key={role} className={`role-card role-${role}`}>
              <h3>Try as {roleLabel[role].toLowerCase()}</h3>
              <p className="muted">{roleBlurb[role]}</p>
              {account ? (
                <button type="button" onClick={() => signInAs(account)} disabled={busy !== null}>
                  {busy === account.username ? "Signing in…" : `Sign in as ${account.username}`}
                </button>
              ) : demo.loading ? (
                <button type="button" className="btn-secondary" disabled>
                  Loading…
                </button>
              ) : (
                <Link className="btn btn-secondary" to="/login">
                  Sign in
                </Link>
              )}
            </article>
          );
        })}
        <article className="role-card">
          <h3>Verify a sample proof</h3>
          <p className="muted">No account is necessary. This is what an employer sees.</p>
          <div className="share-buttons">
            <Link className="btn btn-secondary" to="/verify/demo-token-1">
              Open sample proof
            </Link>
            <Link className="btn-link" to="/registry">
              Browse registry
            </Link>
          </div>
        </article>
      </div>
    </section>
  );
}
