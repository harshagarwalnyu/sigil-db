import { Router, type Request } from "express";
import type { RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { callWorkflow, query, termOrder, withActor, withLock } from "../db.js";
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
const DropBody = ReasonBody.extend({
  enrolledAt: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/).refine(
    (value) => z.iso.datetime().safeParse(value.replace(" ", "T") + "Z").success,
    "Use the enrollment timestamp from the roster.",
  ),
});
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

const profiles = {
  student: { table: "STUDENT", key: "student_id" },
  instructor: { table: "INSTRUCTOR", key: "instructor_id" },
} as const;

const scopedCourses = "FROM COURSE c JOIN INSTRUCTOR i ON i.instructor_id = c.instructor_id WHERE i.university_id = ?";
const courseColumns = `c.course_id, c.instructor_id, c.course_code, c.title, c.credit_hours, c.term, c.section,
  c.submission_deadline,
  c.archived_at,
  CONCAT_WS(' ', i.first_name, i.last_name) AS instructor,
  (c.archived_at IS NULL AND (c.submission_deadline IS NULL OR UTC_TIMESTAMP() <= c.submission_deadline)) AS open,
  EXISTS (SELECT 1 FROM GRADE g WHERE g.course_id = c.course_id) AS has_final,
  EXISTS (SELECT 1 FROM ENROLLMENT e WHERE e.course_id = c.course_id) AS has_enrollment`;

function registrar(req: Request) {
  const { userId, universityId } = req.session.user!;
  if (universityId === null) throw new HttpError(403, "Your account has no university.");
  return { userId, universityId };
}

async function courseWrite(req: Request, sql: string, args: unknown[]) {
  const { userId } = registrar(req);
  return withActor(userId, (db) =>
    withLock(db, "sigil-ids:grade", () => callWorkflow(db, sql, [userId, ...args])));
}

async function scopedCourse(universityId: number, courseId: number) {
  const [course] = await query<RowDataPacket>(
    `SELECT ${courseColumns} ${scopedCourses} AND c.course_id = ?`,
    [universityId, courseId],
  );
  if (!course) throw new HttpError(404, "Course not found.");
  return course;
}

function utcDeadline(input: string | null | undefined) {
  return input == null ? null : new Date(input).toISOString().slice(0, 19).replace("T", " ");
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
     FROM ${table} p WHERE p.university_id = ?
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
  const [rows] = await courseWrite(req, "CALL registrar_create_course(?, ?, ?, ?, ?, ?, ?, ?)", [
    body.instructorId, body.courseCode, body.title, body.creditHours, body.term, body.section,
    utcDeadline(body.submissionDeadline),
  ]);
  res.status(201).json({ courseId: rows![0]!.courseId });
}));

coursesRouter.patch("/:courseId", asyncHandler(async (req, res) => {
  const { courseId } = parse(CourseParams, req.params);
  const body = parse(CoursePatch, req.body ?? {});
  await courseWrite(req, "CALL registrar_edit_course(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
    courseId, body.instructorId ?? null, body.courseCode ?? null, body.title ?? null, body.creditHours ?? null,
    body.term ?? null, body.section ?? null, body.submissionDeadline !== undefined, utcDeadline(body.submissionDeadline),
  ]);
  res.json({ ok: true });
}));

coursesRouter.post("/:courseId/archive", asyncHandler(async (req, res) => {
  const { courseId } = parse(CourseParams, req.params);
  const { reason } = parse(ReasonBody, req.body ?? {});
  await courseWrite(req, "CALL registrar_archive_course(?, ?, ?)", [courseId, reason]);
  res.json({ ok: true });
}));

coursesRouter.get("/:courseId/enrollments", asyncHandler(async (req, res) => {
  const { courseId } = parse(CourseParams, req.params);
  const { universityId } = registrar(req);
  const course = await scopedCourse(universityId, courseId);
  const enrollments = await query(
    `SELECT s.student_id, s.first_name, s.last_name, s.netid,
            DATE_FORMAT(e.enrolled_at, '%Y-%m-%d %H:%i:%s.%f') AS enrolled_at,
            e.dropped_at,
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

coursesRouter.post("/:courseId/enrollments", asyncHandler(async (req, res) => {
  const { courseId } = parse(CourseParams, req.params);
  const { studentId } = parse(EnrollBody, req.body ?? {});
  await courseWrite(req, "CALL registrar_write_enrollment(?, ?, ?, FALSE, NULL, NULL)", [courseId, studentId]);
  res.status(201).json({ ok: true });
}));

coursesRouter.post("/:courseId/enrollments/:studentId/drop", asyncHandler(async (req, res) => {
  const { courseId, studentId } = parse(DropParams, req.params);
  const { reason, enrolledAt } = parse(DropBody, req.body ?? {});
  await courseWrite(req, "CALL registrar_write_enrollment(?, ?, ?, TRUE, ?, ?)", [courseId, studentId, enrolledAt, reason]);
  res.json({ ok: true });
}));
