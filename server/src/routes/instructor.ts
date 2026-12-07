// Instructor screens 6-8 (Pratyush). The instructor id comes from the session.
import { Router } from "express";
import { requireRole } from "../auth.js";
import { callWorkflow, nextIds, query, termOrder, withActor, withLock } from "../db.js";
import { z } from "zod";
import { asyncHandler, HttpError, parse } from "../http.js";

export const instructorRouter = Router();
instructorRouter.use(requireRole("instructor"));

// Screen 6: the instructor's courses with grading progress.
instructorRouter.get(
  "/courses",
  asyncHandler(async (req, res) => {
    const instructorId = req.session.user!.instructorId;
    const rows = await query(
      `SELECT c.course_id, c.course_code, c.title, c.term, c.section,
              c.submission_deadline,
              c.archived_at IS NOT NULL AS archived,
              (SELECT COUNT(*) FROM ENROLLMENT e WHERE e.course_id = c.course_id AND e.dropped_at IS NULL) AS enrolled,
              (SELECT COUNT(DISTINCT g.student_id) FROM GRADE g WHERE g.course_id = c.course_id) AS graded
       FROM COURSE c
       WHERE c.instructor_id = ?
       ORDER BY ${termOrder("c.term", "DESC")}, c.course_code`,
      [instructorId],
    );
    res.json({ courses: rows });
  }),
);

const LETTERS = ["A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "F"] as const;
const Letter = z.enum(LETTERS, { message: "must be a letter grade (A to F)" });
const CourseParams = z.object({ courseId: z.coerce.number().int().positive() });

// Course ownership and roster rows come from the same statement, including empty courses.
type InstructorCourse = {
  course_id: number;
  course_code: string;
  title: string;
  term: string;
  section: string;
  submission_deadline: string | null;
  archived: number;
  open: number;
  seconds_left: number | null;
};
type RosterEntry = {
  student_id: number | null;
  netid: string | null;
  first_name: string | null;
  last_name: string | null;
  draft_grade: string | null;
  saved_at: string | null;
  submitted_grade: string | null;
  entry_state: string;
};

instructorRouter.get(
  "/courses/:courseId/roster",
  asyncHandler(async (req, res) => {
    const { courseId } = parse(CourseParams, req.params);
    const rows = await query<InstructorCourse & RosterEntry>(
      `SELECT c.course_id, c.course_code, c.title, c.term, c.section, c.submission_deadline,
              c.archived_at IS NOT NULL AS archived,
              (c.archived_at IS NULL AND (c.submission_deadline IS NULL OR UTC_TIMESTAMP() <= c.submission_deadline)) AS open,
              CASE WHEN c.archived_at IS NULL THEN TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), c.submission_deadline) ELSE -1 END AS seconds_left,
              s.student_id, s.netid, s.first_name, s.last_name,
              d.letter_grade AS draft_grade, d.saved_at, g.letter_grade AS submitted_grade,
              CASE WHEN g.grade_id IS NOT NULL THEN 'Submitted'
                   WHEN d.student_id IS NOT NULL THEN 'Draft' ELSE 'Missing' END AS entry_state
       FROM COURSE c
       LEFT JOIN ENROLLMENT e ON e.course_id=c.course_id AND e.dropped_at IS NULL
       LEFT JOIN STUDENT s ON s.student_id=e.student_id
       LEFT JOIN GRADE_DRAFT d ON d.student_id=e.student_id AND d.course_id=e.course_id
       LEFT JOIN GRADE g ON g.student_id=e.student_id AND g.course_id=e.course_id
         AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id=g.grade_id)
       WHERE c.course_id=? AND c.instructor_id=?
       ORDER BY s.last_name, s.first_name, s.student_id`,
      [courseId, req.session.user!.instructorId],
    );
    if (!rows[0]) throw new HttpError(404, "You do not teach this course");
    const { course_id, course_code, title, term, section, submission_deadline, archived, open, seconds_left } = rows[0];
    const roster = rows.filter((row) => row.student_id !== null)
      .map(({ student_id, netid, first_name, last_name, draft_grade, saved_at, submitted_grade, entry_state }) =>
        ({ student_id, netid, first_name, last_name, draft_grade, saved_at, submitted_grade, entry_state }));
    res.json({ course: { course_id, course_code, title, term, section, submission_deadline, archived, open: Boolean(open), seconds_left }, roster });
  }),
);

const RosterBody = z
  .object({
    grades: z
      .array(z.object({ student_id: z.number().int().positive(), letter_grade: Letter.nullable() }).strict())
      .min(1)
      .max(500),
  })
  .strict();

// Screen 7: save drafts (null clears one). Only for enrolled students without a final grade.
instructorRouter.put(
  "/courses/:courseId/drafts",
  asyncHandler(async (req, res) => {
    const { courseId } = parse(CourseParams, req.params);
    const { grades } = parse(RosterBody, req.body ?? {});
    const { userId, instructorId } = req.session.user!;
    await withActor(userId, (db) => withLock(db, "sigil-ids:grade", () =>
      callWorkflow(db, "CALL save_course_drafts(?, ?, ?)", [instructorId, courseId, JSON.stringify(grades)])));
    res.json({ ok: true });
  }),
);

const SubmitBody = z
  .object({
    grades: z
      .array(z.object({ student_id: z.number().int().positive(), letter_grade: Letter }).strict())
      .min(1, "Enter at least one grade")
      .max(500),
  })
  .strict();

// Screen 7: validate and submit the selected grades atomically under the course row lock.
instructorRouter.post(
  "/courses/:courseId/submit",
  asyncHandler(async (req, res) => {
    const { courseId } = parse(CourseParams, req.params);
    const { grades } = parse(SubmitBody, req.body ?? {});
    const { userId, instructorId } = req.session.user!;
    if (new Set(grades.map((g) => g.student_id)).size !== grades.length)
      throw new HttpError(400, "Each student can be in the list only one time");
    await withActor(userId, (db) => withLock(db, "sigil-ids:grade", async () => {
      const ids = await nextIds(db, "GRADE", grades.length);
      const batch = grades.map((grade, i) => ({ ...grade, grade_id: ids[i] }));
      await callWorkflow(db, "CALL submit_selected_grades(?, ?, ?)", [instructorId, courseId, JSON.stringify(batch)]);
    }));
    res.json({ ok: true, submitted: grades.length });
  }),
);

// Screen 8: the instructor's current sealed grades (what a correction can target) and
// their request history.
instructorRouter.get(
  "/corrections",
  asyncHandler(async (req, res) => {
    const instructorId = req.session.user!.instructorId;
    const [grades, requests] = await Promise.all([
      query(
        `SELECT g.grade_id, s.first_name, s.last_name, s.netid, c.course_code, c.title, c.term, g.letter_grade,
                EXISTS (SELECT 1 FROM CORRECTION_REQUEST r WHERE r.grade_id = g.grade_id AND r.status = 'pending') AS has_pending
         FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id JOIN STUDENT s ON s.student_id = g.student_id
         WHERE c.instructor_id = ? AND g.checkpoint_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)
         ORDER BY ${termOrder("c.term", "DESC")}, c.course_code, s.last_name, s.first_name`,
        [instructorId],
      ),
      query(
        `SELECT r.request_id, r.status, r.proposed_letter_grade, r.change_reason, r.requested_at, r.reviewed_at,
                r.reviewer_comment, g.letter_grade AS original_letter, c.course_code, c.term,
                CONCAT(s.first_name, ' ', s.last_name) AS student
         FROM CORRECTION_REQUEST r JOIN GRADE g ON g.grade_id = r.grade_id
         JOIN COURSE_CONTEXT c ON c.course_id = g.course_id JOIN STUDENT s ON s.student_id = g.student_id
         WHERE r.instructor_id = ? AND (r.status IN ('draft', 'pending') OR r.request_id IN (
           SELECT request_id FROM (SELECT request_id FROM CORRECTION_REQUEST WHERE instructor_id = ?
             AND status NOT IN ('draft', 'pending') ORDER BY requested_at DESC, request_id DESC LIMIT 100) recent))
         ORDER BY r.requested_at DESC, r.request_id DESC`,
        [instructorId, instructorId],
      ),
    ]);
    // Open requests are always listed; only the decided history is capped at 100.
    res.json({ grades, requests });
  }),
);

const CorrectionBody = z
  .object({
    grade_id: z.number().int().positive(),
    proposed_letter_grade: Letter,
    change_reason: z.string().trim().min(5, "Give the reason for the change in a few words").max(500),
    evidence_uri: z.string().trim().max(500).optional(),
  })
  .strict();

// Screen 8: ask the registrar to correct a sealed grade. The trigger checks that the
// grade is this instructor's current sealed grade.
instructorRouter.post(
  "/corrections",
  asyncHandler(async (req, res) => {
    const body = parse(CorrectionBody, req.body ?? {});
    const instructorId = req.session.user!.instructorId;
    // The lock per grade means two requests for the same grade can't both pass the pending check.
    const [result] = await withActor(req.session.user!.userId, (db) =>
      withLock(db, `sigil-correction:${body.grade_id}`, async () => {
        const [[current]] = (await db.query(
          `SELECT g.letter_grade,
                  EXISTS (SELECT 1 FROM CORRECTION_REQUEST r WHERE r.grade_id = g.grade_id AND r.status = 'pending') AS pending
           FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
           WHERE g.grade_id = ? AND c.instructor_id = ? AND g.checkpoint_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)`,
          [body.grade_id, instructorId],
        )) as unknown as [{ letter_grade: string; pending: number }[]];
        if (!current) throw new HttpError(404, "That is not one of your current sealed grades");
        if (current.letter_grade === body.proposed_letter_grade) throw new HttpError(400, "The new grade is the same as the current grade");
        if (current.pending) throw new HttpError(409, "This grade has a pending correction request already");
        return db.query(
          `INSERT INTO CORRECTION_REQUEST (grade_id, instructor_id, proposed_letter_grade, change_reason, evidence_uri, status, requested_at)
           VALUES (?, ?, ?, ?, ?, 'pending', NOW())`,
          [body.grade_id, instructorId, body.proposed_letter_grade, body.change_reason, body.evidence_uri || null],
        );
      }),
    );
    res.status(201).json({ request_id: (result as { insertId: number }).insertId });
  }),
);
