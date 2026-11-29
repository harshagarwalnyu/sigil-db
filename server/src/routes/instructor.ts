// Instructor screens 6-8 (Pratyush). The instructor id comes from the session.
import { Router } from "express";
import { requireRole } from "../auth.js";
import { query, termOrder } from "../db.js";
import { asyncHandler } from "../http.js";

export const instructorRouter = Router();
instructorRouter.use(requireRole("instructor"));

// Screen 6: the instructor's courses with grading progress.
instructorRouter.get(
  "/courses",
  asyncHandler(async (req, res) => {
    const instructorId = req.session.user!.instructorId;
    const rows = await query(
      `SELECT c.course_id, c.course_code, c.title, c.term, c.section, c.submission_deadline,
              (SELECT COUNT(*) FROM ENROLLMENT e WHERE e.course_id = c.course_id) AS enrolled,
              (SELECT COUNT(DISTINCT g.student_id) FROM GRADE g WHERE g.course_id = c.course_id) AS graded
       FROM COURSE c
       WHERE c.instructor_id = ?
       ORDER BY ${termOrder("c.term", "DESC")}, c.course_code`,
      [instructorId],
    );
    res.json({ courses: rows });
  }),
);

// TODO (Pratyush): screen 7 grade entry (CALL submit_course_grades / submit_original_grade),
// screen 8 correction request. Queries are in sql/04_queries/pratyush.sql.
