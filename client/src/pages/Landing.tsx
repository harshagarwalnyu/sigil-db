// Guided demo landing page for signed-out visitors.
import { Link } from "react-router-dom";
import type { Role } from "../api";
import { StatusBanner } from "../components/StatusBanner";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { roleLabel, useDemoAccounts, useDemoLogin } from "../demo";
import { proofLink } from "../proofLink";

const roles: Role[] = ["student", "instructor", "registrar"];

export function Landing() {
  useDocumentTitle("Verifiable grades");
  const demo = useDemoAccounts();
  const { signInAs, busy, error } = useDemoLogin();
  const accounts = roles.map((role) => demo.accounts.find((account) => account.role === role)).filter((account) => account !== undefined);

  return (
    <section>
      <div className="hero">
        <div className="hero-copy">
          <h1 tabIndex={-1}>Grades anyone can verify</h1>
          <p>Share a grade proof that anyone can check in their browser.</p>
          <div className="share-buttons">
            <Link className="btn-secondary" to={proofLink("demo-token-1")}>Open sample proof</Link>
            <Link className="btn-link" to="/registry">Browse registry</Link>
          </div>
        </div>
        <div className="hero-demo">
          <h2>Try the demo</h2>
          <div className="demo-buttons">
            {accounts.map((account) => (
              <button key={account.role} type="button" className="btn-secondary" onClick={() => signInAs(account)} disabled={busy !== null}>
                {busy === account.username ? "Signing in…" : `${roleLabel[account.role]} sign-in`}
              </button>
            ))}
            {demo.loading && <button type="button" disabled>Loading demo accounts…</button>}
            {!demo.loading && accounts.length < roles.length && <Link className="btn-secondary" to="/login">Sign in</Link>}
          </div>
        </div>
      </div>

      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      <p className="muted small demo-note">
        Demo site: all people, grades, and university keys are synthetic. This site publishes the signing keys. A
        valid signature shows only that the proof matches the Sigil registry. It does not show a check by an
        independent university.
      </p>

      <div className="section">
        <h2>How it works</h2>
        <ol className="steps">
          <li>An instructor records the grade of each student for the course.</li>
          <li>The registrar seals the term. Each grade becomes a leaf in a Merkle tree. The registrar signs and publishes the root.</li>
          <li>The student views their transcript and shares a proof link. Anyone can calculate the hashes again and check the signature.</li>
        </ol>
      </div>
    </section>
  );
}
