// Verifier + public registry (screens 13-15). No login: anyone with a share link can check it.
import { createHash } from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config, DEMO_SIGNING_SECRET } from "../config.js";
import { query, termOrder } from "../db.js";
import { asyncHandler, HttpError, parse } from "../http.js";
import { buildTree, merklePath } from "../merkle.js";
import { universityKey } from "../signing.js";

// Public keys derived from the public demo secret, per university (cached: HKDF + key export).
const demoKeys = new Map<number, string>();
function isDemoKey(universityId: number, publicKeyHex: string): boolean {
  let key = demoKeys.get(universityId);
  if (!key) demoKeys.set(universityId, (key = universityKey(universityId, DEMO_SIGNING_SECRET).publicKeyHex));
  return key === publicKeyHex.toLowerCase();
}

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
  university_id: number;
  checkpoint_term: string;
  version_no: number;
  root_hash: string;
  leaf_count: number;
  signature: string;
  published_at: string;
  university_name: string;
  public_key: string;
}

export const publicRouter = Router();

// --- Screen 15: public checkpoint registry. Contains no student or grade data. ---

const CheckpointQuery = z.object({
  university_id: z
    .string()
    .regex(/^[1-9]\d{0,9}$/, "must be a positive whole number")
    .refine((v) => Number(v) <= 2147483647, "must be a positive whole number") // MySQL INT max
    .optional(),
  term: z.string().trim().max(50, "is too long").optional(),
  // Comma list of checkpoint ids: the verifier asks only for the roots it needs.
  ids: z
    .string()
    .regex(/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,49}$/, "must be up to 50 checkpoint IDs, separated by commas")
    .optional(),
});

// Published checkpoints never change (enforced by triggers), so answers can be cached
// briefly here and in the browser. A new checkpoint shows up within CACHE_MS.
const CACHE_MS = 30_000;
const registryCache = new Map<string, { at: number; body: unknown }>();
export function clearRegistryCache(): void {
  registryCache.clear();
}

// The registry is public and uncached filters reach the database, so it gets its own
// per-network limit (generous: the verify page loads it once per proof).
const registryLimit = rateLimit({
  windowMs: 60_000,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new HttpError(429, "Too many registry requests. Try again in a minute.", { retryAfterSeconds: 60 })),
});

publicRouter.get(
  "/checkpoints",
  registryLimit,
  asyncHandler(async (req, res) => {
    const q = parse(CheckpointQuery, req.query);
    const universityId = q.university_id ? Number(q.university_id) : null;
    const term = q.term || null;
    const ids = q.ids ? [...new Set(q.ids.split(",").map(Number))] : null;
    const key = JSON.stringify([universityId, term, ids]);

    res.set("Cache-Control", `public, max-age=${CACHE_MS / 1000}`);
    const hit = registryCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      res.json(hit.body);
      return;
    }
    const rows = await query(
      `SELECT u.university_id, u.name AS university_name, mc.checkpoint_id, mc.term, mc.version_no,
              mc.root_hash, mc.leaf_count, mc.published_at
       FROM MERKLE_CHECKPOINT mc JOIN UNIVERSITY u ON u.university_id = mc.university_id
       WHERE (? IS NULL OR mc.university_id = ?) AND (? IS NULL OR mc.term = ?)
         AND (? IS NULL OR mc.checkpoint_id IN (?))
       ORDER BY u.name, ${termOrder("mc.term", "DESC")}, mc.version_no DESC`,
      [universityId, universityId, term, term, ids ? 1 : null, ids ?? [0]],
    );
    const body = { checkpoints: rows };
    if (registryCache.size > 200) registryCache.clear();
    registryCache.set(key, { at: Date.now(), body });
    res.json(body);
  }),
);

// --- Landing page: which demo accounts exist (password is "<username>-demo"). ---
publicRouter.get(
  "/demo",
  asyncHandler(async (_req, res) => {
    if (!config.demoMode) {
      res.json({ enabled: false, accounts: [] });
      return;
    }
    const accounts = await query<{ role: string; username: string }>(
      `SELECT role, username FROM APP_USER
       WHERE disabled_at IS NULL AND username IN ('student1', 'instructor1', 'registrar1')
       ORDER BY FIELD(role, 'student', 'instructor', 'registrar')`,
    );
    res.json({ enabled: accounts.length > 0, accounts });
  }),
);

// --- Screens 13-14: look up a proof by its share token. ---

// Sealed checkpoints are immutable, so their trees are built once and kept.
const treeCache = new Map<number, ReturnType<typeof buildTree>>();
async function treeFor(checkpointId: number, leafCount: number) {
  const cached = treeCache.get(checkpointId);
  if (cached) return cached;
  const leaves = await query<{ leaf_hash: string }>(
    "SELECT leaf_hash FROM GRADE WHERE checkpoint_id = ? ORDER BY leaf_index",
    [checkpointId],
  );
  const tree = buildTree(leaves.map((l) => l.leaf_hash));
  // Only cache a complete checkpoint (all of its declared leaves are visible).
  if (leaves.length === leafCount) {
    if (treeCache.size >= 500) treeCache.delete(treeCache.keys().next().value!);
    treeCache.set(checkpointId, tree);
  }
  return tree;
}

const ProofToken = z.object({ token: z.string().min(1).max(200, "Proof link token is too long") });

// The database only stores the SHA-256 of the token, so a leaked database can't be
// turned back into share links. is_proof_valid() (our stored function) decides
// whether grades may be shown. Every lookup is recorded in PROOF_VIEW for the student.
// Proof lookups are public, so each network gets at most 120 per minute (stops
// token guessing at scale and keeps the shared database pool free).
const proofLimit = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new HttpError(429, "Too many proof lookups. Try again in a minute.", { retryAfterSeconds: 60 })),
});

const lookupProof = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store"); // proof results must never be cached
  const { token } = parse(ProofToken, req.method === "POST" ? req.body : req.params);
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const [proof] = await query<{
    proof_id: number;
    organization_name: string;
    created_at: string;
    expires_at: string;
    status: string;
    student_name: string;
    is_valid: number;
    is_expired: number;
  }>(
    `SELECT dp.proof_id, v.organization_name, dp.created_at, dp.expires_at, dp.status,
            CONCAT(s.first_name, ' ', s.last_name) AS student_name,
            is_proof_valid(dp.proof_id) AS is_valid,
            dp.expires_at <= NOW() AS is_expired
     FROM DISCLOSURE_PROOF dp
     JOIN VERIFIER v ON v.verifier_id = dp.verifier_id
     JOIN STUDENT s ON s.student_id = dp.student_id
     WHERE dp.share_token = ?`,
    [tokenHash],
  );
  if (!proof) throw new HttpError(404, "No proof found for this proof link");

  let status =
    proof.status === "revoked"
      ? "Revoked"
      : proof.is_expired || proof.status === "expired"
        ? "Expired"
        : proof.is_valid
          ? "Valid"
          : "Invalid or outdated grades";

  // Grades are only revealed when the proof is valid. Each grade comes with what a
  // verifier needs to check it without trusting us: the fields that were hashed,
  // the salt, the sibling hashes up to the root, and the signed checkpoint fields.
  const rows = proof.is_valid
    ? await query<GradeRow>(
        `SELECT g.grade_id, g.student_id, g.course_id, g.letter_grade, g.salt, g.leaf_hash, g.leaf_index,
                c.course_code, c.title, c.credit_hours, c.term,
                mc.checkpoint_id, mc.university_id, mc.term AS checkpoint_term, mc.version_no,
                mc.root_hash, mc.leaf_count, mc.signature, mc.published_at,
                u.name AS university_name, u.public_key
         FROM DISCLOSED_GRADE dg
         JOIN GRADE g ON g.grade_id = dg.grade_id
         JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
         JOIN MERKLE_CHECKPOINT mc ON mc.checkpoint_id = g.checkpoint_id
         JOIN UNIVERSITY u ON u.university_id = mc.university_id
         WHERE dg.proof_id = ?
           AND is_proof_valid(dg.proof_id) -- re-checked here so a proof that expires mid-request reveals nothing
         ORDER BY ${termOrder("c.term")}, c.course_code`,
        [proof.proof_id],
      )
    : [];

  // Only sibling hashes leave the server (superseded grades stay in the tree:
  // removing one would change the published root).
  const grades: (GradeRow & { merkle_path: unknown })[] = [];
  for (const r of rows) {
    const tree = await treeFor(r.checkpoint_id, r.leaf_count);
    grades.push({ ...r, merkle_path: merklePath(tree, r.leaf_index) });
  }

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

  // Recording the view must not block or break the verifier's answer.
  // The same outcome for the same proof is recorded at most once a minute, so
  // reloading a link cannot flood the student's activity list or the table.
  query(
    `INSERT INTO PROOF_VIEW (proof_id, outcome)
     SELECT ?, ? FROM DUAL
     WHERE NOT EXISTS (SELECT 1 FROM PROOF_VIEW
                       WHERE proof_id = ? AND outcome = ? AND viewed_at > NOW() - INTERVAL 1 MINUTE)`,
    [proof.proof_id, status, proof.proof_id, status],
  ).catch((err: Error) =>
    console.error(JSON.stringify({ level: "error", requestId: res.locals.requestId, msg: "proof view", message: err.message })),
  );

  res.json({
    proof: {
      organization: proof.organization_name,
      // Whose grades these are; only named while the proof still reveals grades.
      student: status === "Valid" ? proof.student_name : null,
      createdAt: proof.created_at,
      expiresAt: proof.expires_at,
      status,
    },
    // "demo": anyone could make these signatures, because the running secret is the public
    // demo value or a stored university key came from it (e.g. an imported COMMANDS.sql).
    signingKey:
      config.signingSecret === DEMO_SIGNING_SECRET || grades.some((g) => isDemoKey(g.university_id, g.public_key))
        ? "demo"
        : "configured",
    grades,
  });
});

publicRouter.get("/proofs/:token", proofLimit, lookupProof);
publicRouter.post("/proofs/lookup", proofLimit, lookupProof);
