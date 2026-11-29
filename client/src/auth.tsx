import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { api, type Role, type User } from "./api";

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  // Bumped on every login/logout so a slower, older /auth/me answer can't
  // overwrite a newer sign-in or sign-out.
  const generation = useRef(0);

  // Returning users: the session cookie is still valid, so restore who they are.
  useEffect(() => {
    let cancelled = false;
    const startedAt = generation.current;
    api<{ user: User | null }>("/auth/me")
      .then((d) => {
        if (!cancelled && generation.current === startedAt) setUser(d.user);
      })
      .catch(() => {
        if (!cancelled && generation.current === startedAt) setUser(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function login(username: string, password: string) {
    const d = await api<{ user: User }>("/auth/login", { method: "POST", body: { username, password } });
    generation.current += 1;
    setUser(d.user);
    setLoading(false);
    return d.user;
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    generation.current += 1;
    setUser(null);
  }

  return <AuthContext.Provider value={{ user, loading, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}

export const homeFor: Record<Role, string> = {
  student: "/student",
  instructor: "/instructor",
  registrar: "/registrar",
};

// Sends signed-out users to the login page and other roles to their own home.
// This is only for a smooth UI; the server enforces the same rules on every API call.
export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <p className="muted">Loading…</p>;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== role) return <Navigate to={homeFor[user.role]} replace />;
  return <>{children}</>;
}
