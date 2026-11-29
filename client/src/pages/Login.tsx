// Screen 1: sign in (Pratyush owns hardening: rate limiting, lockout, etc.).
import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { homeFor, useAuth } from "../auth";

export function Login() {
  const { user, loading, login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={homeFor[user.role]} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const u = await login(username, password);
      navigate(homeFor[u.role]); // each role lands on its own home screen
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card narrow" onSubmit={onSubmit}>
      <h1>Sign in</h1>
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
      {error && <p className="error">{error}</p>}
      <button disabled={busy || loading}>{busy ? "Signing in…" : "Sign in"}</button>
      <p className="muted">Verifiers don't need an account: use "Verify a proof" above.</p>
    </form>
  );
}
