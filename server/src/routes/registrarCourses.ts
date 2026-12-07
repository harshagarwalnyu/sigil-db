import { Router, type Request } from "express";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { audit, pool, query, termOrder, withActor, withLock } from "../db.js";
import { asyncHandler, HttpError, parse } from "../http.js";

export const coursesRouter = Router();

const id = z.number().int().min(1).max(2147483647);
const pathId = z.coerce.number().pipe(id);
const text = (max: number) => z.string().trim().min(1).max(max);
const courseFields = {
  instructorId: id,
  courseCode: text(50),
  title: text(255),
  creditHours: id,
  term: text(50).regex(/^(Winter|Spring|Summer|Fall|Autumn) \d{4}$/, "Enter a term such as Fall 2026."),
  section: text(10),
  submissionDeadline: z.iso.datetime({ offset: true }).refine((value) => {
    if (!Number.isFinite(Date.parse(value))) return false;
    const utc = new Date(value).toISOString();
    return utc.length === 24 && utc.slice(0, 4) >= "1000";
  }, "Enter a deadline within the database date range.").nullable(),
};
const CourseCreate = z.object({ ...courseFields, section: courseFields.section.default("001") }).strict();
const CoursePatch = z.object(courseFields).partial().strict().refine((body) => Object.keys(body).length > 0, "Enter at least one change.");
const CourseParams = z.object({ courseId: pathId }).strict();
const DropParams = z.object({ courseId: pathId, studentId: pathId }).strict();
const ReasonBody = z.object({ reason: text(500) }).strict();
const EnrollBody = z.object({ studentId: id }).strict();
const search = z.string().trim().max(255).default("");
const ListQuery = z.object({
  cursor: pathId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  q: search,
  term: text(50).optional(),
  includeArchived: z.enum(["true", "false"]).default("false"),
}).strict();
const ProfileQuery = z.object({ role: z.enum(["student", "instructor"]), q: search }).strict();

const columns = {
  instructorId: "instructor_id",
  courseCode: "course_code",
  title: "title",
  creditHours: "credit_hours",
  term: "term",
  section: "section",
  submissionDeadline: "submission_deadline",
} as const;
const profiles = {
  student: { table: "STUDENT", key: "student_id" },
  instructor: { table: "INSTRUCTOR", key: "instructor_id" },
} as const;

const scopedCourses = "FROM COURSE c JOIN INSTRUCTOR i ON i.instructor_id = c.instructor_id WHERE i.university_id = ?";
const courseColumns = `c.course_id, c.instructor_id, c.course_code, c.title, c.credit_hours, c.term, c.section,
  CONVERT_TZ(c.submission_deadline, @@session.time_zone, '+00:00') AS submission_deadline,
  CONVERT_TZ(c.archived_at, @@session.time_zone, '+00:00') AS archived_at,
  CONCAT_WS(' ', i.first_name, i.last_name) AS instructor,
  (c.archived_at IS NULL AND (c.submission_deadline IS NULL OR NOW() <= c.submission_deadline)) AS open,
  EXISTS (SELECT 1 FROM GRADE g WHERE g.course_id = c.course_id) AS has_final,
  EXISTS (SELECT 1 FROM ENROLLMENT e WHERE e.course_id = c.course_id) AS has_enrollment`;

function registrar(req: Request) {
  const { userId, universityId } = req.session.user!;
  if (universityId === null) throw new HttpError(403, "Your account has no university.");
  return { userId, universityId };
}

async function courseWrite<T>(req: Request, write: (db: PoolConnection, actor: ReturnType<typeof registrar>) => Promise<T>) {
  const actor = registrar(req);
  return withActor(actor.userId, (db) => withLock(db, "sigil-ids:grade", async () => {
    try {
      await db.beginTransaction();
      const result = await write(db, actor);
      await db.commit();
      return result;
    } catch (error) {
      await db.rollback().catch(() => db.destroy());
      if (error instanceof HttpError) throw error;
      const { code, sqlState, message } = error as { code?: string; sqlState?: string; message?: string };
      if (code === "ER_DUP_ENTRY") throw new HttpError(409, "This course or enrollment is already in use.");
      if (code === "ER_LOCK_DEADLOCK") throw new HttpError(503, "Someone else is saving the same records. Try again in a moment.");
      if (sqlState === "45000") throw new HttpError(409, message ?? "The course or enrollment is closed.");
      throw Object.assign(new Error("Course or enrollment write failed"), { code });
    }
  }));
}

async function scopedCourse(universityId: number, courseId: number, db?: PoolConnection) {
  const [rows] = await (db ?? pool).query<RowDataPacket[]>(
    `SELECT ${courseColumns} ${scopedCourses} AND c.course_id = ?${db ? " FOR UPDATE OF c" : ""}`,
    [universityId, courseId],
  );
  if (!rows.length) throw new HttpError(404, "Course not found.");
  return rows[0]!;
}

async function lockProfile(db: PoolConnection, role: keyof typeof profiles, universityId: number, profileId: number, requireActive = true) {
  const { table, key } = profiles[role];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT archived_at FROM ${table} WHERE ${key} = ? AND university_id = ? FOR UPDATE`,
    [profileId, universityId],
  );
  if (!rows.length) throw new HttpError(404, role === "student" ? "Student not found." : "Instructor not found.");
  if (requireActive && rows[0]!.archived_at !== null) {
    throw new HttpError(409, role === "student" ? "This student is archived." : "This instructor is archived.");
  }
}

async function dbDeadline(db: PoolConnection, input: string | null) {
  if (input === null) return { deadline: null, closed: false };
  const utc = new Date(input).toISOString().slice(0, 19).replace("T", " ");
  const [[row]] = await db.query<RowDataPacket[]>(
    `SELECT deadline, deadline < NOW() AS closed,
            CONVERT_TZ(deadline, @@session.time_zone, '+00:00') AS utc
     FROM (SELECT CONVERT_TZ(?, '+00:00', @@session.time_zone) AS deadline) d`,
    [utc],
  );
  if (row?.utc !== utc) throw new HttpError(400, "Enter a deadline that the database can store in its time zone.");
  return row as { deadline: string; closed: boolean };
}

coursesRouter.get("/", asyncHandler(async (req, res) => {
  const { universityId } = registrar(req);
  const { q, term, includeArchived, cursor, limit } = parse(ListQuery, req.query);
  const archived = includeArchived === "true";
  const [courses, terms] = await Promise.all([
    query<{ course_id: number }>(
      `SELECT ${courseColumns} ${scopedCourses}
         AND (? OR c.archived_at IS NULL) AND (? IS NULL OR c.term = ?)
         AND (? IS NULL OR c.course_id < ?)
         AND (INSTR(c.course_code, ?) > 0 OR INSTR(c.title, ?) > 0
              OR INSTR(CONCAT_WS(' ', i.first_name, i.last_name), ?) > 0)
       ORDER BY c.course_id DESC LIMIT ?`,
      [universityId, archived, term ?? null, term ?? null, cursor ?? null, cursor ?? null, q, q, q, limit + 1],
    ),
    query<{ term: string }>(
      `SELECT DISTINCT c.term ${scopedCourses} AND (? OR c.archived_at IS NULL)
       ORDER BY ${termOrder("c.term", "DESC")}, c.term`, [universityId, archived],
    ),
  ]);
  const page = courses.slice(0, limit);
  res.json({ courses: page, terms: terms.map(({ term }) => term), nextCursor: courses.length > limit ? page.at(-1)!.course_id : null });
}));

coursesRouter.get("/profiles", asyncHandler(async (req, res) => {
  const { universityId } = registrar(req);
  const { role, q } = parse(ProfileQuery, req.query);
  const { table, key } = profiles[role];
  const rows = await query(
    `SELECT p.${key} AS id, CONCAT_WS(' ', p.first_name, p.last_name) AS name, p.email
     FROM ${table} p WHERE p.university_id = ? AND p.archived_at IS NULL
       AND (INSTR(CONCAT_WS(' ', p.first_name, p.last_name), ?) > 0 OR INSTR(p.email, ?) > 0
            OR CAST(p.${key} AS CHAR) = ?)
     ORDER BY p.last_name, p.first_name, p.${key} LIMIT 101`,
    [universityId, q, q, q],
  );
  res.json({ profiles: rows.slice(0, 100), hasMore: rows.length > 100 });
}));

coursesRouter.get("/:courseId", asyncHandler(async (req, res) => {
  const { courseId } = parse(CourseParams, req.params);
  res.json({ course: await scopedCourse(registrar(req).universityId, courseId) });
}));

coursesRouter.post("/", asyncHandler(async (req, res) => {
  const body = parse(CourseCreate, req.body ?? {});
  const courseId = await courseWrite(req, async (db, { userId, universityId }) => {
    await lockProfile(db, "instructor", universityId, body.instructorId);
    const { deadline } = await dbDeadline(db, body.submissionDeadline);
    const [result] = await db.query<ResultSetHeader>(
      `INSERT INTO COURSE (instructor_id, course_code, title, credit_hours, term, section, submission_deadline)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [body.instructorId, body.courseCode, body.title, body.creditHours, body.term, body.section, deadline],
    );
    await audit(userId, "course_created", "COURSE", result.insertId, { universityId, courseId: result.insertId, instructorId: body.instructorId }, db);
    return result.insertId;
  });
  res.status(201).json({ courseId });
}));

coursesRouter.patch("/:courseId", asyncHandler(async (req, res) => {
  const { courseId } = parse(CourseParams, req.params);
  const body = parse(CoursePatch, req.body ?? {});
  await courseWrite(req, async (db, { userId, universityId }) => {
    const course = await scopedCourse(universityId, courseId, db);
    if (body.instructorId !== undefined && body.instructorId !== course.instructor_id) {
      await lockProfile(db, "instructor", universityId, body.instructorId);
    }
    const fields = Object.keys(body) as (keyof typeof columns)[];
    const assignments: string[] = [];
    const values: unknown[] = [];
    const changed: string[] = [];
    for (const field of fields) {
      const column = columns[field];
      let value = body[field];
      if (field === "submissionDeadline") {
        const input = body.submissionDeadline!;
        const utc = input === null ? null : new Date(input).toISOString().slice(0, 19).replace("T", " ");
        if (utc === course.submission_deadline) continue;
        const { deadline, closed } = await dbDeadline(db, input);
        if (course.has_final && !closed) throw new HttpError(409, "The deadline must be in the past once a final grade exists.");
        value = deadline;
      } else {
        if (value === course[column]) continue;
        if (course.has_final) throw new HttpError(409, "Course details cannot change after a final grade.");
        if (field === "instructorId" && course.has_enrollment)
          throw new HttpError(409, "The instructor cannot change after a student enrolls.");
      }
      assignments.push(`${column} = ?`);
      values.push(value);
      changed.push(field);
    }
    if (!changed.length) return;
    await db.query(`UPDATE COURSE SET ${assignments.join(", ")} WHERE course_id = ?`, [...values, courseId]);
    await audit(userId, "course_updated", "COURSE", courseId, { universityId, courseId, fields: changed, instructorId: body.instructorId }, db);
  });
  res.json({ ok: true });
}));

coursesRouter.post("/:courseId/archive", asyncHandler(async (req, res) => {
  const { courseId } = parse(CourseParams, req.params);
  const { reason } = parse(ReasonBody, req.body ?? {});
  await courseWrite(req, async (db, { userId, universityId }) => {
    const course = await scopedCourse(universityId, courseId, db);
    if (course.archived_at !== null) return;
    const [pending] = await db.query<RowDataPacket[]>(
      `SELECT e.student_id FROM ENROLLMENT e WHERE e.course_id = ? AND e.dropped_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM GRADE g WHERE g.student_id = e.student_id AND g.course_id = e.course_id)
       LIMIT 1`, [courseId],
    );
    if (pending.length) throw new HttpError(409, "Some students still need a final grade.");
    await db.query("UPDATE COURSE SET archived_at = NOW() WHERE course_id = ? AND archived_at IS NULL", [courseId]);
    await audit(userId, "course_archived", "COURSE", courseId, { universityId, courseId, reason }, db);
  });
  res.json({ ok: true });
}));

coursesRouter.get("/:courseId/enrollments", asyncHandler(async (req, res) => {
  const { courseId } = parse(CourseParams, req.params);
  const { universityId } = registrar(req);
  const course = await scopedCourse(universityId, courseId);
  const enrollments = await query(
    `SELECT s.student_id, s.first_name, s.last_name, s.netid,
            CONVERT_TZ(e.enrolled_at, @@session.time_zone, '+00:00') AS enrolled_at,
            CONVERT_TZ(e.dropped_at, @@session.time_zone, '+00:00') AS dropped_at,
            EXISTS (SELECT 1 FROM GRADE_DRAFT d WHERE d.student_id = e.student_id AND d.course_id = e.course_id) AS has_draft,
            EXISTS (SELECT 1 FROM GRADE g WHERE g.student_id = e.student_id AND g.course_id = e.course_id) AS has_final
     FROM ENROLLMENT e JOIN STUDENT s ON s.student_id = e.student_id
       JOIN COURSE c ON c.course_id = e.course_id JOIN INSTRUCTOR i ON i.instructor_id = c.instructor_id
     WHERE e.course_id = ? AND s.university_id = ? AND i.university_id = ?
     ORDER BY e.dropped_at IS NOT NULL, s.last_name, s.first_name, s.student_id`,
    [courseId, universityId, universityId],
  );
  res.json({ course, enrollments });
}));

async function lockEnrollment(db: PoolConnection, courseId: number, studentId: number) {
  const [[row]] = await db.query<RowDataPacket[]>(
    "SELECT dropped_at FROM ENROLLMENT WHERE student_id = ? AND course_id = ? FOR UPDATE", [studentId, courseId],
  );
  return row;
}

async function requireNoFinal(db: PoolConnection, courseId: number, studentId: number) {
  const [rows] = await db.query<RowDataPacket[]>(
    "SELECT grade_id FROM GRADE WHERE student_id = ? AND course_id = ? LIMIT 1 FOR SHARE", [studentId, courseId],
  );
  if (rows.length) throw new HttpError(409, "This student has a final grade.");
}

coursesRouter.post("/:courseId/enrollments", asyncHandler(async (req, res) => {
  const { courseId } = parse(CourseParams, req.params);
  const { studentId } = parse(EnrollBody, req.body ?? {});
  await courseWrite(req, async (db, { userId, universityId }) => {
    const course = await scopedCourse(universityId, courseId, db);
    await lockProfile(db, "student", universityId, studentId);
    if (!course.open) throw new HttpError(409, "This course is closed.");
    const enrollment = await lockEnrollment(db, courseId, studentId);
    if (enrollment?.dropped_at === null) throw new HttpError(409, "This student is already enrolled.");
    await requireNoFinal(db, courseId, studentId);
    if (enrollment) {
      await db.query(
        "UPDATE ENROLLMENT SET dropped_at = NULL, enrolled_at = NOW() WHERE student_id = ? AND course_id = ? AND dropped_at IS NOT NULL",
        [studentId, courseId],
      );
    } else {
      await db.query("INSERT INTO ENROLLMENT (student_id, course_id, enrolled_at) VALUES (?, ?, NOW())", [studentId, courseId]);
    }
    await audit(userId, enrollment ? "student_reenrolled" : "student_enrolled", "ENROLLMENT", courseId, { universityId, courseId, studentId }, db);
  });
  res.status(201).json({ ok: true });
}));

coursesRouter.post("/:courseId/enrollments/:studentId/drop", asyncHandler(async (req, res) => {
  const { courseId, studentId } = parse(DropParams, req.params);
  const { reason } = parse(ReasonBody, req.body ?? {});
  await courseWrite(req, async (db, { userId, universityId }) => {
    const course = await scopedCourse(universityId, courseId, db);
    await lockProfile(db, "student", universityId, studentId, false);
    const enrollment = await lockEnrollment(db, courseId, studentId);
    if (!enrollment) throw new HttpError(404, "Enrollment not found.");
    if (enrollment.dropped_at !== null) return;
    await requireNoFinal(db, courseId, studentId);
    if (!course.open) throw new HttpError(409, "This course is closed.");
    const [cleared] = await db.query<ResultSetHeader>(
      "DELETE FROM GRADE_DRAFT WHERE student_id = ? AND course_id = ?", [studentId, courseId],
    );
    await db.query(
      "UPDATE ENROLLMENT SET dropped_at = NOW() WHERE student_id = ? AND course_id = ? AND dropped_at IS NULL", [studentId, courseId],
    );
    await audit(userId, "student_dropped", "ENROLLMENT", courseId,
      { universityId, courseId, studentId, reason, draftCleared: cleared.affectedRows > 0 }, db);
  });
  res.json({ ok: true });
}));
