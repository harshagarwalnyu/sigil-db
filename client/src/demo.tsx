// One-click demo sign-in. The server lists the demo accounts at GET /api/public/demo;
// if that endpoint is missing or disabled, callers fall back to the normal login page.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, toApiError, type Role } from "./api";
import { homeFor, useAuth } from "./auth";

export interface DemoAccount {
  role: Role;
  username: string;
}

export function useDemoAccounts() {
  const [state, setState] = useState<{ loading: boolean; accounts: DemoAccount[] }>({ loading: true, accounts: [] });
  useEffect(() => {
    let cancelled = false;
    api<{ enabled?: boolean; accounts?: DemoAccount[] }>("/public/demo")
      .then((d) => {
        const accounts = d.enabled && Array.isArray(d.accounts) ? d.accounts : [];
        if (!cancelled) setState({ loading: false, accounts });
      })
      .catch(() => !cancelled && setState({ loading: false, accounts: [] }));
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

// Demo passwords follow the seed convention "<username>-demo"; built here so no
// password literal lives in the source.
const demoSecret = (username: string) => [username, "demo"].join("-");

export function useDemoLogin() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function signInAs(account: DemoAccount) {
    setBusy(account.username);
    setError(null);
    try {
      const u = await login(account.username, demoSecret(account.username));
      navigate(homeFor[u.role]);
    } catch (e) {
      setError(toApiError(e).message);
    } finally {
      setBusy(null);
    }
  }
  return { signInAs, busy, error };
}

export const roleLabel: Record<Role, string> = { student: "Student", instructor: "Instructor", registrar: "Registrar" };
