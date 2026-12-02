import bcrypt from "bcryptjs";
import { Router, type Request } from "express";
import type { PoolConnection, ProcedureCallPacket, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { config } from "../config.js";
import { query, withActor } from "../db.js";
import { asyncHandler, HttpError, parse } from "../http.js";

export const accountsRouter = Router();

const Role = z.enum(["student", "instructor"]);
const id = z.number().int().min(1).max(2147483647);
const pathId = z.coerce.number().pipe(id);
const text = (max: number) => z.string().trim().min(1).max(max);
const password = z.string().refine((value) => {
  const bytes = Buffer.byteLength(value, "utf8");
  return bytes >= 12 && bytes <= 72;
}, "Enter a password of 12 to 72 bytes.");
const credentials = {
  username: z.string().min(3).max(50).regex(/^[a-z0-9_]{3,50}$/, "Use 3 to 50 lowercase letters, digits, or underscores.")
    .refine((value) => !/[^a-z0-9_]/.test(value), "Use only lowercase letters, digits, or underscores."),
  password,
};
const existing = z.object({ id }).strict();
const student = z.object({
  firstName: text(25),
  lastName: text(25),
  email: z.string().trim().email().max(50),
  netid: z.string().length(6).regex(/^[a-z]{2}[0-9]{4}$/, "Use two lowercase letters followed by four digits.").optional(),
  dateOfBirth: z.iso.date().refine(
    (value) => value >= "1000-01-01" && value <= new Date().toISOString().slice(0, 10),
    "Enter a valid date of birth that is today or earlier.",
  ),
}).strict();
const instructor = z.object({
  firstName: text(100),
  lastName: text(100),
  email: z.string().trim().email().max(255),
}).strict();
const CreateBody = z.discriminatedUnion("role", [
  z.object({ role: z.literal("student"), ...credentials, profile: z.union([existing, z.object({ create: student }).strict()]) }).strict(),
  z.object({ role: z.literal("instructor"), ...credentials, profile: z.union([existing, z.object({ create: instructor }).strict()]) }).strict(),
]);
const PasswordBody = z.object({ password }).strict();
const EmptyBody = z.object({}).strict();
const UserParams = z.object({ userId: pathId });
const ListQuery = z.object({
  cursor: pathId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  q: z.string().trim().max(201).default(""),
}).strict();
const ProfileQuery = z.object({ role: Role, q: z.string().trim().max(255).default("") }).strict();

const accountName = "CASE WHEN a.role = 'student' THEN CONCAT_WS(' ', s.first_name, s.last_name) ELSE CONCAT_WS(' ', i.first_name, i.last_name) END";
const scopedAccounts = `FROM APP_USER a
  LEFT JOIN STUDENT s ON s.student_id = a.student_id
  LEFT JOIN INSTRUCTOR i ON i.instructor_id = a.instructor_id
  WHERE ((a.role = 'student' AND s.university_id = ?) OR (a.role = 'instructor' AND i.university_id = ?))`;

function registrar(req: Request) {
  const { userId, universityId } = req.session.user!;
  if (universityId === null) throw new HttpError(403, "Your account has no university.");
  return { userId, universityId };
}

async function accountTransaction<T>(db: PoolConnection, missing: string, write: () => Promise<T>): Promise<T> {
  try {
    await db.beginTransaction();
    const result = await write();
    await db.commit();
    return result;
  } catch (error) {
    await db.rollback().catch(() => db.destroy());
    if (error instanceof HttpError) throw error;
    const { code, errno, sqlState } = error as { code?: string; errno?: number; sqlState?: string };
    if (sqlState === "45000") {
      if (errno === 51003) throw new HttpError(403, "You do not have access to this page");
      if (errno === 51004) throw new HttpError(404, missing);
      if (errno === 51009) throw new HttpError(409, "Account or profile is already in use.");
    }
    // MySQL errors can include bound values. Keep only diagnostic codes.
    throw Object.assign(new Error("Account write failed"), { code, errno });
  }
}

accountsRouter.get("/", asyncHandler(async (req, res) => {
  const { universityId } = registrar(req);
  const { cursor, limit, q } = parse(ListQuery, req.query);
  const accounts = await query<{ user_id: number }>(
    `SELECT a.user_id, a.username, a.role, a.student_id, a.instructor_id, a.last_login_at, a.locked_until,
            a.failed_logins, COALESCE(a.locked_until > NOW(), 0) AS locked, ${accountName} AS display_name
     ${scopedAccounts}
       AND (? IS NULL OR a.user_id < ?)
       AND (INSTR(a.username, ?) > 0 OR INSTR(${accountName}, ?) > 0)
     ORDER BY a.user_id DESC LIMIT ?`,
    [universityId, universityId, cursor ?? null, cursor ?? null, q, q, limit + 1],
  );
  const page = accounts.slice(0, limit);
  res.json({
    accounts: page,
    nextCursor: accounts.length > limit ? page.at(-1)!.user_id : null,
    resetsAllowed: config.passwordResets,
  });
}));

const profiles = {
  student: { table: "STUDENT", key: "student_id", createAccount: "CALL create_student_account(?, ?, ?, ?)" },
  instructor: { table: "INSTRUCTOR", key: "instructor_id", createAccount: "CALL create_instructor_account(?, ?, ?, ?)" },
} as const;

accountsRouter.get("/profiles", asyncHandler(async (req, res) => {
  const { universityId } = registrar(req);
  const { role, q } = parse(ProfileQuery, req.query);
  const { table, key } = profiles[role];
  const rows = await query(
    `SELECT p.${key} AS id, CONCAT_WS(' ', p.first_name, p.last_name) AS name, p.email
     FROM ${table} p LEFT JOIN APP_USER a ON a.${key} = p.${key}
     WHERE p.university_id = ? AND a.user_id IS NULL
       AND (INSTR(CONCAT_WS(' ', p.first_name, p.last_name), ?) > 0 OR INSTR(p.email, ?) > 0
            OR CAST(p.${key} AS CHAR) = ?)
     ORDER BY p.last_name, p.first_name, p.${key} LIMIT 101`,
    [universityId, q, q, q],
  );
  res.json({ profiles: rows.slice(0, 100), hasMore: rows.length > 100 });
}));

accountsRouter.post("/", asyncHandler(async (req, res) => {
  const { userId: actorId } = registrar(req);
  const body = parse(CreateBody, req.body ?? {});
  const hash = await bcrypt.hash(body.password, 10);
  const userId = await withActor(actorId, (db) =>
    accountTransaction(db, "Profile not found.", async () => {
      let profileId: number;
      if ("id" in body.profile) {
        profileId = body.profile.id;
      } else {
        const { firstName, lastName, email } = body.profile.create;
        if (body.role === "student") {
          await db.query(
            "CALL create_student_profile(?, ?, ?, ?, ?, ?, @account_profile_id)",
            [actorId, firstName, lastName, email, body.profile.create.dateOfBirth, body.profile.create.netid ?? null],
          );
        } else {
          await db.query(
            "CALL create_instructor_profile(?, ?, ?, ?, @account_profile_id)",
            [actorId, firstName, lastName, email],
          );
        }
        const [[created]] = await db.query<(RowDataPacket & { id: number })[]>("SELECT @account_profile_id AS id");
        profileId = created!.id;
      }
      const [[rows]] = await db.query<ProcedureCallPacket<(RowDataPacket & { user_id: number })[]>>(
        profiles[body.role].createAccount,
        [actorId, body.username, hash, profileId],
      );
      return rows[0]!.user_id;
    }),
  );
  res.status(201).json({ userId, username: body.username });
}));

async function updateAccount(req: Request, hash?: string) {
  const { userId: actorId } = registrar(req);
  const { userId } = parse(UserParams, req.params);
  await withActor(actorId, (db) => accountTransaction(db, "Account not found.", async () => {
    if (hash !== undefined) {
      await db.query("CALL reset_account_password(?, ?, ?)", [actorId, userId, hash]);
    } else {
      await db.query("CALL unlock_account(?, ?)", [actorId, userId]);
    }
  }));
}

accountsRouter.post("/:userId/password", asyncHandler(async (req, res) => {
  registrar(req);
  if (!config.passwordResets) throw new HttpError(403, "Password changes are turned off on the public demo.");
  const body = parse(PasswordBody, req.body ?? {});
  await updateAccount(req, await bcrypt.hash(body.password, 10));
  res.json({ ok: true });
}));

accountsRouter.post("/:userId/unlock", asyncHandler(async (req, res) => {
  parse(EmptyBody, req.body ?? {});
  await updateAccount(req);
  res.json({ ok: true });
}));
