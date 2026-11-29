import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { query } from "./db.js";
import { asyncHandler, HttpError } from "./http.js";

export type Role = "student" | "instructor" | "registrar";

export interface SessionUser {
  userId: number;
  username: string;
  role: Role;
  studentId: number | null;
  instructorId: number | null;
  universityId: number | null;
}

declare module "express-session" {
  interface SessionData {
    user?: SessionUser;
  }
}

interface AppUserRow {
  user_id: number;
  username: string;
  password_hash: string;
  role: Role;
  student_id: number | null;
  instructor_id: number | null;
  university_id: number | null;
}

// Compared against when the username doesn't exist, so a wrong username and a
// wrong password take about the same time (doesn't reveal which usernames exist).
const DUMMY_HASH = bcrypt.hashSync("not-a-real-account", 10);

// Route guards. The role always comes from the server-side session, never from
// the browser, so a student can't call instructor or registrar endpoints.
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.session.user) return next(new HttpError(401, "Please sign in"));
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.session.user;
    if (!user) return next(new HttpError(401, "Please sign in"));
    if (!roles.includes(user.role)) return next(new HttpError(403, "You don't have access to this page"));
    next();
  };
}

export const authRouter = Router();

// TODO (Pratyush, Part 4 app security): login attempts are not throttled yet.
// Add per-IP and per-username rate limiting (HTTP 429) before the lookup below.
authRouter.post(
  "/login",
  asyncHandler(async (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
      throw new HttpError(400, "Username and password are required");
    }
    // bcrypt only uses the first 72 bytes, so longer passwords are rejected outright.
    if (Buffer.byteLength(password, "utf8") > 72) throw new HttpError(401, "Wrong username or password");

    const [row] = await query<AppUserRow>(
      `SELECT user_id, username, password_hash, role, student_id, instructor_id, university_id
       FROM APP_USER WHERE username = ?`,
      [username.trim()],
    );
    const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok) throw new HttpError(401, "Wrong username or password");

    const user: SessionUser = {
      userId: row.user_id,
      username: row.username,
      role: row.role,
      studentId: row.student_id,
      instructorId: row.instructor_id,
      universityId: row.university_id,
    };

    // Record the login first: if this fails, the request fails before any
    // signed-in session exists, so a failed login never leaves a valid cookie.
    await query("UPDATE APP_USER SET last_login_at = NOW() WHERE user_id = ?", [user.userId]);
    // New session id on login (prevents session fixation).
    await new Promise<void>((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.user = user;
    // Make sure the session is really stored before telling the browser it's signed in.
    await new Promise<void>((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
    res.json({ user });
  }),
);

// TODO (Pratyush, Part 4): add CSRF protection (e.g. require a same-origin header) to POST routes, including logout.
authRouter.post("/logout", (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie("sigil.sid");
    res.json({ ok: true });
  });
});

authRouter.get("/me", (req, res) => {
  res.json({ user: req.session.user ?? null });
});
