import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useMatch, useNavigate, useParams } from "react-router-dom";
import type { Role } from "./api";
import { homeFor, RequireRole, RestoreError, useAuth } from "./auth";
import { PageHeader } from "./components/PageHeader";
import { StatusBanner } from "./components/StatusBanner";
import { Skeleton } from "./components/Skeleton";
import { ThemeToggle } from "./components/ThemeToggle";
import { roleLabel } from "./demo";
import { proofLink, readProofToken } from "./proofLink";

// Each page is its own chunk, loaded when first visited.
const Landing = lazy(() => import("./pages/Landing").then((m) => ({ default: m.Landing })));
const Login = lazy(() => import("./pages/Login").then((m) => ({ default: m.Login })));
const Verify = lazy(() => import("./pages/Verify").then((m) => ({ default: m.Verify })));
const Registry = lazy(() => import("./pages/Registry").then((m) => ({ default: m.Registry })));
const StudentHome = lazy(() => import("./pages/StudentHome").then((m) => ({ default: m.StudentHome })));
const InstructorHome = lazy(() => import("./pages/InstructorHome").then((m) => ({ default: m.InstructorHome })));
const RegistrarHome = lazy(() => import("./pages/RegistrarHome").then((m) => ({ default: m.RegistrarHome })));
const StudentHistory = lazy(() => import("./pages/StudentHistory").then((m) => ({ default: m.StudentHistory })));
const StudentProofs = lazy(() => import("./pages/StudentProofs").then((m) => ({ default: m.StudentProofs })));
const CreateProof = lazy(() => import("./pages/CreateProof").then((m) => ({ default: m.CreateProof })));
const InstructorGrades = lazy(() => import("./pages/InstructorGrades").then((m) => ({ default: m.InstructorGrades })));
const InstructorCorrections = lazy(() => import("./pages/InstructorCorrections").then((m) => ({ default: m.InstructorCorrections })));
const RegistrarCorrections = lazy(() => import("./pages/RegistrarCorrections").then((m) => ({ default: m.RegistrarCorrections })));
const RegistrarPublish = lazy(() => import("./pages/RegistrarPublish").then((m) => ({ default: m.RegistrarPublish })));
const RegistrarLedger = lazy(() => import("./pages/RegistrarLedger").then((m) => ({ default: m.RegistrarLedger })));

// Each role's own pages, shown in the top bar after Home.
const roleLinks: Record<Role, { to: string; label: string }[]> = {
  student: [{ to: "/student/proofs", label: "My proof links" }],
  instructor: [{ to: "/instructor/corrections", label: "Corrections" }],
  registrar: [
    { to: "/registrar/corrections", label: "Corrections" },
    { to: "/registrar/publish", label: "Publish" },
    { to: "/registrar/ledger", label: "Ledger" },
  ],
};

function Shell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { key: locationKey } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => setMenuOpen(false), [locationKey]);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function onSignOut() {
    setSignOutError(null);
    try {
      await logout();
      navigate("/login"); // only leave once the server has really ended the session
    } catch {
      setSignOutError("Sign out failed. Try again.");
    }
  }

  return (
    <header className="topbar" onKeyDown={(event) => {
      if (event.key === "Escape" && menuOpen) {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }}>
      <div className="topbar-inner">
        <div className="topbar-branding">
          <Link to="/" className="brand">Sigil</Link>
          <p className="topbar-tagline">NYU Tandon School of Engineering · Grade Ledger</p>
          <button ref={menuButton} className="menu-toggle btn-link" type="button" aria-expanded={menuOpen} aria-controls="main-menu" onClick={() => setMenuOpen(!menuOpen)}>
            Menu
          </button>
        </div>
        <div id="main-menu" className="topbar-menu" data-open={menuOpen}>
          <nav aria-label="Main">
            {user && (
              <NavLink to={homeFor[user.role]} end>
                Home
              </NavLink>
            )}
            {user &&
              roleLinks[user.role].map((l) => (
                <NavLink key={l.to} to={l.to}>
                  {l.label}
                </NavLink>
              ))}
            <NavLink to="/verify">Verify a proof</NavLink>
            <NavLink to="/registry">Checkpoint registry</NavLink>
          </nav>
          <div className="topbar-user">
            <ThemeToggle />
            {user ? (
              <>
                <span className="topbar-who">
                  {user.displayName ?? user.username} · {roleLabel[user.role]}
                </span>
                {signOutError && (
                  <span className="error" role="alert">
                    {signOutError}
                  </span>
                )}
                <button type="button" className="btn-link" onClick={onSignOut}>
                  Sign out
                </button>
              </>
            ) : (
              <NavLink to="/login">Sign in</NavLink>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

function Home() {
  const { user, loading, restoreError } = useAuth();
  if (loading) return <Skeleton variant="card" />;
  if (user) return <Navigate to={homeFor[user.role]} replace />;
  return (
    <>
      {restoreError && <RestoreError />}
      <Landing />
    </>
  );
}

function NotFound() {
  const { user } = useAuth();
  const label = user?.role === "student" ? "Back to my transcript" : user ? "Back to my home page" : "Go to the start page";
  return (
    <>
      <PageHeader title="Page not found" />
      <p>
        <Link to={user ? homeFor[user.role] : "/"}>{label}</Link>
      </p>
    </>
  );
}

function LegacyProofLink() {
  const { token = "" } = useParams<"token">();
  // Replace the history entry before loading the verifier.
  return <Navigate to={proofLink(token)} replace />;
}

// After client-side navigation, move focus to the new page's heading so keyboard and
// screen reader users start at the top of the new content (not on the first load).
function useFocusOnRouteChange() {
  const { pathname } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    let tries = 0;
    // Lazy pages may render a moment later, so look for the heading for a short while.
    const id = window.setInterval(() => {
      const h1 = document.querySelector<HTMLElement>("main h1");
      if (h1 || ++tries > 20) {
        window.clearInterval(id);
        (h1 ?? document.getElementById("main"))?.focus();
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [pathname]);
}

export function App() {
  useFocusOnRouteChange();
  const { user } = useAuth();
  const { hash, state } = useLocation();
  const requiredRole = state?.requiredRole;
  const showAccessNotice = user && (requiredRole === "student" || requiredRole === "instructor" || requiredRole === "registrar");
  const onProofPage = useMatch("/verify");
  return (
    <>
      <a
        href="#main"
        className="skip-link"
        onClick={(event) => {
          if (onProofPage && readProofToken(hash)) {
            event.preventDefault();
            document.getElementById("main")?.focus();
          }
        }}
      >
        Skip to content
      </a>
      <Shell />
      <main id="main" tabIndex={-1}>
        {showAccessNotice && (
          <StatusBanner kind="warning">
            That page is for {requiredRole}s. You are signed in as {user.role === "instructor" ? "an" : "a"} {user.role}.
          </StatusBanner>
        )}
        <Suspense fallback={<Skeleton variant="card" />}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/login" element={<Login />} />
            <Route path="/verify" element={<Verify />} />
            <Route path="/verify/:token" element={<LegacyProofLink />} />
            <Route path="/registry" element={<Registry />} />
            <Route path="/student" element={<RequireRole role="student"><StudentHome /></RequireRole>} />
            <Route path="/student/courses/:courseId" element={<RequireRole role="student"><StudentHistory /></RequireRole>} />
            <Route path="/student/proofs" element={<RequireRole role="student"><StudentProofs /></RequireRole>} />
            <Route path="/student/proofs/new" element={<RequireRole role="student"><CreateProof /></RequireRole>} />
            <Route path="/instructor" element={<RequireRole role="instructor"><InstructorHome /></RequireRole>} />
            <Route path="/instructor/courses/:courseId" element={<RequireRole role="instructor"><InstructorGrades /></RequireRole>} />
            <Route path="/instructor/corrections" element={<RequireRole role="instructor"><InstructorCorrections /></RequireRole>} />
            <Route path="/registrar" element={<RequireRole role="registrar"><RegistrarHome /></RequireRole>} />
            <Route path="/registrar/corrections" element={<RequireRole role="registrar"><RegistrarCorrections /></RequireRole>} />
            <Route path="/registrar/publish" element={<RequireRole role="registrar"><RegistrarPublish /></RequireRole>} />
            <Route path="/registrar/ledger" element={<RequireRole role="registrar"><RegistrarLedger /></RequireRole>} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </main>
      <footer className="site-footer">
        <p>Sigil is a CS-UY 3083 course project. It is not an official NYU service.</p>
      </footer>
    </>
  );
}
