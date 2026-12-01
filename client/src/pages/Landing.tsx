// Guided demo landing page for signed-out visitors: what Sigil does, then one-click demo roles.
import { Link } from "react-router-dom";
import type { Role } from "../api";
import { StatusBanner } from "../components/StatusBanner";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { roleLabel, useDemoAccounts, useDemoLogin } from "../demo";

const roleBlurb: Record<Role, string> = {
  student: "Check your GPA and grade history, manage notifications, and share verifiable proof links.",
  instructor: "Save grade drafts or import a CSV roster, submit final grades, and request grade corrections.",
  registrar: "Review correction requests, seal terms with signed Merkle checkpoints, and export the grade ledger.",
};

const roles: Role[] = ["student", "instructor", "registrar"];

export function Landing() {
  useDocumentTitle("Verifiable grades");
  const demo = useDemoAccounts();
  const { signInAs, busy, error } = useDemoLogin();

  return (
    <section>
      <div className="hero">
        <h1 tabIndex={-1}>Grades anyone can verify</h1>
        <p>
          Sigil lets a university publish grades so that a student can prove them to an employer, and the employer
          can check the proof in their own browser.
        </p>
        <p className="muted small demo-note">
          Demo site: all people, grades and university keys are synthetic, and signing keys are published by this
          site, so a valid signature shows consistency with Sigil's registry rather than an independent university.
        </p>
      </div>

      <h2>How it works</h2>
      <ol className="steps">
        <li>An instructor records each student's grade for the course before the submission deadline.</li>
        <li>The registrar seals the term: every grade becomes a leaf in a Merkle tree, and the root is signed and published.</li>
        <li>The student shares a selective proof link. Anyone can recompute the hashes and check the signature.</li>
      </ol>

      <h2>Try it</h2>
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
                  Checking demo…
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
          <p className="muted">No account needed: inspect disclosed grades, Merkle paths, and Ed25519 signatures.</p>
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
