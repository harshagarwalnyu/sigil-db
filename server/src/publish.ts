// Publishing a checkpoint (screen 11): compute the root of a term's unpublished grades,
// sign it, and seal them with publish_checkpoint. A named MySQL lock makes this one
// publication at a time per university + term, so the signed version number and leaf
// set can't change between reading and sealing. The procedure re-checks the root too.
import { publisherPool, withActor, withLock } from "./db.js";
import { buildTree } from "./merkle.js";
import { signCheckpoint, verifyCheckpoint } from "./signing.js";
import { HttpError } from "./http.js";

export async function publishCheckpoint(actorUserId: number | null, universityId: number, term: string, expectedCount?: number, expectedVersion?: number) {
  return withActor(actorUserId, async (db) => {
    const lock = `sigil-publish:${universityId}:${term}`.slice(0, 64);
    const [[got]] = (await db.query("SELECT GET_LOCK(?, 10) AS ok", [lock])) as unknown as [{ ok: number }[]];
    if (!got?.ok) throw new HttpError(409, "Another publication for this term is in progress. Try again.");
    try {
      // Grade writers hold this lock too, so no grade can arrive between the count and the seal.
      return await withLock(db, "sigil-ids:grade", async () => {
      // Same order publish_checkpoint seals them in: grade_id ascending.
      const [leaves] = (await db.query(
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
      const [[v]] = (await db.query(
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
      // The signature must check out against the public key verifiers already have. If
      // SIGNING_SECRET changed after setup, sealing would make a checkpoint nobody can verify.
      const signature = signCheckpoint(fields);
      const [[uni]] = (await db.query("SELECT public_key FROM UNIVERSITY WHERE university_id = ?", [
        universityId,
      ])) as unknown as [{ public_key: string | null }[]];
      if (!uni?.public_key || !verifyCheckpoint(fields, uni.public_key, signature))
        throw new HttpError(409, "The signing key does not match the university's published key. Nothing was published.");
      await db.query("CALL publish_checkpoint(?, ?, ?, ?)", [universityId, fields.term, fields.root_hash, signature]);
      return fields;
      });
    } finally {
      await db.query("SELECT RELEASE_LOCK(?)", [lock]).catch(() => db.destroy());
    }
  }, publisherPool);
}
