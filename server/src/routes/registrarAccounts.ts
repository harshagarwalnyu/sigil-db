import bcrypt from "bcryptjs";
import { Router, type Request } from "express";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { audit, nextIds, query, withActor, withLock } from "../db.js";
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

async function accountTransaction<T>(db: PoolConnection, write: () => Promise<T>): Promise<T> {
  try {
    await db.beginTransaction();
    const result = await write();
    await db.commit();
    return result;
  } catch (error) {
    await db.rollback().catch(() => db.destroy());
    if (error instanceof HttpError) throw error;
    const code = (error as { code?: string }).code;
    if (code === "ER_DUP_ENTRY") throw new HttpError(409, "Account or profile is already in use.");
    // MySQL errors can include bound values. Keep the error code for diagnosis.
    throw Object.assign(new Error("Account write failed"), { code });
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
  res.json({ accounts: page, nextCursor: accounts.length > limit ? page.at(-1)!.user_id : null });
}));

const profiles = {
  student: { table: "STUDENT", key: "student_id" },
  instructor: { table: "INSTRUCTOR", key: "instructor_id" },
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
  const actor = registrar(req);
  const body = parse(CreateBody, req.body ?? {});
  const hash = await bcrypt.hash(body.password, 10);
  const { table, key } = profiles[body.role];
  const userId = await withActor(actor.userId, (db) => {
    const createAccount = () => accountTransaction(db, async () => {
      let profileId: number;
      if ("id" in body.profile) {
        const [rows] = await db.query<RowDataPacket[]>(
          `SELECT ${key} FROM ${table} WHERE ${key} = ? AND university_id = ? FOR UPDATE`,
          [body.profile.id, actor.universityId],
        );
        if (!rows.length) throw new HttpError(404, "Profile not found.");
        profileId = body.profile.id;
      } else {
        const { firstName, lastName, email } = body.profile.create;
        if (body.role === "student") {
          [profileId] = await nextIds(db, "STUDENT");
          await db.query(
            "INSERT INTO STUDENT (student_id, university_id, first_name, last_name, email, date_of_birth) VALUES (?, ?, ?, ?, ?, ?)",
            [profileId, actor.universityId, firstName, lastName, email, body.profile.create.dateOfBirth],
          );
        } else {
          const [result] = await db.query<ResultSetHeader>(
            "INSERT INTO INSTRUCTOR (university_id, first_name, last_name, email) VALUES (?, ?, ?, ?)",
            [actor.universityId, firstName, lastName, email],
          );
          profileId = result.insertId;
        }
        await audit(actor.userId, `${body.role}_created`, table, profileId, { universityId: actor.universityId }, db);
      }
      const [result] = await db.query<ResultSetHeader>(
        "INSERT INTO APP_USER (username, password_hash, role, student_id, instructor_id) VALUES (?, ?, ?, ?, ?)",
        [body.username, hash, body.role, body.role === "student" ? profileId : null, body.role === "instructor" ? profileId : null],
      );
      await audit(actor.userId, "account_created", "APP_USER", result.insertId, { universityId: actor.universityId, profileId, role: body.role }, db);
      return result.insertId;
    });
    // Keep the ID lock until the transaction commits, so the next allocation sees the new student.
    return body.role === "student" && "create" in body.profile
      ? withLock(db, "sigil-ids:student", createAccount)
      : createAccount();
  });
  res.status(201).json({ userId, username: body.username });
}));

async function updateAccount(req: Request, hash?: string) {
  const actor = registrar(req);
  const { userId } = parse(UserParams, req.params);
  await withActor(actor.userId, (db) => accountTransaction(db, async () => {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT a.user_id, a.failed_logins, a.locked_until ${scopedAccounts} AND a.user_id = ? FOR UPDATE`,
      [actor.universityId, actor.universityId, userId],
    );
    const target = rows[0];
    if (!target) throw new HttpError(404, "Account not found.");
    if (hash) {
      await db.query("UPDATE APP_USER SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE user_id = ?", [hash, target.user_id]);
    } else {
      if (target.failed_logins === 0 && target.locked_until === null) return;
      await db.query("UPDATE APP_USER SET failed_logins = 0, locked_until = NULL WHERE user_id = ?", [target.user_id]);
    }
    await audit(actor.userId, hash ? "account_password_reset" : "account_unlocked", "APP_USER", target.user_id, { universityId: actor.universityId }, db);
  }));
}

accountsRouter.post("/:userId/password", asyncHandler(async (req, res) => {
  const body = parse(PasswordBody, req.body ?? {});
  await updateAccount(req, await bcrypt.hash(body.password, 10));
  res.json({ ok: true });
}));

accountsRouter.post("/:userId/unlock", asyncHandler(async (req, res) => {
  parse(EmptyBody, req.body ?? {});
  await updateAccount(req);
  res.json({ ok: true });
}));
