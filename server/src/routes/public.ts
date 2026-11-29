// Verifier + public registry (screens 13-15). No login: anyone with a share link can check it.
import { createHash } from "node:crypto";
import { Router } from "express";
import { query } from "../db.js";
import { asyncHandler, HttpError } from "../http.js";
import { buildTree, merklePath } from "../merkle.js";

interface GradeRow {
  grade_id: number;
  student_id: number;
  course_id: number;
  letter_grade: string;
  salt: string;
  leaf_hash: string;
  leaf_index: number;
  course_code: string;
  title: string;
  credit_hours: number;
  term: string;
  checkpoint_id: number;
  version_no: number;
  root_hash: string;
  signature: string;
  published_at: string;
  university_name: string;
  public_key: string;
}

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

    // Grades are only revealed when the proof is valid. Each grade comes with what a
    // verifier needs to check it without trusting us: the fields that were hashed,
    // the salt, and the sibling hashes from its leaf up to the checkpoint's root.
    const rows = proof.is_valid
      ? await query<GradeRow>(
          `SELECT g.grade_id, g.student_id, g.course_id, g.letter_grade, g.salt, g.leaf_hash, g.leaf_index,
                  c.course_code, c.title, c.credit_hours, c.term,
                  mc.checkpoint_id, mc.version_no, mc.root_hash, mc.signature, mc.published_at,
                  u.name AS university_name, u.public_key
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

    // All leaves of each checkpoint, in tree order (superseded grades included: removing
    // one would change the published root). Only sibling hashes leave the server.
    const treeByCheckpoint = new Map<number, ReturnType<typeof buildTree>>();
    for (const id of new Set(rows.map((r) => r.checkpoint_id))) {
      const leaves = await query<{ leaf_hash: string }>(
        "SELECT leaf_hash FROM GRADE WHERE checkpoint_id = ? ORDER BY leaf_index",
        [id],
      );
      treeByCheckpoint.set(id, buildTree(leaves.map((l) => l.leaf_hash)));
    }
    const grades: (GradeRow & { merkle_path: unknown })[] = rows.map((r) => ({
      ...r,
      merkle_path: merklePath(treeByCheckpoint.get(r.checkpoint_id)!, r.leaf_index),
    }));

    // A valid proof always reveals at least one grade. If the re-checked grade query
    // came back empty, the proof stopped being valid between the two queries.
    if (status === "Valid" && grades.length === 0) status = "Invalid or outdated grades";
    // One last check after the tree work, so a proof revoked or expired meanwhile reveals nothing.
    if (status === "Valid") {
      const [still] = await query<{ ok: number }>("SELECT is_proof_valid(?) AS ok", [proof.proof_id]);
      if (!still?.ok) {
        status = "Invalid or outdated grades";
        grades.length = 0;
      }
    }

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
