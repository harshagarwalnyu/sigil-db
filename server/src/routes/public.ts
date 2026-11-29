// Verifier + public registry (screens 13-15). No login: anyone with a share link can check it.
import { createHash } from "node:crypto";
import { Router } from "express";
import { query } from "../db.js";
import { asyncHandler, HttpError } from "../http.js";

export const publicRouter = Router();

// Screen 15: public checkpoint registry. Contains no student or grade data.
publicRouter.get(
  "/checkpoints",
  asyncHandler(async (req, res) => {
    const rawId = req.query.university_id;
    if (
      rawId !== undefined &&
      (typeof rawId !== "string" || !/^[1-9]\d{0,9}$/.test(rawId) || Number(rawId) > 2147483647) // MySQL INT max
    ) {
      throw new HttpError(400, "university_id must be a positive whole number");
    }
    const universityId = rawId ? Number(rawId) : null;
    const term = typeof req.query.term === "string" && req.query.term ? req.query.term : null;
    const rows = await query(
      `SELECT u.university_id, u.name AS university_name, mc.checkpoint_id, mc.term, mc.version_no,
              mc.root_hash, mc.leaf_count, mc.published_at
       FROM MERKLE_CHECKPOINT mc JOIN UNIVERSITY u ON u.university_id = mc.university_id
       WHERE (? IS NULL OR mc.university_id = ?) AND (? IS NULL OR mc.term = ?)
       ORDER BY u.name, mc.term, mc.version_no DESC`,
      [universityId, universityId, term, term],
    );
    res.json({ checkpoints: rows });
  }),
);

// Screens 13-14: look up a proof by its share token. The database only stores the
// SHA-256 of the token, so a leaked database can't be turned back into share links.
// is_proof_valid() (our stored function) decides whether grades may be shown.
publicRouter.get(
  "/proofs/:token",
  asyncHandler(async (req, res) => {
    res.set("Cache-Control", "no-store"); // proof results must never be cached
    const tokenHash = createHash("sha256").update(req.params.token).digest("hex");
    const [proof] = await query<{
      proof_id: number;
      organization_name: string;
      created_at: string;
      expires_at: string;
      status: string;
      is_valid: number;
      is_expired: number;
    }>(
      `SELECT dp.proof_id, v.organization_name, dp.created_at, dp.expires_at, dp.status,
              is_proof_valid(dp.proof_id) AS is_valid,
              dp.expires_at <= NOW() AS is_expired
       FROM DISCLOSURE_PROOF dp JOIN VERIFIER v ON v.verifier_id = dp.verifier_id
       WHERE dp.share_token = ?`,
      [tokenHash],
    );
    if (!proof) throw new HttpError(404, "No proof found for this link");

    let status =
      proof.status === "revoked"
        ? "Revoked"
        : proof.is_expired
          ? "Expired"
          : proof.is_valid
            ? "Valid"
            : "Invalid or outdated grades";

    // Grades are only revealed when the proof is valid.
    const grades = proof.is_valid
      ? await query(
          `SELECT c.course_code, c.title, c.credit_hours, c.term, g.letter_grade,
                  g.leaf_hash, g.leaf_index, mc.version_no, mc.root_hash, u.name AS university_name
           FROM DISCLOSED_GRADE dg
           JOIN GRADE g ON g.grade_id = dg.grade_id
           JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
           JOIN MERKLE_CHECKPOINT mc ON mc.checkpoint_id = g.checkpoint_id
           JOIN UNIVERSITY u ON u.university_id = mc.university_id
           WHERE dg.proof_id = ?
             AND is_proof_valid(dg.proof_id) -- re-checked here so a proof that expires mid-request reveals nothing
           ORDER BY c.term, c.course_code`,
          [proof.proof_id],
        )
      : [];

    // A valid proof always reveals at least one grade. If the re-checked grade query
    // came back empty, the proof stopped being valid between the two queries.
    if (status === "Valid" && grades.length === 0) status = "Invalid or outdated grades";

    res.json({
      proof: {
        organization: proof.organization_name,
        createdAt: proof.created_at,
        expiresAt: proof.expires_at,
        status,
      },
      grades,
    });
  }),
);
