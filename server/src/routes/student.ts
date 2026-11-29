// Student screens 2-5 (Khalid). The student id always comes from the session,
// so a student can only ever see their own records.
import { Router } from "express";
import { requireRole } from "../auth.js";
import { query, termOrder } from "../db.js";
import { z } from "zod";
import { asyncHandler, parse } from "../http.js";

export const studentRouter = Router();
studentRouter.use(requireRole("student"));

// Screen 2: transcript (current version of each grade, plus courses still in progress).
studentRouter.get(
  "/transcript",
  asyncHandler(async (req, res) => {
    const studentId = req.session.user!.studentId;
    const rows = await query(
      `SELECT c.course_id, c.course_code, c.title, c.credit_hours, c.term,
              g.grade_id, g.letter_grade,
              CASE WHEN g.grade_id IS NULL THEN 'In progress'
                   WHEN g.checkpoint_id IS NULL THEN 'Awaiting publication'
                   ELSE 'Sealed' END AS grade_status,
              g.supersedes_grade_id IS NOT NULL AS corrected
       FROM ENROLLMENT e
       JOIN COURSE_CONTEXT c ON c.course_id = e.course_id
       LEFT JOIN GRADE g ON g.student_id = e.student_id AND g.course_id = e.course_id
         AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)
       WHERE e.student_id = ?
       ORDER BY ${termOrder("c.term")}, c.course_code`,
      [studentId],
    );
    res.json({ transcript: rows });
  }),
);

// Notifications about the student's grades (filled by database triggers when a grade
// is published or corrected). Newest first.
studentRouter.get(
  "/notifications",
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT n.notification_id, n.kind, c.course_code, c.title, n.created_at, n.read_at
       FROM NOTIFICATION n
       JOIN GRADE g ON g.grade_id = n.grade_id
       JOIN COURSE c ON c.course_id = g.course_id
       WHERE n.student_id = ?
       ORDER BY n.created_at DESC, n.notification_id DESC
       LIMIT 50`,
      [req.session.user!.studentId],
    );
    res.json({ notifications: rows });
  }),
);

const MarkRead = z.object({ ids: z.array(z.number().int().positive()).min(1, "list at least one id, or leave ids out to mark all").max(100).optional() }).strict();

// Marks the student's notifications as read (all of them, or just the given ids).
studentRouter.post(
  "/notifications/read",
  asyncHandler(async (req, res) => {
    const { ids } = parse(MarkRead, req.body ?? {});
    await query(
      `UPDATE NOTIFICATION SET read_at = NOW()
       WHERE student_id = ? AND read_at IS NULL AND (? IS NULL OR notification_id IN (?))`,
      [req.session.user!.studentId, ids ? 1 : null, ids ?? [0]],
    );
    res.json({ ok: true });
  }),
);

// Who opened the student's share links, and what they saw. Newest first.
studentRouter.get(
  "/proof-views",
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT pv.proof_id, v.organization_name AS organization, pv.viewed_at, pv.outcome
       FROM PROOF_VIEW pv
       JOIN DISCLOSURE_PROOF dp ON dp.proof_id = pv.proof_id
       JOIN VERIFIER v ON v.verifier_id = dp.verifier_id
       WHERE dp.student_id = ?
       ORDER BY pv.viewed_at DESC, pv.view_id DESC
       LIMIT 50`,
      [req.session.user!.studentId],
    );
    res.json({ views: rows });
  }),
);

// TODO (Khalid): screen 3 grade history, screen 4 create proof, screen 5 my proofs
// (list, revoke). Queries are in sql/04_queries/khalid.sql.
