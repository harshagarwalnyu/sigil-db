// Registrar screens 9-12 (Mohammad). Scoped to the registrar's own university.
import { Router } from "express";
import { requireRole } from "../auth.js";
import { z } from "zod";
import { nextIds, pool, query, termOrder, withActor, withLock } from "../db.js";
import { checkpointRecovery, publishCheckpoint } from "../publish.js";
import { clearRegistryCache } from "./public.js";
import { asyncHandler, parse } from "../http.js";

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

// Screen 10: pending correction requests for this university, plus recent decisions.
registrarRouter.get(
  "/corrections",
  asyncHandler(async (req, res) => {
    const universityId = req.session.user!.universityId;
    const base = `FROM CORRECTION_REQUEST r JOIN GRADE g ON g.grade_id = r.grade_id
       JOIN COURSE_CONTEXT c ON c.course_id = g.course_id JOIN STUDENT s ON s.student_id = g.student_id
       JOIN INSTRUCTOR i ON i.instructor_id = r.instructor_id
       WHERE c.university_id = ?`;
    const cols = `r.request_id, r.status, r.requested_at, r.reviewed_at, r.reviewer_comment, r.proposed_letter_grade,
       r.change_reason, r.evidence_uri, g.grade_id, g.letter_grade AS current_letter, c.course_code, c.title, c.term,
       CONCAT(s.first_name, ' ', s.last_name) AS student, CONCAT_WS(' ', i.first_name, i.last_name) AS instructor`;
    // Both lists from one snapshot, so a request decided between the reads isn't in both (or neither).
    const conn = await pool.getConnection();
    try {
      await conn.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      const [pending] = await conn.execute(`SELECT ${cols} ${base} AND r.status = 'pending' ORDER BY r.requested_at, r.request_id`, [universityId]);
      const [decided] = await conn.execute(
        `SELECT ${cols} ${base} AND r.status IN ('approved', 'rejected') ORDER BY r.reviewed_at DESC, r.request_id DESC LIMIT 20`,
        [universityId],
      );
      await conn.query("COMMIT");
      res.json({ pending, decided });
    } catch (err) {
      await conn.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      conn.release();
    }
  }),
);

const RequestParams = z.object({ requestId: z.coerce.number().int().positive() });
const Decision = z
  .object({ approve: z.boolean(), comment: z.string().trim().max(500).optional() })
  .strict()
  .refine((d) => d.approve || (d.comment && d.comment.length > 0), {
    message: "Give the reason for the rejection",
    path: ["comment"],
  });

// Screen 10: approve (adds the corrected grade, unpublished until the next checkpoint)
// or reject (needs a comment). review_correction does both in one transaction.
registrarRouter.post(
  "/corrections/:requestId",
  asyncHandler(async (req, res) => {
    const { requestId } = parse(RequestParams, req.params);
    const { approve, comment } = parse(Decision, req.body ?? {});
    await withActor(req.session.user!.userId, (db) =>
      withLock(db, "sigil-ids:grade", async () => {
        const [newId] = approve ? await nextIds(db, "GRADE") : [null];
        await db.execute("CALL review_correction(?, ?, ?, ?, ?)", [
          requestId,
          req.session.user!.universityId,
          approve,
          comment || null,
          newId,
        ]);
      }),
    );
    res.json({ ok: true });
  }),
);

// Screen 11: terms with grades waiting to be sealed, and each term's latest checkpoint.
registrarRouter.get(
  "/publish",
  asyncHandler(async (req, res) => {
    const universityId = req.session.user!.universityId;
    const terms = await query(
      `SELECT c.term,
              SUM(g.checkpoint_id IS NULL) AS unpublished,
              SUM(g.checkpoint_id IS NOT NULL) AS sealed,
              (SELECT MAX(version_no) FROM MERKLE_CHECKPOINT m WHERE m.university_id = ? AND m.term = c.term) AS latest_version,
              (SELECT MAX(published_at) FROM MERKLE_CHECKPOINT m WHERE m.university_id = ? AND m.term = c.term) AS last_published
       FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
       WHERE c.university_id = ?
       GROUP BY c.term
       ORDER BY ${termOrder("c.term", "DESC")}`,
      [universityId, universityId, universityId],
    );
    res.json({ terms });
  }),
);

const PublishBody = z
  .object({ term: z.string().trim().min(1).max(50), expected_count: z.number().int().positive(), expected_version: z.number().int().positive() })
  .strict();

// Screen 11: compute, sign and publish the term's next checkpoint.
registrarRouter.post(
  "/publish",
  asyncHandler(async (req, res) => {
    const { term, expected_count, expected_version } = parse(PublishBody, req.body ?? {});
    const fields = await publishCheckpoint(req.session.user!.userId, req.session.user!.universityId!, term, expected_count, expected_version);
    clearRegistryCache();
    res.status(201).json(fields);
  }),
);

const RecoveryId = z.coerce.number().int().positive().max(2147483647);
const RecoveryBody = z.object({
  root_hash: z.string().regex(/^[0-9a-f]{64}$/i).transform((hash) => hash.toLowerCase()),
  leaf_count: z.number().int().positive(),
}).strict();

registrarRouter.get("/publish/:checkpointId/recovery", asyncHandler(async (req, res) => {
  const user = req.session.user!;
  const result = await checkpointRecovery(user.userId, user.universityId!, parse(RecoveryId, req.params.checkpointId));
  res.json(result);
}));

registrarRouter.post("/publish/:checkpointId/recovery", asyncHandler(async (req, res) => {
  const user = req.session.user!;
  const result = await checkpointRecovery(user.userId, user.universityId!, parse(RecoveryId, req.params.checkpointId),
    parse(RecoveryBody, req.body ?? {}));
  clearRegistryCache();
  res.status(201).json(result);
}));

const LedgerQuery = z
  .object({
    term: z.string().trim().max(50).optional(),
    q: z.string().trim().max(210).optional(),
    type: z.enum(["Original", "Correction", "Superseded"]).optional(),
  })
  .strict();

// Screen 12: the full grade ledger, old versions included. Search by NetID, name,
// course or grade id, and filter by term and entry type before the row limit;
// the page sorts and exports these rows to CSV.
registrarRouter.get(
  "/ledger",
  asyncHandler(async (req, res) => {
    const { term, q, type } = parse(LedgerQuery, req.query);
    const like = q ? `%${q.replace(/[!%_]/g, (m) => `!${m}`)}%` : null;
    const rows = await query(
      `SELECT g.grade_id, g.recorded_at, s.netid, CONCAT(s.first_name, ' ', s.last_name) AS student,
              c.course_code, c.term, g.letter_grade, g.supersedes_grade_id, g.change_reason,
              CASE WHEN EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id) THEN 'Superseded'
                   WHEN g.supersedes_grade_id IS NOT NULL THEN 'Correction' ELSE 'Original' END AS entry_type,
              mc.version_no, g.leaf_hash
       FROM GRADE g JOIN STUDENT s ON s.student_id = g.student_id
       JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
       LEFT JOIN MERKLE_CHECKPOINT mc ON mc.checkpoint_id = g.checkpoint_id
       WHERE c.university_id = ? AND (? IS NULL OR c.term = ?)
         AND (? IS NULL OR s.netid LIKE ? ESCAPE '!' OR s.first_name LIKE ? ESCAPE '!' OR s.last_name LIKE ? ESCAPE '!'
              OR CONCAT(s.first_name, ' ', s.last_name) LIKE ? ESCAPE '!' OR c.course_code LIKE ? ESCAPE '!'
              OR CAST(g.grade_id AS CHAR) = ?)
       HAVING (? IS NULL OR entry_type = ?)
       ORDER BY g.recorded_at DESC, g.grade_id DESC
       LIMIT 5000`,
      [req.session.user!.universityId, term || null, term || null, like, like, like, like, like, like, q || null, type ?? null, type ?? null],
    );
    res.json({ rows });
  }),
);
