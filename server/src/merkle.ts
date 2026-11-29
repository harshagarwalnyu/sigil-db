// Merkle proof paths, using the same tree rules as publish_checkpoint and
// scripts/check_seed.py: leaves are the 32-byte grade hashes in leaf_index order,
// an odd level repeats its last node, and parent = SHA-256(left bytes || right bytes).
import { createHash } from "node:crypto";

export interface PathStep {
  hash: string; // sibling hash, hex
  side: "left" | "right"; // where the sibling sits next to the running hash
}

function parent(left: Buffer, right: Buffer): Buffer {
  return createHash("sha256").update(Buffer.concat([left, right])).digest();
}

// Returns the sibling hashes needed to rebuild the root from leaves[index],
// plus the root itself, so the caller can double-check the stored root_hash.
export function merklePath(leavesHex: string[], index: number): { path: PathStep[]; root: string } {
  if (index < 0 || index >= leavesHex.length) throw new Error("Leaf index out of range");
  let level: Buffer[] = leavesHex.map((h) => Buffer.from(h, "hex"));
  let i = index;
  const path: PathStep[] = [];
  while (level.length > 1) {
    if (level.length % 2 === 1) level = [...level, level[level.length - 1]];
    const isLeft = i % 2 === 0;
    path.push({ hash: level[isLeft ? i + 1 : i - 1].toString("hex"), side: isLeft ? "right" : "left" });
    const next: Buffer[] = [];
    for (let k = 0; k < level.length; k += 2) next.push(parent(level[k], level[k + 1]));
    level = next;
    i = Math.floor(i / 2);
  }
  return { path, root: level[0].toString("hex") };
}
