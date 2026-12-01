// Verifier + public registry (screens 13-15). No login: anyone with a share link can check it.
import { createHash } from "node:crypto";
import type { ExecuteValues } from "mysql2";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config, DEMO_SIGNING_SECRET } from "../config.js";
import { checkpointRecoveryJoin, placeholders, query, termOrder } from "../db.js";
import { asyncHandler, HttpError, parse } from "../http.js";
import { buildTree, merklePath } from "../merkle.js";
import { checkpointSignature, universityKey, type CheckpointFields } from "../signing.js";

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
  recovery_key: string | null;
  recovery_signature: string | null;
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
  before: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine((v) => v <= 2147483647).optional(),
  limit: z.string().regex(/^(?:[1-9]|[1-4]\d|50)$/).transform(Number).optional(),
  q: z.string().trim().max(255, "is too long").optional(),
  // Comma list of checkpoint ids: the verifier asks only for the roots it needs.
  ids: z
    .string()
    .regex(/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,49}$/, "must be up to 50 checkpoint IDs, separated by commas")
    .optional(),
});

// Checkpoint rows are immutable. Clear this cache after a publication or recovery.
const CACHE_MS = 30_000;
const registryCache = new Map<string, { at: number; body: string }>();
let registryCacheBytes = 0;
const MAX_REGISTRY_CACHE_BYTES = 1024 * 1024;
export function clearRegistryCache(): void {
  registryCache.clear();
  registryCacheBytes = 0;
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
    const limit = q.limit ?? 50;
    const key = JSON.stringify([universityId, term, ids, q.before, limit, q.q]);
    const hit = registryCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      res.set("Cache-Control", "public, max-age=30").type("json").send(hit.body);
      return;
    }
    const filters: string[] = [];
    const values: ExecuteValues[] = [];
    if (universityId) { filters.push("mc.university_id = ?"); values.push(universityId); }
    if (term) { filters.push("mc.term = ?"); values.push(term); }
    if (ids) {
      filters.push(`mc.checkpoint_id IN (${placeholders(ids)})`);
      values.push(...ids);
    } else {
      if (q.before) { filters.push("mc.checkpoint_id < ?"); values.push(q.before); }
    }
    const where = filters.length ? "WHERE " + filters.join(" AND ") : "";
    let candidates = "";
    const searchValues: ExecuteValues[] = [];
    if (!ids && q.q) {
      const prefix = q.q.replace(/[!%_]/g, (char) => "!" + char) + "%";
      const nameMatches = `SELECT latest.checkpoint_id FROM UNIVERSITY found FORCE INDEX (name)
        JOIN LATERAL (
          SELECT mc.checkpoint_id FROM MERKLE_CHECKPOINT mc FORCE INDEX (${term ? "idx_checkpoint_university_term_id" : "idx_checkpoint_university_id"})
          WHERE mc.university_id = found.university_id ${filters.map((filter) => " AND " + filter).join("")}
          ORDER BY mc.checkpoint_id DESC LIMIT ?
        ) latest ON TRUE WHERE found.name LIKE ? ESCAPE '!'`;
      searchValues.push(...values, limit + 1, prefix);
      const rootMatches = /^[0-9a-f]{1,64}$/i.test(q.q)
        ? `UNION DISTINCT (
          SELECT mc.checkpoint_id FROM MERKLE_CHECKPOINT mc FORCE INDEX (idx_checkpoint_root_id)
          WHERE mc.root_hash LIKE ? ${filters.map((filter) => " AND " + filter).join("")}
          ORDER BY mc.checkpoint_id DESC LIMIT ?
        )`
        : "";
      if (rootMatches) searchValues.push(q.q.toLowerCase() + "%", ...values, limit + 1);
      candidates = `JOIN (${nameMatches} ${rootMatches}) matches USING (checkpoint_id)`;
    }
    const rows = await query<CheckpointFields & {
      checkpoint_id: number; public_key: string; signature: string;
      recovery_key: string | null; recovery_signature: string | null;
    }>(
      `SELECT ${candidates ? "/*+ MAX_EXECUTION_TIME(1000) */" : ""} u.university_id, u.name AS university_name,
              COALESCE(mc.signing_public_key, u.public_key) AS public_key,
              mc.checkpoint_id, mc.term, mc.version_no, mc.root_hash, mc.leaf_count,
              IF(LENGTH(mc.signature) = 128, mc.signature, '') AS signature,
              mc.published_at, recovery.public_key AS recovery_key, recovery.signature AS recovery_signature
       FROM MERKLE_CHECKPOINT mc ${candidates}
       JOIN UNIVERSITY u ON u.university_id = mc.university_id
       ${checkpointRecoveryJoin}
       ${candidates ? "" : where}
       ORDER BY mc.checkpoint_id DESC LIMIT ?`,
      [...(candidates ? searchValues : values), ids ? 50 : limit + 1],
    ).catch((err) => {
      if (err.code === "ER_QUERY_TIMEOUT") throw new HttpError(503, "This search took too long. Enter a longer search term.");
      throw err;
    });
    const next = !ids && rows.length > limit ? rows[limit - 1]!.checkpoint_id : null;
    if (next !== null) rows.pop();
    const checkpoints = rows.map(({ recovery_key, recovery_signature, ...row }) => {
      const effective = recovery_key ? checkpointSignature({ ...row, recovery_key, recovery_signature }) : null;
      return { ...row, ...(effective ?? { signature: row.signature || null }) };
    });
    const body = JSON.stringify({ checkpoints, next });
    const bytes = Buffer.byteLength(body) + Buffer.byteLength(key);
    if (registryCache.size >= 200 || registryCacheBytes + bytes > MAX_REGISTRY_CACHE_BYTES) clearRegistryCache();
    if (bytes <= MAX_REGISTRY_CACHE_BYTES) {
      registryCacheBytes += bytes;
      registryCache.set(key, { at: Date.now(), body });
    }
    res.set("Cache-Control", "public, max-age=30").type("json").send(body);
  }),
);

// --- Landing page: which demo accounts exist (password is "<username>-demo"). ---
const demoLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new HttpError(429, "Too many demo account requests. Try again in a minute.", { retryAfterSeconds: 60 })),
});

let demoCache: { expires: number; accounts: Promise<{ role: string; username: string }[]> } | null = null;
publicRouter.get(
  "/demo",
  demoLimit,
  asyncHandler(async (_req, res) => {
    if (!config.demoMode) {
      res.json({ enabled: false, accounts: [] });
      return;
    }
    if (!demoCache || demoCache.expires <= Date.now()) {
      demoCache = {
        expires: Date.now() + CACHE_MS,
        accounts: query<{ role: string; username: string }>(
          `SELECT role, username FROM APP_USER
           WHERE username IN ('student1', 'instructor1', 'registrar1')
           ORDER BY FIELD(role, 'student', 'instructor', 'registrar')`,
        ),
      };
    }
    const cached = demoCache;
    const accounts = await cached.accounts.catch((err) => {
      if (demoCache === cached) demoCache = null;
      throw err;
    });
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
    checked_at: string;
  }>(
    `SELECT dp.proof_id, v.organization_name, dp.created_at, dp.expires_at, dp.status,
            CONCAT(s.first_name, ' ', s.last_name) AS student_name,
            is_proof_valid(dp.proof_id) AS is_valid,
            dp.expires_at <= NOW() AS is_expired, NOW(3) AS checked_at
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
                mc.root_hash, mc.leaf_count, mc.signature, mc.published_at, u.name AS university_name,
                COALESCE(mc.signing_public_key, u.public_key) AS public_key,
                recovery.public_key AS recovery_key, recovery.signature AS recovery_signature
         FROM DISCLOSED_GRADE dg
         JOIN GRADE g ON g.grade_id = dg.grade_id
         JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
         JOIN MERKLE_CHECKPOINT mc ON mc.checkpoint_id = g.checkpoint_id
         JOIN UNIVERSITY u ON u.university_id = mc.university_id
         ${checkpointRecoveryJoin}
         WHERE dg.proof_id = ?
           AND is_proof_valid(dg.proof_id) -- re-checked here so a proof that expires mid-request reveals nothing
         ORDER BY ${termOrder("c.term")}, c.course_code`,
        [proof.proof_id],
      )
    : [];

  // Only sibling hashes leave the server (superseded grades stay in the tree:
  // removing one would change the published root).
  const grades: (Omit<GradeRow, "recovery_key" | "recovery_signature"> & { merkle_path: unknown })[] = [];
  for (const { recovery_key, recovery_signature, ...r } of rows) {
    const signature = checkpointSignature({ ...r, term: r.checkpoint_term, recovery_key, recovery_signature });
    if (!signature) {
      status = "Invalid or outdated grades";
      grades.length = 0;
      break;
    }
    const tree = await treeFor(r.checkpoint_id, r.leaf_count);
    grades.push({ ...r, ...signature, merkle_path: merklePath(tree, r.leaf_index) });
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
      checkedAt: proof.checked_at,
      status,
    },
    // Old proofs can still use public demo keys after the issuer rotates its signing key.
    signingKey:
      grades.some((g) => isDemoKey(g.university_id, g.public_key))
        ? "demo"
        : "configured",
    grades,
  });
});

publicRouter.get("/proofs/:token", proofLimit, lookupProof);
publicRouter.post("/proofs/lookup", proofLimit, lookupProof);
