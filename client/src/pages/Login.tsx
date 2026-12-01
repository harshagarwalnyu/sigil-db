// Screen 1: sign in (Pratyush owns hardening: rate limiting, lockout, etc.).
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { toApiError, type ApiError } from "../api";
import { homeFor, useAuth } from "../auth";
import { StatusBanner } from "../components/StatusBanner";
import { useDocumentTitle } from "../components/useDocumentTitle";
import { roleLabel, useDemoAccounts, useDemoLogin } from "../demo";

const minutes = (secs: number | null) => (secs === null ? null : Math.max(1, Math.ceil(secs / 60)));
const plural = (n: number) => `${n} ${n === 1 ? "minute" : "minutes"}`;

// Turns the login endpoint's status codes into plain messages.
function loginMessage(err: ApiError): string {
  const m = minutes(err.retryAfterSeconds);
  switch (err.status) {
    case 401:
      return "Wrong username or password";
    case 423:
      return m
        ? `This account is locked because of too many failed sign-ins. Try again in ${plural(m)}.`
        : "This account is locked because of too many failed sign-ins. Try again later.";
    case 429:
      return m ? `Too many attempts. Try again in ${plural(m)}.` : "Too many attempts. Try again later.";
    default:
      return err.message;
  }
}

function DemoHelper({ formBusy, onBusyChange }: { formBusy: boolean; onBusyChange: (busy: boolean) => void }) {
  const demo = useDemoAccounts();
  const { signInAs, busy, error } = useDemoLogin();
  useEffect(() => onBusyChange(busy !== null), [busy, onBusyChange]);
  if (demo.accounts.length === 0) return null;
  return (
    <div className="demo-helper">
      <p>
        <strong>Use a demo account</strong>
      </p>
      <div className="demo-buttons">
        {demo.accounts.map((a) => (
          <button key={a.username} type="button" className="btn-secondary" onClick={() => signInAs(a)} disabled={busy !== null || formBusy}>
            {busy === a.username ? "Signing in…" : roleLabel[a.role]}
          </button>
        ))}
      </div>
      {error && <StatusBanner kind="error">{error}</StatusBanner>}
    </div>
  );
}

export function Login() {
  useDocumentTitle("Sign in");
  const { user, loading, login, sessionExpired } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);

  if (user) return <Navigate to={homeFor[user.role]} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const u = await login(username, password);
      navigate(homeFor[u.role]); // each role lands on its own home screen
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card narrow" onSubmit={onSubmit}>
      <h1 tabIndex={-1}>Sign in</h1>
      {sessionExpired && !error && <StatusBanner kind="info">Your session ended. Sign in again.</StatusBanner>}
      <label>
        Username
        <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
      </label>
      <label>
        Password
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />
      </label>
      {error && (
        <StatusBanner kind={error.status === 423 || error.status === 429 ? "warning" : "error"} requestId={error.requestId}>
          {loginMessage(error)}
        </StatusBanner>
      )}
      <button type="submit" disabled={busy || demoBusy || loading}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
      <p className="muted">
        To check a proof that someone sent to you, you do not need an account. <Link to="/verify">Verify a proof</Link>.
      </p>
      <DemoHelper formBusy={busy} onBusyChange={setDemoBusy} />
    </form>
  );
}
