// Student screens 2-5 (Khalid). The student id always comes from the session,
// so a student can only ever see their own records.
import { Router } from "express";
import { requireRole } from "../auth.js";
import { query } from "../db.js";
import { asyncHandler } from "../http.js";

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
       ORDER BY c.term, c.course_code`,
      [studentId],
    );
    res.json({ transcript: rows });
  }),
);

// TODO (Khalid): screen 3 grade history, screen 4 create proof, screen 5 my proofs
// (list, revoke). Queries are in sql/04_queries/khalid.sql.
