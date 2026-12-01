// Student screens 2-5 (Khalid). The student id always comes from the session,
// so a student can only ever see their own records.
import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import type { PoolConnection } from "mysql2/promise";
import { requireRole } from "../auth.js";
import { normalizePhone, PHONE_RULE } from "../phone.js";
import { nextIds, query, termOrder, withActor, withLock } from "../db.js";
import { z } from "zod";
import { asyncHandler, HttpError, parse } from "../http.js";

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

const MarkRead = z.object({ ids: z.array(z.number().int().positive()).min(1, "Give at least one ID, or give no IDs to mark all").max(100).optional() }).strict();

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

// Contact phone numbers (STUDENT_PHONE). A student can list, add and delete their own.
studentRouter.get(
  "/phones",
  asyncHandler(async (req, res) => {
    const rows = await query(
      "SELECT phone_number FROM STUDENT_PHONE WHERE student_id = ? ORDER BY phone_number",
      [req.session.user!.studentId],
    );
    res.json({ phones: rows });
  }),
);

const MAX_PHONES = 5;
const NewPhone = z
  .object({
    phone_number: z
      .string()
      .trim()
      .max(20, "must be 20 characters or fewer")
      .regex(/^\+?[0-9(][0-9 ().-]*[0-9]$/, "Use digits. You can add +, spaces, dashes, dots, or brackets")
      .transform((v, ctx) => {
        const stored = normalizePhone(v);
        if (!stored) {
          ctx.addIssue({ code: "custom", message: PHONE_RULE });
          return z.NEVER;
        }
        return stored;
      }),
  })
  .strict();

// Rows written before normalization (or loaded by hand) can still hold a formatted
// number, so compare stored rows by their normalized form, not as raw strings.
async function findStoredPhone(db: PoolConnection, studentId: number | null, normalized: string): Promise<string | undefined> {
  const [rows] = (await db.query("SELECT phone_number FROM STUDENT_PHONE WHERE student_id = ?", [studentId])) as unknown as [
    { phone_number: string }[],
  ];
  return rows.find((r) => (normalizePhone(r.phone_number) ?? r.phone_number) === normalized)?.phone_number;
}

studentRouter.post(
  "/phones",
  asyncHandler(async (req, res) => {
    const { phone_number } = parse(NewPhone, req.body ?? {});
    const studentId = req.session.user!.studentId;
    await withActor(req.session.user!.userId, async (db) => {
      await db.query("START TRANSACTION");
      try {
        // Lock the student's row so two tabs can't both slip past the limit.
        await db.query("SELECT student_id FROM STUDENT WHERE student_id = ? FOR UPDATE", [studentId]);
        const [[count]] = (await db.query("SELECT COUNT(*) AS n FROM STUDENT_PHONE WHERE student_id = ?", [
          studentId,
        ])) as unknown as [{ n: number }[]];
        if (Number(count?.n) >= MAX_PHONES) throw new HttpError(409, `You can keep a maximum of ${MAX_PHONES} phone numbers. Delete one first.`);
        // The STUDENT row lock above serializes this check with other adds for the same student.
        if (await findStoredPhone(db, studentId, phone_number)) throw new HttpError(409, "That number is on your list already");
        try {
          await db.query("INSERT INTO STUDENT_PHONE (student_id, phone_number) VALUES (?, ?)", [studentId, phone_number]);
        } catch (err) {
          // Only a duplicate key is a 409; any other database error stays a 500.
          if ((err as { code?: string }).code === "ER_DUP_ENTRY") throw new HttpError(409, "That number is on your list already");
          throw err;
        }
        await db.query("COMMIT");
      } catch (err) {
        await db.query("ROLLBACK");
        throw err;
      }
    });
    res.status(201).json({ phone_number });
  }),
);

const DeletePhone = z.object({ phone_number: z.string().trim().min(1).max(20) }).strict();

// The number goes in the body, not the URL, so it is not written to request logs.
// Any written form of a listed number deletes it: "917-555-0123" finds "+19175550123".
studentRouter.post(
  "/phones/delete",
  asyncHandler(async (req, res) => {
    const { phone_number: input } = parse(DeletePhone, req.body ?? {});
    const studentId = req.session.user!.studentId;
    const [result] = await withActor(req.session.user!.userId, async (db) => {
      // The list sends the exact stored value, so delete that row first. Older data can hold
      // two spellings of one number; an exact match removes the one the student chose.
      const [exact] = await db.query("DELETE FROM STUDENT_PHONE WHERE student_id = ? AND phone_number = ?", [studentId, input]);
      if ((exact as { affectedRows: number }).affectedRows === 1) return [exact];
      const normalized = normalizePhone(input);
      const stored = normalized && (await findStoredPhone(db, studentId, normalized));
      if (!stored) return [{ affectedRows: 0 }];
      return db.query("DELETE FROM STUDENT_PHONE WHERE student_id = ? AND phone_number = ?", [studentId, stored]);
    });
    if ((result as { affectedRows: number }).affectedRows !== 1) throw new HttpError(404, "That number is not on your list");
    res.json({ ok: true });
  }),
);

// Screen 3: every version of one course's grade, newest first. Never sends the salt.
const CourseParams = z.object({ courseId: z.coerce.number().int().positive() });

studentRouter.get(
  "/courses/:courseId/history",
  asyncHandler(async (req, res) => {
    const { courseId } = parse(CourseParams, req.params);
    const studentId = req.session.user!.studentId;
    const [course] = await query<Record<string, unknown>>(
      `SELECT c.course_id, c.course_code, c.title, c.term, c.credit_hours,
              CONCAT_WS(' ', i.first_name, i.last_name) AS instructor
       FROM ENROLLMENT e JOIN COURSE_CONTEXT c ON c.course_id = e.course_id
       JOIN INSTRUCTOR i ON i.instructor_id = c.instructor_id
       WHERE e.student_id = ? AND e.course_id = ?`,
      [studentId, courseId],
    );
    if (!course) throw new HttpError(404, "You are not enrolled in this course");
    const versions = await query(
      `SELECT g.grade_id, g.letter_grade, g.recorded_at, g.supersedes_grade_id, g.change_reason,
              g.checkpoint_id, mc.version_no, mc.published_at, mc.term AS checkpoint_term, mc.university_id,
              NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id) AS is_current
       FROM GRADE g LEFT JOIN MERKLE_CHECKPOINT mc ON mc.checkpoint_id = g.checkpoint_id
       WHERE g.student_id = ? AND g.course_id = ?
       ORDER BY g.recorded_at DESC, g.grade_id DESC`,
      [studentId, courseId],
    );
    res.json({ course, versions });
  }),
);

// Screen 4 (form data): the grades a proof may include (current and sealed) and known organizations.
studentRouter.get(
  "/proof-options",
  asyncHandler(async (req, res) => {
    const [grades, verifiers] = await Promise.all([
      query(
        `SELECT g.grade_id, c.course_code, c.title, c.term, c.credit_hours, g.letter_grade
         FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
         WHERE g.student_id = ? AND g.checkpoint_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)
         ORDER BY ${termOrder("c.term")}, c.course_code`,
        [req.session.user!.studentId],
      ),
      query("SELECT verifier_id, organization_name FROM VERIFIER ORDER BY organization_name"),
    ]);
    res.json({ grades, verifiers });
  }),
);

const NewProof = z
  .object({
    grade_ids: z.array(z.number().int().positive()).min(1, "Select at least one grade").max(100, "A proof can have a maximum of 100 grades"),
    verifier_id: z.number().int().positive().optional(),
    organization_name: z.string().trim().min(1, "is required").max(100).optional(),
    contact_email: z.string().trim().toLowerCase().email("is not an email address").max(50).optional(),
    expires_in_days: z.number().int().min(1).max(365),
  })
  .strict()
  .refine((b) => b.verifier_id !== undefined || (b.organization_name && b.contact_email), {
    message: "Select an organization, or enter a new organization with its contact email",
  });

// Screen 4: create a proof link. The link token is shown once; only its SHA-256 is stored,
// so a database leak doesn't leak working links.
studentRouter.post(
  "/proofs",
  asyncHandler(async (req, res) => {
    const body = parse(NewProof, req.body ?? {});
    const studentId = req.session.user!.studentId!;
    const gradeIds = [...new Set(body.grade_ids)];
    const token = randomBytes(24).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const proofId = await withActor(req.session.user!.userId, (db) =>
      withLock(db, "sigil-ids:proof", async () => {
        await db.query("START TRANSACTION");
        try {
          // Check grade ownership, sealing and currentness before looking up VERIFIER so invalid
          // grade IDs cannot be used to probe existing verifier emails or organizations.
          const [[owned]] = (await db.query(
            `SELECT COUNT(*) AS n FROM GRADE g
             WHERE g.grade_id IN (?) AND g.student_id = ? AND g.checkpoint_id IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)`,
            [gradeIds, studentId],
          )) as unknown as [{ n: number }[]];
          if (Number(owned?.n ?? 0) !== gradeIds.length)
            throw new HttpError(400, "A proof can have only your current sealed grades. Reload and select again.");
          let verifierId = body.verifier_id;
          if (verifierId !== undefined) {
            const [found] = (await db.query("SELECT verifier_id FROM VERIFIER WHERE verifier_id = ?", [verifierId])) as unknown as [
              unknown[],
            ];
            if (found.length === 0) throw new HttpError(400, "That organization does not exist");
          } else {
            const [found] = (await db.query("SELECT verifier_id, organization_name FROM VERIFIER WHERE contact_email = ?", [
              body.contact_email,
            ])) as unknown as [{ verifier_id: number; organization_name: string }[]];
            if (found[0] && found[0].organization_name.trim().toLowerCase() !== body.organization_name!.toLowerCase())
              // Do not name the other organization: that would tell anyone who owns an email.
              throw new HttpError(409, "That contact email cannot be used with this organization name. Select the organization from the list, or use another email.");
            if (found[0]) verifierId = found[0].verifier_id;
            else {
              [verifierId] = await nextIds(db, "VERIFIER");
              await db.query("INSERT INTO VERIFIER (verifier_id, organization_name, contact_email) VALUES (?, ?, ?)", [
                verifierId,
                body.organization_name,
                body.contact_email,
              ]);
            }
          }
          const [id] = await nextIds(db, "DISCLOSURE_PROOF");
          await db.query(
            `INSERT INTO DISCLOSURE_PROOF (proof_id, student_id, verifier_id, status, created_at, expires_at, share_token)
             VALUES (?, ?, ?, 'active', NOW(), NOW() + INTERVAL ? DAY, ?)`,
            [id, studentId, verifierId, body.expires_in_days, tokenHash],
          );
          // Only the student's own, current, sealed grades go in; anything else is refused.
          const [added] = await db.query(
            `INSERT INTO DISCLOSED_GRADE (proof_id, grade_id)
             SELECT ?, g.grade_id FROM GRADE g
             WHERE g.grade_id IN (?) AND g.student_id = ? AND g.checkpoint_id IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)`,
            [id, gradeIds, studentId],
          );
          if ((added as { affectedRows: number }).affectedRows !== gradeIds.length)
            throw new HttpError(400, "A proof can have only your current sealed grades. Reload and select again.");
          const [[ok]] = (await db.query("SELECT is_proof_valid(?) AS ok", [id])) as unknown as [{ ok: number }[]];
          if (!ok?.ok) throw new HttpError(400, "This proof does not verify. Reload and try again.");
          await db.query("COMMIT");
          return id!;
        } catch (err) {
          await db.query("ROLLBACK");
          throw err;
        }
      }),
    );
    res.status(201).json({ proof_id: proofId, token });
  }),
);

// Screen 5: the student's proof links with their status and contents (never the token).
// seconds_left uses the database clock, so the page can re-check at the real expiry time.
studentRouter.get(
  "/proofs",
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT dp.proof_id, v.organization_name, dp.created_at, dp.expires_at, dp.revoked_at,
              TIMESTAMPDIFF(SECOND, NOW(), dp.expires_at) AS seconds_left,
              CASE WHEN dp.status = 'revoked' THEN 'Revoked'
                   WHEN dp.status = 'expired' OR dp.expires_at <= NOW() THEN 'Expired'
                   WHEN is_proof_valid(dp.proof_id) THEN 'Active'
                   ELSE 'Outdated' END AS link_status,
              GROUP_CONCAT(c.course_code ORDER BY c.course_code SEPARATOR ', ') AS courses,
              COUNT(dg.grade_id) AS grade_count,
              (SELECT COUNT(*) FROM PROOF_VIEW pv WHERE pv.proof_id = dp.proof_id) AS views
       FROM DISCLOSURE_PROOF dp
       JOIN VERIFIER v ON v.verifier_id = dp.verifier_id
       LEFT JOIN DISCLOSED_GRADE dg ON dg.proof_id = dp.proof_id
       LEFT JOIN GRADE g ON g.grade_id = dg.grade_id
       LEFT JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
       WHERE dp.student_id = ?
       GROUP BY dp.proof_id, v.organization_name, dp.created_at, dp.expires_at, dp.revoked_at, dp.status
       ORDER BY dp.created_at DESC, dp.proof_id DESC`,
      [req.session.user!.studentId],
    );
    res.json({ proofs: rows });
  }),
);

const ProofParams = z.object({ proofId: z.coerce.number().int().positive() });

// Screen 5: revoke a link (cannot be undone; a trigger refuses reactivation).
studentRouter.post(
  "/proofs/:proofId/revoke",
  asyncHandler(async (req, res) => {
    const { proofId } = parse(ProofParams, req.params);
    const [result] = await withActor(req.session.user!.userId, (db) =>
      db.query("UPDATE DISCLOSURE_PROOF SET status = 'revoked' WHERE proof_id = ? AND student_id = ? AND status <> 'revoked'", [
        proofId,
        req.session.user!.studentId,
      ]),
    );
    if ((result as { affectedRows: number }).affectedRows !== 1) throw new HttpError(404, "You have no proof link to revoke here");
    res.json({ ok: true });
  }),
);
