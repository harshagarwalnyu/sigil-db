import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config } from "./config.js";
import { audit, pool, query } from "./db.js";
import { asyncHandler, HttpError, parse } from "./http.js";

export type Role = "student" | "instructor" | "registrar";

export interface SessionUser {
  userId: number;
  username: string;
  role: Role;
  studentId: number | null;
  instructorId: number | null;
  universityId: number | null;
  displayName: string | null; // student or instructor name; null for registrar accounts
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
  display_name: string | null;
}

// Compared against when the username doesn't exist, so a wrong username and a
// wrong password take about the same time (doesn't reveal which usernames exist).
const DUMMY_HASH = bcrypt.hashSync("not-a-real-account", 10);

// Route guards. The role always comes from the server-side session, never from
// the browser, so a student can't call instructor or registrar endpoints.
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.session.user) return next(new HttpError(401, "Sign in to continue"));
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.session.user;
    if (!user) return next(new HttpError(401, "Sign in to continue"));
    if (!roles.includes(user.role)) return next(new HttpError(403, "You do not have access to this page"));
    next();
  };
}

const LoginBody = z.object({
  username: z.string().trim().min(1, "Username is required").max(50, "Username is too long"),
  password: z.string().min(1, "Password is required").max(200, "Password is too long"),
});

// Builds the auth routes. loginLimit = sign-in attempts per IP per 15 minutes
// (tests pass a small number to check the 429 path).
export function createAuthRouter(loginLimit = config.loginRateLimit) {
  const authRouter = Router();
  const windowMs = 15 * 60 * 1000;

  // Per-IP throttle, applied before any database lookup or bcrypt work.
  const loginThrottle = rateLimit({
    windowMs,
    limit: loginLimit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(
        new HttpError(429, "Too many sign-in attempts from this network. Try again in 15 minutes.", {
          retryAfterSeconds: windowMs / 1000,
        }),
      ),
  });

  authRouter.post(
    "/login",
    loginThrottle,
    asyncHandler(async (req, res) => {
      const { username, password } = parse(LoginBody, req.body ?? {});
      // bcrypt only uses the first 72 bytes, so longer passwords are rejected outright.
      if (Buffer.byteLength(password, "utf8") > 72) throw new HttpError(401, "Wrong username or password");

      const [row] = await query<AppUserRow & { lock_seconds: number | null }>(
        `SELECT a.user_id, a.username, a.password_hash, a.role, a.student_id, a.instructor_id, a.university_id,
                COALESCE(CONCAT(s.first_name, ' ', s.last_name), NULLIF(CONCAT_WS(' ', i.first_name, i.last_name), '')) AS display_name,
                IF(a.locked_until > NOW(), TIMESTAMPDIFF(SECOND, NOW(), a.locked_until) + 1, NULL) AS lock_seconds
         FROM APP_USER a
         LEFT JOIN STUDENT s ON s.student_id = a.student_id
         LEFT JOIN INSTRUCTOR i ON i.instructor_id = a.instructor_id
         WHERE a.username = ?`,
        [username],
      );
      // Account lockout is checked before bcrypt, so a locked account costs no hashing.
      if (row?.lock_seconds) {
        await audit(null, "login_blocked", "APP_USER", row.user_id);
        throw lockedError(row.lock_seconds);
      }
      const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
      if (!row || !ok) {
        if (row) {
          // Count the miss; on the Nth miss in a row, lock the account and reset the count.
          // (MySQL applies SET left to right, so locked_until reads the old count.)
          await query(
            `UPDATE APP_USER
             SET locked_until = IF(failed_logins + 1 >= ?, NOW() + INTERVAL ? MINUTE, locked_until),
                 failed_logins = IF(failed_logins + 1 >= ?, 0, failed_logins + 1)
             WHERE user_id = ? AND (locked_until IS NULL OR locked_until <= NOW())`,
            [config.lockoutThreshold, config.lockoutMinutes, config.lockoutThreshold, row.user_id],
          );
          const [now] = await query<{ locked: number }>(
            "SELECT locked_until > NOW() AS locked FROM APP_USER WHERE user_id = ?",
            [row.user_id],
          );
          await audit(null, now?.locked ? "login_locked" : "login_failed", "APP_USER", row.user_id);
          if (now?.locked) throw lockedError(config.lockoutMinutes * 60);
        }
        throw new HttpError(401, "Wrong username or password");
      }

    const user: SessionUser = {
      userId: row.user_id,
      username: row.username,
      role: row.role,
      studentId: row.student_id,
      instructorId: row.instructor_id,
      universityId: row.university_id,
      displayName: row.display_name,
    };

      // Record the login first: if this fails, the request fails before any
      // signed-in session exists, so a failed login never leaves a valid cookie.
      // Only if no parallel request locked the account while bcrypt was running.
      const [cleared] = await pool.query(
        `UPDATE APP_USER SET last_login_at = NOW(), failed_logins = 0, locked_until = NULL
         WHERE user_id = ? AND (locked_until IS NULL OR locked_until <= NOW())`,
        [user.userId],
      );
      if ((cleared as { affectedRows: number }).affectedRows !== 1) throw lockedError(config.lockoutMinutes * 60);
      await audit(user.userId, "login_succeeded", "APP_USER", user.userId);
      // New session id on login (prevents session fixation).
      await new Promise<void>((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
      req.session.user = user;
      // Make sure the session is really stored before telling the browser it's signed in.
      await new Promise<void>((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
      res.json({ user });
    }),
  );

  // Cross-site POSTs (CSRF) are refused for all API writes by sameOriginWrites in app.ts.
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

  return authRouter;
}

function lockedError(seconds: number): HttpError {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return new HttpError(
    423,
    `This account is locked because of too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    { retryAfterSeconds: seconds },
  );
}
