import { Router } from "express";
import { z } from "zod";
import { query, withActor } from "../db.js";
import { asyncHandler, HttpError, parse } from "../http.js";
import { accountTransaction, registrar } from "./registrarAccounts.js";

export const peopleRouter = Router();

const pathId = z.coerce.number().int().min(1).max(2147483647);
const text = (max: number) => z.string().trim().min(1).max(max);
const nonempty = (body: object) => Object.keys(body).length > 0;
const StudentPatch = z.object({
  firstName: text(25),
  lastName: text(25),
  email: z.string().trim().email().max(50),
  dateOfBirth: z.iso.date().refine(
    (value) => value >= "1000-01-01" && value <= new Date().toISOString().slice(0, 10),
    "Enter a valid date of birth that is today or earlier.",
  ),
  netid: z.string().length(6).regex(/^[a-z]{2}[0-9]{4}$/, "Use two lowercase letters followed by four digits.").nullable(),
}).partial().strict().refine(nonempty, "Enter at least one change.");
const InstructorPatch = z.object({
  firstName: text(100),
  lastName: text(100),
  email: z.string().trim().email().max(255).nullable(),
  department: text(255).nullable(),
}).partial().strict().refine(nonempty, "Enter at least one change.");
const ReasonBody = z.object({ reason: text(500) }).strict();
const ProfileParams = z.object({ profileId: pathId }).strict();
const ListQuery = z.object({
  cursor: pathId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  q: z.string().trim().max(255).default(""),
  includeArchived: z.enum(["true", "false"]).default("false"),
}).strict();

const directories = [
  {
    path: "students", table: "STUDENT", key: "student_id", searchField: "p.netid",
    details: "p.date_of_birth, p.netid", patch: StudentPatch, missing: "Student not found.",
    edit: "CALL update_student_profile(?, ?, ?)", archive: "CALL archive_student_profile(?, ?, ?)",
  },
  {
    path: "instructors", table: "INSTRUCTOR", key: "instructor_id", searchField: "p.department",
    details: "p.department", patch: InstructorPatch, missing: "Instructor not found.",
    edit: "CALL update_instructor_profile(?, ?, ?)", archive: "CALL archive_instructor_profile(?, ?, ?)",
  },
] as const;

for (const directory of directories) {
  const { path, table, key, details, searchField, missing } = directory;
  const from = `FROM ${table} p LEFT JOIN APP_USER a ON a.${key} = p.${key} WHERE p.university_id = ?`;
  const columns = `p.${key} AS id, p.first_name, p.last_name, p.email, p.archived_at, a.user_id, a.username`;

  peopleRouter.get(`/${path}`, asyncHandler(async (req, res) => {
    const { universityId } = registrar(req);
    const { q, cursor, limit, includeArchived } = parse(ListQuery, req.query);
    const rows = await query<{ id: number }>(
      `SELECT ${columns}, ${searchField} ${from}
         AND (? OR p.archived_at IS NULL)
         AND (? IS NULL OR p.${key} < ?)
         AND (INSTR(CONCAT_WS(' ', p.first_name, p.last_name), ?) > 0 OR INSTR(p.email, ?) > 0
              OR INSTR(${searchField}, ?) > 0 OR CAST(p.${key} AS CHAR) = ?)
       ORDER BY p.${key} DESC LIMIT ?`,
      [universityId, includeArchived === "true", cursor ?? null, cursor ?? null, q, q, q, q, limit + 1],
    );
    const page = rows.slice(0, limit);
    res.json({ [path]: page, nextCursor: rows.length > limit ? page.at(-1)!.id : null });
  }));

  peopleRouter.get(`/${path}/:profileId`, asyncHandler(async (req, res) => {
    const { universityId } = registrar(req);
    const { profileId } = parse(ProfileParams, req.params);
    const [profile] = await query(`SELECT ${columns}, ${details} ${from} AND p.${key} = ?`, [universityId, profileId]);
    if (!profile) throw new HttpError(404, missing);
    res.json({ profile });
  }));

  peopleRouter.patch(`/${path}/:profileId`, asyncHandler(async (req, res) => {
    const { userId } = registrar(req);
    const { profileId } = parse(ProfileParams, req.params);
    const patch = parse(directory.patch, req.body ?? {});
    await withActor(userId, (db) => accountTransaction(db, missing, async () => {
      await db.query(directory.edit, [userId, profileId, JSON.stringify(patch)]);
    }));
    res.json({ ok: true });
  }));

  peopleRouter.post(`/${path}/:profileId/archive`, asyncHandler(async (req, res) => {
    const { userId } = registrar(req);
    const { profileId } = parse(ProfileParams, req.params);
    const { reason } = parse(ReasonBody, req.body ?? {});
    await withActor(userId, (db) => accountTransaction(db, missing, async () => {
      await db.query(directory.archive, [userId, profileId, reason]);
    }));
    res.json({ ok: true });
  }));
}
