// Registrar screens 9-12 (Mohammad). Scoped to the registrar's own university.
import { Router } from "express";
import { requireRole } from "../auth.js";
import { query, termOrder } from "../db.js";
import { asyncHandler } from "../http.js";

export const registrarRouter = Router();
registrarRouter.use(requireRole("registrar"));

// Screen 9: dashboard. Unpublished grades per term and pending correction requests.
registrarRouter.get(
  "/overview",
  asyncHandler(async (req, res) => {
    const universityId = req.session.user!.universityId;
    const [terms, pending] = await Promise.all([
      query(
        `SELECT c.term,
                SUM(g.checkpoint_id IS NULL) AS unpublished,
                SUM(g.checkpoint_id IS NOT NULL) AS sealed
         FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
         WHERE c.university_id = ?
         GROUP BY c.term ORDER BY ${termOrder("c.term", "DESC")}`,
        [universityId],
      ),
      query<{ pending: number }>(
        `SELECT COUNT(*) AS pending
         FROM CORRECTION_REQUEST r
         JOIN GRADE g ON g.grade_id = r.grade_id
         JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
         WHERE c.university_id = ? AND r.status = 'pending'`,
        [universityId],
      ),
    ]);
    res.json({ terms, pendingCorrections: Number(pending[0]?.pending ?? 0) });
  }),
);

// TODO (Mohammad): screen 10 correction approvals (CALL review_correction),
// screen 11 publish checkpoint (CALL publish_checkpoint), screen 12 audit ledger
// with search/sort + CSV export. Queries are in sql/04_queries/mohammad.sql.
