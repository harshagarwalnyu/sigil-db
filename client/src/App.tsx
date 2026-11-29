import { useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { homeFor, RequireRole, useAuth } from "./auth";
import { InstructorHome } from "./pages/InstructorHome";
import { Login } from "./pages/Login";
import { RegistrarHome } from "./pages/RegistrarHome";
import { Registry } from "./pages/Registry";
import { StudentHome } from "./pages/StudentHome";
import { Verify } from "./pages/Verify";

function Shell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function onSignOut() {
    setSignOutError(null);
    try {
      await logout();
      navigate("/login"); // only leave once the server has really ended the session
    } catch {
      setSignOutError("Couldn't sign out, try again");
    }
  }

  return (
    <header className={`topbar role-${user?.role ?? "public"}`}>
      <Link to="/" className="brand">
        Sigil
      </Link>
      <nav>
        {user && <NavLink to={homeFor[user.role]}>Home</NavLink>}
        <NavLink to="/verify">Verify a proof</NavLink>
        <NavLink to="/registry">Checkpoint registry</NavLink>
      </nav>
      <div className="spacer" />
      {user ? (
        <>
          <span className="muted">
            {user.username} ({user.role})
          </span>
          {signOutError && <span className="error">{signOutError}</span>}
          <button className="link" onClick={onSignOut}>
            Sign out
          </button>
        </>
      ) : (
        <NavLink to="/login">Sign in</NavLink>
      )}
    </header>
  );
}

function Home() {
  const { user, loading } = useAuth();
  if (loading) return null;
  return <Navigate to={user ? homeFor[user.role] : "/login"} replace />;
}

export function App() {
  return (
    <>
      <Shell />
      <main>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/verify" element={<Verify />} />
          <Route path="/verify/:token" element={<Verify />} />
          <Route path="/registry" element={<Registry />} />
          <Route
            path="/student/*"
            element={
              <RequireRole role="student">
                <StudentHome />
              </RequireRole>
            }
          />
          <Route
            path="/instructor/*"
            element={
              <RequireRole role="instructor">
                <InstructorHome />
              </RequireRole>
            }
          />
          <Route
            path="/registrar/*"
            element={
              <RequireRole role="registrar">
                <RegistrarHome />
              </RequireRole>
            }
          />
          <Route path="*" element={<p>Page not found.</p>} />
        </Routes>
      </main>
    </>
  );
}
