// Publishing a checkpoint (screen 11): compute the root of a term's unpublished grades,
// sign it, and seal them with publish_checkpoint. A named MySQL lock makes this one
// publication at a time per university + term, so the signed version number and leaf
// set can't change between reading and sealing. The procedure re-checks the root too.
import type { PoolConnection } from "mysql2/promise";
import { checkpointRecoveryJoin, publisherPool, withActor, withLock } from "./db.js";
import { buildTree } from "./merkle.js";
import { checkpointSignature, signCheckpoint, universityKey, type CheckpointFields } from "./signing.js";
import { HttpError } from "./http.js";

async function activeSigningKey(db: PoolConnection, universityId: number) {
  const key = universityKey(universityId);
  const [[uni]] = (await db.execute(
    "SELECT COALESCE(signing_public_key, public_key) AS public_key FROM UNIVERSITY WHERE university_id = ?",
    [universityId],
  )) as unknown as [{ public_key: string }[]];
  if (uni?.public_key.toLowerCase() !== key.publicKeyHex)
    throw new HttpError(409, "The signing key does not match the university's published key. Nothing was published.");
  return key;
}

export async function publishCheckpoint(actorUserId: number | null, universityId: number, term: string, expectedCount?: number, expectedVersion?: number) {
  return withActor(actorUserId, async (db) => {
    const lock = `sigil-publish:${universityId}:${term}`.slice(0, 64);
    const [[got]] = (await db.execute("SELECT GET_LOCK(?, 10) AS ok", [lock])) as unknown as [{ ok: number }[]];
    if (!got?.ok) throw new HttpError(409, "Another publication for this term is in progress. Try again.");
    try {
      // Grade writers hold this lock too, so no grade can arrive between the count and the seal.
      return await withLock(db, "sigil-ids:grade", async () => {
      // Same order publish_checkpoint seals them in: grade_id ascending.
      const [leaves] = (await db.execute(
        `SELECT g.leaf_hash, c.term FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
         WHERE g.checkpoint_id IS NULL AND c.university_id = ? AND c.term = ?
         ORDER BY g.grade_id`,
        [universityId, term],
      )) as unknown as [{ leaf_hash: string; term: string }[]];
      const stale = (now: string) => new HttpError(409, `${now} Examine the term and confirm again.`);
      // The registrar confirmed a version and a number of grades; if either changed since, ask again.
      if (leaves.length === 0) {
        if (expectedCount !== undefined || expectedVersion !== undefined) throw stale("These grades are sealed already.");
        throw new HttpError(400, "This term has no unpublished grades");
      }
      if (expectedCount !== undefined && leaves.length !== expectedCount)
        throw stale(`${leaves.length} grades are waiting now. You expected ${expectedCount}.`);
      const checkpointTerm = leaves[0]!.term;
      const [[v]] = (await db.execute(
        "SELECT COALESCE(MAX(version_no), 0) + 1 AS next FROM MERKLE_CHECKPOINT WHERE university_id = ? AND term = ?",
        [universityId, checkpointTerm],
      )) as unknown as [{ next: number }[]];
      if (expectedVersion !== undefined && Number(v!.next) !== expectedVersion)
        throw stale(`Someone published version ${Number(v!.next) - 1} before you.`);
      const tree = buildTree(leaves.map((l) => l.leaf_hash));
      const fields = {
        university_id: universityId,
        term: checkpointTerm,
        version_no: Number(v!.next),
        root_hash: tree[tree.length - 1]![0]!.toString("hex"),
        leaf_count: leaves.length,
      };
      const key = await activeSigningKey(db, universityId);
      const signature = signCheckpoint(fields, key.privateKey);
      await db.execute("SET @sigil_signing_key = ?", [key.publicKeyHex]);
      try {
        await db.execute("CALL publish_checkpoint(?, ?, ?, ?)", [universityId, fields.term, fields.root_hash, signature]);
      } finally {
        await db.execute("SET @sigil_signing_key = NULL").catch(() => db.destroy());
      }
      return fields;
      });
    } finally {
      await db.execute("SELECT RELEASE_LOCK(?)", [lock]).catch(() => db.destroy());
    }
  }, publisherPool);
}

async function readRecovery(db: PoolConnection, universityId: number, checkpointId: number) {
  const [[checkpoint]] = (await db.execute(
    `SELECT mc.university_id, mc.term, mc.version_no, mc.root_hash, mc.leaf_count, mc.signature,
            COALESCE(mc.signing_public_key, u.public_key) AS public_key,
            recovery.public_key AS recovery_key, recovery.signature AS recovery_signature
     FROM MERKLE_CHECKPOINT mc JOIN UNIVERSITY u ON u.university_id = mc.university_id
     ${checkpointRecoveryJoin}
     WHERE mc.checkpoint_id = ? AND mc.university_id = ?`,
    [checkpointId, universityId],
  )) as unknown as [(CheckpointFields & {
    signature: string; public_key: string; recovery_key: string | null; recovery_signature: string | null;
  })[]];
  if (!checkpoint) throw new HttpError(404, "No checkpoint found");
  if (checkpointSignature(checkpoint)) throw new HttpError(409, "This checkpoint has a valid signature");
  const [grades] = (await db.execute(
    "SELECT grade_id, leaf_hash, leaf_index FROM GRADE WHERE checkpoint_id = ? ORDER BY leaf_index",
    [checkpointId],
  )) as unknown as [{ grade_id: number; leaf_hash: string; leaf_index: number }[]];
  const { term, version_no, root_hash, leaf_count } = checkpoint;
  return { fields: { university_id: universityId, term, version_no, root_hash, leaf_count }, grades };
}

export async function checkpointRecovery(
  actorUserId: number, universityId: number, checkpointId: number,
  confirmation?: { root_hash: string; leaf_count: number },
) {
  return withActor(actorUserId, async (db) => {
    if (!confirmation) return readRecovery(db, universityId, checkpointId);
    return withLock(db, `sigil:recover:${checkpointId}`, async () => {
      const { fields, grades } = await readRecovery(db, universityId, checkpointId);
      if (confirmation.root_hash !== fields.root_hash.toLowerCase() || confirmation.leaf_count !== fields.leaf_count)
        throw new HttpError(409, "The root or grade count does not match. Review the checkpoint and confirm again.");
      if (grades.length !== fields.leaf_count || grades.some((grade, index) => grade.leaf_index !== index))
        throw new HttpError(409, "The sealed grades do not match the checkpoint");
      const tree = buildTree(grades.map((grade) => grade.leaf_hash));
      if (tree.at(-1)![0]!.toString("hex") !== confirmation.root_hash)
        throw new HttpError(409, "The sealed grades do not match the checkpoint");
      const key = await activeSigningKey(db, universityId);
      await db.execute("INSERT INTO CHECKPOINT_RECOVERY (checkpoint_id, public_key, signature) VALUES (?, ?, ?)",
        [checkpointId, key.publicKeyHex, signCheckpoint(fields, key.privateKey)]);
      return fields;
    });
  }, publisherPool);
}
