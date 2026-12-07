import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { ResultSetHeader } from "mysql2/promise";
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
    // Fingerprint of the password hash at sign-in: a password reset ends older sessions.
    pwTag?: string;
    // Deactivation advances the version so old sessions stay closed after reactivation.
    accountVersion?: number;
  }
}

const pwTag = (hash: string) => createHash("sha256").update(hash).digest("hex").slice(0, 32);

interface AppUserRow {
  user_id: number;
  username: string;
  password_hash: string;
  session_version: number;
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
// Each request also re-reads the account: if it was removed, its role or scope
// changed, or it was deactivated or its password was reset, the session ends (401).
async function currentUser(req: Request): Promise<SessionUser> {
  const user = req.session.user;
  if (!user) throw new HttpError(401, "Sign in to continue");
  const [row] = await query<Pick<AppUserRow, "role" | "student_id" | "instructor_id" | "university_id" | "password_hash" | "session_version">>(
    "SELECT role, student_id, instructor_id, university_id, password_hash, session_version FROM APP_USER WHERE user_id = ? AND disabled_at IS NULL",
    [user.userId],
  );
  const same =
    row &&
    row.role === user.role &&
    row.student_id === user.studentId &&
    row.instructor_id === user.instructorId &&
    row.university_id === user.universityId &&
    req.session.pwTag === pwTag(row.password_hash) &&
    (req.session.accountVersion ?? 0) === row.session_version;
  if (!same) {
    await new Promise<void>((resolve) => req.session.destroy(() => resolve()));
    throw new HttpError(401, "Your account changed. Sign in again.");
  }
  return user;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  currentUser(req).then(() => next(), next);
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    currentUser(req).then((user) => {
      if (!roles.includes(user.role)) return next(new HttpError(403, "You do not have access to this page"));
      next();
    }, next);
  };
}

// Unknown usernames get the same lockout as real accounts (same count, same 423), so
// the response never tells an attacker which usernames exist. Kept in memory, bounded.
// Two spellings that MySQL treats as the same username ("Ghost", "ghost", "ghóst", a
// trailing space...) must share one counter, as they would share one APP_USER row. So the
// key is MySQL's own sort weight for the name under the username column's collation:
// the same engine decides equality on both sides, with no copy of the rules in JS.
let usernameCollation: Promise<string> | null = null;
async function ghostKey(username: string): Promise<string> {
  usernameCollation ??= query<{ c: string }>(
    `SELECT COLLATION_NAME AS c FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'APP_USER' AND COLUMN_NAME = 'username'`,
  ).then(([r]) => {
    if (!r || !/^[a-z0-9_]+$/.test(r.c)) throw new Error("Cannot read the username collation");
    return r.c;
  });
  const collation = await usernameCollation.catch((err) => {
    usernameCollation = null; // try again on the next request
    throw err;
  });
  // The collation name is checked above, so it is safe in the SQL text; the username is a parameter.
  const [row] = await query<{ k: string }>(
    `SELECT HEX(WEIGHT_STRING(CONVERT(? USING utf8mb4) COLLATE ${collation})) AS k`,
    [username],
  );
  return row!.k;
}
const ghostFails = new Map<string, { fails: number; lockedUntil: number }>();
function ghostLockSeconds(key: string): number | null {
  const g = ghostFails.get(key);
  if (!g || g.lockedUntil <= Date.now()) return null;
  return Math.ceil((g.lockedUntil - Date.now()) / 1000);
}
function ghostMiss(key: string): boolean {
  const g = ghostFails.get(key);
  // A parallel request may have set the lock while this one was in bcrypt: keep it.
  if (g && g.lockedUntil > Date.now()) return true;
  const fails = (g && g.lockedUntil !== 0 ? 0 : g?.fails ?? 0) + 1; // an expired lock starts over
  ghostFails.delete(key); // re-insert so the Map stays in least-recently-used order
  if (ghostFails.size >= 10_000) ghostFails.delete(ghostFails.keys().next().value!);
  const locked = fails >= config.lockoutThreshold;
  ghostFails.set(key, { fails: locked ? 0 : fails, lockedUntil: locked ? Date.now() + config.lockoutMinutes * 60_000 : 0 });
  return locked;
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
        `SELECT a.user_id, a.username, a.password_hash, a.role, a.student_id, a.instructor_id, a.university_id, a.session_version,
                COALESCE(CONCAT(s.first_name, ' ', s.last_name), NULLIF(CONCAT_WS(' ', i.first_name, i.last_name), '')) AS display_name,
                IF(a.locked_until > NOW(), TIMESTAMPDIFF(SECOND, NOW(), a.locked_until) + 1, NULL) AS lock_seconds
         FROM APP_USER a
         LEFT JOIN STUDENT s ON s.student_id = a.student_id
         LEFT JOIN INSTRUCTOR i ON i.instructor_id = a.instructor_id
         WHERE a.username = ? AND a.disabled_at IS NULL`,
        [username],
      );
      // Account lockout is checked before bcrypt, so a locked account costs no hashing.
      if (row?.lock_seconds) {
        await audit(null, "login_blocked", "APP_USER", row.user_id);
        throw lockedError(row.lock_seconds);
      }
      const ghost = row ? null : await ghostKey(username);
      const ghostLock = ghost ? ghostLockSeconds(ghost) : null;
      if (ghostLock) throw lockedError(ghostLock);
      const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
      if (!row || !ok) {
        if (row) {
          // Count the miss; on the Nth miss in a row, lock the account and reset the count.
          // (MySQL applies SET left to right, so locked_until reads the old count.)
          const [missed] = await pool.query<ResultSetHeader>(
            `UPDATE APP_USER
             SET locked_until = IF(failed_logins + 1 >= ?, NOW() + INTERVAL ? MINUTE, locked_until),
                 failed_logins = IF(failed_logins + 1 >= ?, 0, failed_logins + 1)
             WHERE user_id = ? AND CAST(password_hash AS BINARY) = CAST(? AS BINARY)
               AND disabled_at IS NULL AND session_version = ?
               AND (locked_until IS NULL OR locked_until <= NOW())`,
            [config.lockoutThreshold, config.lockoutMinutes, config.lockoutThreshold, row.user_id, row.password_hash, row.session_version],
          );
          if (missed.affectedRows === 0) throw new HttpError(401, "Wrong username or password");
          const [now] = await query<{ locked: number }>(
            "SELECT locked_until > NOW() AS locked FROM APP_USER WHERE user_id = ? AND CAST(password_hash AS BINARY) = CAST(? AS BINARY) AND disabled_at IS NULL AND session_version = ?",
            [row.user_id, row.password_hash, row.session_version],
          );
          if (!now) throw new HttpError(401, "Wrong username or password");
          await audit(null, now?.locked ? "login_locked" : "login_failed", "APP_USER", row.user_id);
          if (now?.locked) throw lockedError(config.lockoutMinutes * 60);
        } else if (ghostMiss(ghost!)) throw lockedError(config.lockoutMinutes * 60);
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
      const [cleared] = await pool.query<ResultSetHeader>(
        `UPDATE APP_USER SET last_login_at = NOW(), failed_logins = 0, locked_until = NULL
         WHERE user_id = ? AND CAST(password_hash AS BINARY) = CAST(? AS BINARY)
           AND disabled_at IS NULL AND session_version = ?
           AND (locked_until IS NULL OR locked_until <= NOW())`,
        [user.userId, row.password_hash, row.session_version],
      );
      if (cleared.affectedRows === 0) throw new HttpError(401, "Wrong username or password");
      await audit(user.userId, "login_succeeded", "APP_USER", user.userId);
      // New session id on login (prevents session fixation).
      await new Promise<void>((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
      req.session.user = user;
      req.session.pwTag = pwTag(row.password_hash);
      req.session.accountVersion = row.session_version;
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

  // The client restores sign-in from here, so it gets the same account check as the guards.
  authRouter.get("/me", (req, res, next) => {
    if (!req.session.user) return void res.json({ user: null });
    currentUser(req).then(
      (user) => res.json({ user }),
      (err) => (err instanceof HttpError && err.status === 401 ? res.json({ user: null }) : next(err)),
    );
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
