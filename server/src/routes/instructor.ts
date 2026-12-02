// Instructor screens 6-8 (Pratyush). The instructor id comes from the session.
import { Router } from "express";
import { requireRole } from "../auth.js";
import { nextIds, query, termOrder, withActor, withLock } from "../db.js";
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
              CONVERT_TZ(c.submission_deadline, @@session.time_zone, '+00:00') AS submission_deadline,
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

// The course, if this instructor teaches it, with whether grades can still be submitted.
async function ownCourse(instructorId: number | null, courseId: number) {
  const [course] = await query<{
    course_id: number;
    course_code: string;
    title: string;
    term: string;
    section: string;
    submission_deadline: string | null;
    archived: number;
    open: number;
    seconds_left: number | null;
  }>(
    `SELECT course_id, course_code, title, term, section,
            CONVERT_TZ(submission_deadline, @@session.time_zone, '+00:00') AS submission_deadline,
            archived_at IS NOT NULL AS archived,
            (archived_at IS NULL AND (submission_deadline IS NULL OR NOW() <= submission_deadline)) AS open,
            CASE WHEN archived_at IS NULL THEN TIMESTAMPDIFF(SECOND, NOW(), submission_deadline) ELSE -1 END AS seconds_left
     FROM COURSE WHERE course_id = ? AND instructor_id = ?`,
    [courseId, instructorId],
  );
  if (!course) throw new HttpError(404, "You do not teach this course");
  return course;
}

// Screen 7: the roster with saved drafts and submitted grades.
instructorRouter.get(
  "/courses/:courseId/roster",
  asyncHandler(async (req, res) => {
    const { courseId } = parse(CourseParams, req.params);
    const course = await ownCourse(req.session.user!.instructorId, courseId);
    const roster = await query(
      `SELECT s.student_id, s.netid, s.first_name, s.last_name,
              d.letter_grade AS draft_grade, d.saved_at, g.letter_grade AS submitted_grade,
              CASE WHEN g.grade_id IS NOT NULL THEN 'Submitted'
                   WHEN d.student_id IS NOT NULL THEN 'Draft' ELSE 'Missing' END AS entry_state
       FROM ENROLLMENT e JOIN STUDENT s ON s.student_id = e.student_id
       LEFT JOIN GRADE_DRAFT d ON d.student_id = e.student_id AND d.course_id = e.course_id
       LEFT JOIN GRADE g ON g.student_id = e.student_id AND g.course_id = e.course_id
         AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)
       WHERE e.course_id = ? AND e.dropped_at IS NULL
       ORDER BY s.last_name, s.first_name, s.student_id`,
      [courseId],
    );
    res.json({ course: { ...course, open: Boolean(course.open) }, roster });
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
    const course = await ownCourse(req.session.user!.instructorId, courseId);
    if (!course.open) throw new HttpError(400, "This course is closed");
    // Submitting holds the grade lock, so drafts wait for it and then see its grades.
    await withActor(req.session.user!.userId, (db) => withLock(db, "sigil-ids:grade", async () => {
      await db.query("START TRANSACTION");
      try {
        // The deadline may have passed while waiting for the lock.
        const [[open]] = (await db.query(
          `SELECT (archived_at IS NULL AND (submission_deadline IS NULL OR NOW() <= submission_deadline)) AS ok
           FROM COURSE WHERE course_id = ? AND instructor_id = ? FOR UPDATE`,
          [courseId, req.session.user!.instructorId],
        )) as unknown as [{ ok: number }[]];
        if (!open) throw new HttpError(404, "You do not teach this course");
        if (!open.ok) throw new HttpError(400, "This course is closed");
        for (const g of grades) {
          if (g.letter_grade === null) {
            const [clearable] = (await db.query(
              `SELECT 1 FROM ENROLLMENT e WHERE e.student_id = ? AND e.course_id = ?
                 AND e.dropped_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM GRADE x WHERE x.student_id = e.student_id AND x.course_id = e.course_id)`,
              [g.student_id, courseId],
            )) as unknown as [unknown[]];
            if (clearable.length === 0)
              throw new HttpError(409, "A student in this list has a final grade already, or is not enrolled. Reload the roster.");
            await db.query("DELETE FROM GRADE_DRAFT WHERE student_id = ? AND course_id = ?", [g.student_id, courseId]);
          } else {
            const [saved] = await db.query(
              `INSERT INTO GRADE_DRAFT (student_id, course_id, letter_grade, saved_at)
               SELECT e.student_id, e.course_id, ?, NOW() FROM ENROLLMENT e
               WHERE e.student_id = ? AND e.course_id = ?
                 AND e.dropped_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM GRADE x WHERE x.student_id = e.student_id AND x.course_id = e.course_id)
               ON DUPLICATE KEY UPDATE letter_grade = VALUES(letter_grade), saved_at = NOW()`,
              [g.letter_grade, g.student_id, courseId],
            );
            if ((saved as { affectedRows: number }).affectedRows === 0)
              throw new HttpError(409, "A student in this list has a final grade already, or is not enrolled. Reload the roster.");
          }
        }
        await db.query("COMMIT");
      } catch (err) {
        await db.query("ROLLBACK");
        throw err;
      }
    }));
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

// Screen 7: submit final grades, all or nothing. With nothing graded yet, the whole roster
// goes through submit_course_grades. Otherwise the remaining students are inserted in one
// transaction here, with the same rules as submit_original_grade (owner, enrolled, before
// the deadline; the hash is computed in SQL and re-checked by the grade_hash_check trigger).
// submit_original_grade itself commits per student, so it can't be used for a batch.
// Grade ids are assigned under a lock, since each grade's hash includes its id.
instructorRouter.post(
  "/courses/:courseId/submit",
  asyncHandler(async (req, res) => {
    const { courseId } = parse(CourseParams, req.params);
    const { grades } = parse(SubmitBody, req.body ?? {});
    const instructorId = req.session.user!.instructorId;
    await ownCourse(instructorId, courseId);
    if (new Set(grades.map((g) => g.student_id)).size !== grades.length)
      throw new HttpError(400, "Each student can be in the list only one time");
    const studentIds = grades.map((g) => g.student_id);
    await withActor(req.session.user!.userId, (db) =>
      withLock(db, "sigil-ids:grade", async () => {
        const [courses] = await db.query(
          `SELECT (archived_at IS NULL AND (submission_deadline IS NULL OR NOW() <= submission_deadline)) AS open
           FROM COURSE WHERE course_id = ? AND instructor_id = ?`,
          [courseId, instructorId],
        ) as unknown as [{ open: number }[]];
        if (!courses.length) throw new HttpError(404, "You do not teach this course");
        if (!courses[0]!.open) throw new HttpError(400, "This course is closed");
        const [already] = (await db.query("SELECT DISTINCT student_id FROM GRADE WHERE course_id = ? AND student_id IN (?)", [
          courseId,
          studentIds,
        ])) as unknown as [unknown[]];
        if (already.length > 0) throw new HttpError(409, "Some of these students have a final grade already. Reload the roster.");
        const [[counts]] = (await db.query(
          `SELECT (SELECT COUNT(*) FROM ENROLLMENT WHERE course_id = ? AND dropped_at IS NULL) AS enrolled,
                  (SELECT COUNT(DISTINCT student_id) FROM GRADE WHERE course_id = ?) AS graded`,
          [courseId, courseId],
        )) as unknown as [{ enrolled: number; graded: number }[]];
        const ids = await nextIds(db, "GRADE", grades.length);
        if (Number(counts!.graded) === 0 && grades.length === Number(counts!.enrolled)) {
          const batch = grades.map((g, i) => ({ grade_id: ids[i], student_id: g.student_id, letter_grade: g.letter_grade }));
          await db.query("CALL submit_course_grades(?, ?, ?)", [instructorId, courseId, JSON.stringify(batch)]);
          return;
        }
        await db.query("START TRANSACTION");
        try {
          const [[open]] = (await db.query(
            `SELECT 1 AS ok FROM COURSE WHERE course_id = ? AND instructor_id = ?
               AND archived_at IS NULL
               AND (submission_deadline IS NULL OR NOW() <= submission_deadline) FOR UPDATE`,
            [courseId, instructorId],
          )) as unknown as [{ ok: number }[]];
          if (!open) throw new HttpError(400, "This course is closed");
          for (const [i, g] of grades.entries()) {
            await db.query("SET @sigil_salt = HEX(RANDOM_BYTES(32))");
            const [added] = await db.query(
              `INSERT INTO GRADE (grade_id, student_id, course_id, letter_grade, salt, leaf_hash)
               SELECT ?, e.student_id, e.course_id, ?, @sigil_salt,
                      SHA2(CONCAT_WS('|', ?, e.student_id, e.course_id, ?, @sigil_salt), 256)
               FROM ENROLLMENT e WHERE e.student_id = ? AND e.course_id = ? AND e.dropped_at IS NULL`,
              [ids[i], g.letter_grade, ids[i], g.letter_grade, g.student_id, courseId],
            );
            if ((added as { affectedRows: number }).affectedRows !== 1)
              throw new HttpError(400, "A student in this list is not enrolled in the course. Reload the roster.");
          }
          await db.query("DELETE FROM GRADE_DRAFT WHERE course_id = ? AND student_id IN (?)", [courseId, studentIds]);
          await db.query("COMMIT");
        } catch (err) {
          await db.query("ROLLBACK");
          throw err;
        }
      }),
    );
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
