import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config } from "./config.js";
import type { PoolConnection } from "mysql2/promise";
import { audit, pool, query, withLock } from "./db.js";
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
  }
}

const pwTag = (hash: string) => createHash("sha256").update(hash).digest("hex").slice(0, 32);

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
// Each request also re-reads the account: if it was removed, its role or scope
// changed, or its password was reset since sign-in, the session ends (401).
async function currentUser(req: Request): Promise<SessionUser> {
  const user = req.session.user;
  if (!user) throw new HttpError(401, "Sign in to continue");
  const [row] = await query<Pick<AppUserRow, "role" | "student_id" | "instructor_id" | "university_id" | "password_hash">>(
    "SELECT role, student_id, instructor_id, university_id, password_hash FROM APP_USER WHERE user_id = ?",
    [user.userId],
  );
  const same =
    row &&
    row.role === user.role &&
    row.student_id === user.studentId &&
    row.instructor_id === user.instructorId &&
    row.university_id === user.universityId &&
    req.session.pwTag === pwTag(row.password_hash);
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


async function usernameKey(username: string): Promise<Buffer> {
  const [column] = await query<{ charset: string; collation: string }>(
    "SELECT CHARACTER_SET_NAME AS charset, COLLATION_NAME AS collation FROM information_schema.COLUMNS " +
      "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'APP_USER' AND COLUMN_NAME = 'username'",
  );
  if (!column || !/^[a-z0-9_]+$/.test(column.charset) || !/^[a-z0-9_]+$/.test(column.collation))
    throw new Error("Cannot read the username collation");
  const converted = `CONVERT(? USING ${column.charset})`;
  const [row] = await query<{ weight: string; round_trip: string }>(
    `SELECT HEX(WEIGHT_STRING(${converted} COLLATE ${column.collation})) AS weight,
            CONVERT(${converted} USING utf8mb4) AS round_trip`,
    [username, username],
  );
  // Keep names that the column cannot represent separate from real names.
  const weight = row!.round_trip === username ? `weight:${row!.weight}` : `raw:${username}`;
  return createHash("sha256").update(weight).digest();
}

function logLoginFailure(userId: number | undefined, action: string): void {
  if (userId === undefined) return;
  setImmediate(() => {
    audit(null, action, "APP_USER", userId).catch((err: Error) => console.error("Sign-in audit:", err.message));
  });
}

async function lockSeconds(key: Buffer): Promise<number | null> {
  const [row] = await query<{ seconds: number | null }>(
    "SELECT IF(locked_until > NOW(), TIMESTAMPDIFF(SECOND, NOW(), locked_until) + 1, NULL) AS seconds " +
      "FROM LOGIN_ATTEMPT WHERE username_key = ?", [key],
  );
  return row?.seconds ?? null;
}

const MAX_LOGIN_COUNTERS = 10_000;

async function checkCounterCapacity(db: typeof pool | PoolConnection, key: Buffer): Promise<void> {
  const [[capacity]] = (await db.execute(
    `SELECT IF(EXISTS(SELECT 1 FROM LOGIN_ATTEMPT WHERE username_key = ?), FALSE,
                EXISTS(SELECT 1 FROM LOGIN_ATTEMPT LIMIT 1 OFFSET ?)) AS full`,
    [key, MAX_LOGIN_COUNTERS - 1],
  )) as unknown as [{ full: number }[]];
  if (capacity!.full) throw new HttpError(429, "Too many sign-in attempts. Try again later.");
}

async function recordMiss(key: Buffer, previousFailures: number): Promise<number | null> {
  const { lockoutThreshold: threshold, lockoutMinutes: minutes } = config;
  const db = await pool.getConnection();
  try {
    await withLock(db, "sigil:login-counters", async () => {
      await checkCounterCapacity(db, key);
      await db.execute(
    `INSERT INTO LOGIN_ATTEMPT (username_key, failed_logins, locked_until, reap_after)
     VALUES (?, ?, IF(? >= ?, NOW() + INTERVAL ? MINUTE, NULL),
             GREATEST(NOW() + INTERVAL 1 DAY, COALESCE(locked_until, NOW())))
     ON DUPLICATE KEY UPDATE
       failed_logins = CASE WHEN locked_until > NOW() THEN LOGIN_ATTEMPT.failed_logins
                            WHEN locked_until IS NOT NULL OR reap_after <= NOW() THEN 1
                            ELSE LOGIN_ATTEMPT.failed_logins + 1 END,
       locked_until = CASE WHEN locked_until > NOW() THEN locked_until
                           WHEN LOGIN_ATTEMPT.failed_logins >= ? THEN NOW() + INTERVAL ? MINUTE
                           ELSE NULL END,
       reap_after = GREATEST(NOW() + INTERVAL 1 DAY, COALESCE(locked_until, NOW()))`,
        [key, previousFailures + 1, previousFailures + 1, threshold, minutes, threshold, minutes],
      );
    });
  } finally {
    db.release();
  }
  return lockSeconds(key);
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

      const [row] = await query<AppUserRow & { lock_seconds: number | null; failed_logins: number }>(
        `SELECT a.user_id, a.username, a.password_hash, a.role, a.student_id, a.instructor_id, a.university_id,
                COALESCE(CONCAT(s.first_name, ' ', s.last_name), NULLIF(CONCAT_WS(' ', i.first_name, i.last_name), '')) AS display_name,
                IF(a.locked_until IS NULL, a.failed_logins, 0) AS failed_logins,
                IF(a.locked_until > NOW(), TIMESTAMPDIFF(SECOND, NOW(), a.locked_until) + 1, NULL) AS lock_seconds
         FROM APP_USER a
         LEFT JOIN STUDENT s ON s.student_id = a.student_id
         LEFT JOIN INSTRUCTOR i ON i.instructor_id = a.instructor_id
         WHERE a.username = ?`,
        [username],
      );

      const key = await usernameKey(row?.username ?? username);
      const sharedLock = await lockSeconds(key);
      const seconds = Math.max(sharedLock ?? 0, row?.lock_seconds ?? 0);
      if (seconds) {
        logLoginFailure(row?.user_id, "login_blocked");
        throw lockedError(seconds);
      }
      // Apply admission to both known and unknown names before checking a password.
      await checkCounterCapacity(pool, key);
      const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
      if (!row || !ok) {
        const locked = await recordMiss(key, row?.failed_logins ?? 0);
        logLoginFailure(row?.user_id, locked ? "login_locked" : "login_failed");
        if (locked) throw lockedError(locked);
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
      const [cleared] = await pool.execute(
        `UPDATE APP_USER a LEFT JOIN LOGIN_ATTEMPT l ON l.username_key = ?
         SET a.last_login_at = NOW(), a.failed_logins = 0, a.locked_until = NULL,
             l.failed_logins = 0, l.locked_until = NULL
         WHERE a.user_id = ? AND (a.locked_until IS NULL OR a.locked_until <= NOW())
           AND (l.locked_until IS NULL OR l.locked_until <= NOW())`,
        [key, user.userId],
      );
      if ((cleared as { affectedRows: number }).affectedRows === 0) throw lockedError(config.lockoutMinutes * 60);
      await audit(user.userId, "login_succeeded", "APP_USER", user.userId);
      // New session id on login (prevents session fixation).
      await new Promise<void>((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
      req.session.user = user;
      req.session.pwTag = pwTag(row.password_hash);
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
