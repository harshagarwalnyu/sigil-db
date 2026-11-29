// Publishing a checkpoint (screen 11): compute the root of a term's unpublished grades,
// sign it, and seal them with publish_checkpoint. A named MySQL lock makes this one
// publication at a time per university + term, so the signed version number and leaf
// set can't change between reading and sealing. The procedure re-checks the root too.
import { withActor } from "./db.js";
import { buildTree } from "./merkle.js";
import { signCheckpoint } from "./signing.js";
import { HttpError } from "./http.js";

export async function publishCheckpoint(actorUserId: number | null, universityId: number, term: string, expectedCount?: number) {
  return withActor(actorUserId, async (db) => {
    const lock = `sigil-publish:${universityId}:${term}`.slice(0, 64);
    const [[got]] = (await db.query("SELECT GET_LOCK(?, 10) AS ok", [lock])) as unknown as [{ ok: number }[]];
    if (!got?.ok) throw new HttpError(409, "Another publication for this term is running. Try again.");
    try {
      // Same order publish_checkpoint seals them in: grade_id ascending.
      const [leaves] = (await db.query(
        `SELECT g.leaf_hash FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
         WHERE g.checkpoint_id IS NULL AND c.university_id = ? AND c.term = ?
         ORDER BY g.grade_id`,
        [universityId, term],
      )) as unknown as [{ leaf_hash: string }[]];
      if (leaves.length === 0) throw new HttpError(400, "No unpublished grades for this term");
      // The registrar confirmed a number of grades; if more arrived since, ask again.
      if (expectedCount !== undefined && leaves.length !== expectedCount)
        throw new HttpError(409, `${leaves.length} grades are waiting now, not ${expectedCount}. Review the term and confirm again.`);
      const [[v]] = (await db.query(
        "SELECT COALESCE(MAX(version_no), 0) + 1 AS next FROM MERKLE_CHECKPOINT WHERE university_id = ? AND term = ?",
        [universityId, term],
      )) as unknown as [{ next: number }[]];
      const tree = buildTree(leaves.map((l) => l.leaf_hash));
      const fields = {
        university_id: universityId,
        term,
        version_no: Number(v!.next),
        root_hash: tree[tree.length - 1]![0]!.toString("hex"),
        leaf_count: leaves.length,
      };
      await db.query("CALL publish_checkpoint(?, ?, ?, ?)", [universityId, term, fields.root_hash, signCheckpoint(fields)]);
      return fields;
    } finally {
      await db.query("SELECT RELEASE_LOCK(?)", [lock]);
    }
  });
}
