// One-click demo sign-in. The server lists the demo accounts at GET /api/public/demo;
// if that endpoint is missing or disabled, callers fall back to the normal login page.
import { useEffect, useState } from "react";
import { api, toApiError, type Role } from "./api";
import { useAuth } from "./auth";

export interface DemoAccount {
  role: Role;
  username: string;
}

export function useDemoAccounts() {
  const [state, setState] = useState<{ loading: boolean; enabled: boolean; accounts: DemoAccount[] }>({ loading: true, enabled: false, accounts: [] });
  useEffect(() => {
    let cancelled = false;
    api<{ enabled?: boolean; accounts?: DemoAccount[] }>("/public/demo")
      .then((d) => {
        const accounts = d.enabled && Array.isArray(d.accounts) ? d.accounts : [];
        if (!cancelled) setState({ loading: false, enabled: d.enabled === true, accounts });
      })
      .catch(() => !cancelled && setState({ loading: false, enabled: false, accounts: [] }));
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

export function DemoDataNote() {
  const { enabled } = useDemoAccounts();
  return enabled ? <p className="small demo-note"><strong>Demo data.</strong> The people, grades, and university records are fictional.</p> : null;
}

// Demo passwords follow the seed convention "<username>-demo".
const demoSecret = (username: string) => [username, "demo"].join("-");

export function useDemoLogin() {
  const { login } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function signInAs(account: DemoAccount) {
    setBusy(account.username);
    setError(null);
    try {
      await login(account.username, demoSecret(account.username));
    } catch (e) {
      setError(toApiError(e).message);
    } finally {
      setBusy(null);
    }
  }
  return { signInAs, busy, error };
}

export const roleLabel: Record<Role, string> = { student: "Student", instructor: "Instructor", registrar: "Registrar" };
