import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { api, newAuthGeneration, setUnauthorizedHandler, toApiError, type ApiError, type Role, type User } from "./api";
import { ErrorBanner } from "./components/PageState";
import { Skeleton } from "./components/Skeleton";
import { signInPath } from "./returnTo";

interface AuthState {
  user: User | null;
  loading: boolean;
  // Set when /auth/me failed for a network or server reason (not "signed out").
  restoreError: ApiError | null;
  retryRestore: () => void;
  // True after a signed-in request came back 401; the login page explains why.
  sessionExpired: boolean;
  login: (username: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [restoreError, setRestoreError] = useState<ApiError | null>(null);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [sessionExpired, setSessionExpired] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  // Bumped on every login/logout so a slower, older /auth/me answer can't
  // overwrite a newer sign-in or sign-out.
  const generation = useRef(0);

  // Returning users: the session cookie is still valid, so restore who they are.
  useEffect(() => {
    let cancelled = false;
    const startedAt = generation.current;
    setLoading(true);
    setRestoreError(null);
    api<{ user: User | null }>("/auth/me")
      .then((d) => {
        if (!cancelled && generation.current === startedAt) setUser(d.user);
      })
      .catch((e: unknown) => {
        if (cancelled || generation.current !== startedAt) return;
        const err = toApiError(e);
        setUser(null);
        // A 401/403 means signed out; network trouble or a 5xx deserves a retry instead.
        if (err.status === 0 || err.status >= 500) setRestoreError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [restoreAttempt]);

  // A protected request answered 401: the session ended on the server.
  const userRef = useRef(user);
  userRef.current = user;
  useEffect(() => {
    setUnauthorizedHandler(() => {
      const currentUser = userRef.current;
      if (!currentUser) return;
      generation.current += 1;
      setUser(null);
      setSessionExpired(true);
      const home = homeFor[currentUser.role];
      // Only carry a protected route forward. Public proof tokens stay in the fragment.
      const onRolePage = location.pathname === home || location.pathname.startsWith(`${home}/`);
      navigate(onRolePage ? signInPath(location) : "/login", { replace: true });
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate, location]);

  async function login(username: string, password: string) {
    const d = await api<{ user: User }>("/auth/login", { method: "POST", body: { username, password } });
    newAuthGeneration(); // 401s from requests sent before this sign-in are now ignored
    generation.current += 1;
    setUser(d.user);
    setLoading(false);
    setRestoreError(null);
    setSessionExpired(false);
    return d.user;
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    generation.current += 1;
    setUser(null);
    setSessionExpired(false);
  }

  const retryRestore = () => setRestoreAttempt((n) => n + 1);

  return (
    <AuthContext.Provider value={{ user, loading, restoreError, retryRestore, sessionExpired, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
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

// Shown instead of a redirect when we couldn't find out whether the user is signed in.
export function RestoreError() {
  const { restoreError, retryRestore } = useAuth();
  if (!restoreError) return null;
  return <ErrorBanner error={restoreError} onRetry={retryRestore} />;
}

// Sends signed-out users to the login page and other roles to their own home.
// This is only for a smooth UI; the server enforces the same rules on every API call.
export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { user, loading, restoreError } = useAuth();
  const location = useLocation();
  if (loading) return <Skeleton />;
  if (restoreError) return <RestoreError />;
  if (!user) return <Navigate to={signInPath(location)} replace />;
  if (user.role !== role) return <Navigate to={homeFor[user.role]} replace state={{ requiredRole: role }} />;
  return <>{children}</>;
}
