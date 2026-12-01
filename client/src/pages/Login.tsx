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
      return "The username or password is not correct. Check both and try again (demo usernames look like student1). Repeated incorrect sign-ins can block more attempts for a short time. If you forgot your password, ask your registrar to reset it.";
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
  if (!demo.loading && demo.accounts.length === 0) return null;
  return (
    <div className="demo-helper">
      <p>
        <strong>Use a demo account</strong>
        {demo.accounts.length > 0 && <span className="muted small"> (the password is the username followed by -demo)</span>}
      </p>
      {demo.loading ? (
        <p className="muted small">Loading demo accounts…</p>
      ) : (
        <div className="demo-buttons">
          {demo.accounts.map((a) => (
            <button key={a.username} type="button" className="btn-secondary" onClick={() => signInAs(a)} disabled={busy !== null || formBusy}>
              {busy === a.username ? "Signing in…" : `${roleLabel[a.role]} (${a.username})`}
            </button>
          ))}
        </div>
      )}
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
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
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
        <input
          value={username}
          onChange={(e) => {
            setUsername(e.target.value);
            if (error) setError(null);
          }}
          placeholder="e.g. student1"
          autoComplete="username"
          required
        />
      </label>
      <div className="field">
        <label htmlFor="login-password">Password</label>
        <div className="password-row">
          <input
            id="login-password"
            type={showPassword ? "text" : "password"}
            // A shown password is plain text: keep it away from spellcheck and autocorrect.
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError(null);
            }}
            // Sample on keydown too, so the warning shows before the first character lands.
            onKeyDown={(e) => setCapsLock(e.getModifierState("CapsLock"))}
            onKeyUp={(e) => setCapsLock(e.getModifierState("CapsLock"))}
            onBlur={() => setCapsLock(false)}
            aria-describedby="caps-lock-note"
            autoComplete="current-password"
            required
          />
          <button
            type="button"
            className="btn-secondary btn-small"
            aria-pressed={showPassword}
            aria-label={showPassword ? "Hide password" : "Show password"}
            onClick={() => setShowPassword((s) => !s)}
          >
            {showPassword ? "Hide" : "Show"}
          </button>
        </div>
        {/* The live region stays mounted (empty when off) so screen readers announce the text change. */}
        <p id="caps-lock-note" className="small muted" role="status" aria-live="polite">
          {capsLock ? "Caps Lock is on." : ""}
        </p>
      </div>
      {error && (
        <StatusBanner
          kind={error.status === 423 || error.status === 429 ? "warning" : "error"}
          requestId={error.requestId}
          onDismiss={() => setError(null)}
        >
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
