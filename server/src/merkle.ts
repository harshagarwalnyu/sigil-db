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

// Builds every level once (leaves first, root last) so a proof with several grades
// from the same checkpoint doesn't rebuild the tree per grade.
export function buildTree(leavesHex: string[]): Buffer[][] {
  if (leavesHex.length === 0) throw new Error("Checkpoint has no leaves");
  let level: Buffer[] = leavesHex.map((h) => Buffer.from(h, "hex"));
  const levels: Buffer[][] = [];
  while (level.length > 1) {
    if (level.length % 2 === 1) level = [...level, level[level.length - 1]];
    levels.push(level);
    const next: Buffer[] = [];
    for (let k = 0; k < level.length; k += 2) next.push(parent(level[k], level[k + 1]));
    level = next;
  }
  levels.push(level);
  return levels;
}

// The sibling hashes needed to rebuild the root from leaf `index`.
export function merklePath(levels: Buffer[][], index: number): PathStep[] {
  if (index < 0 || index >= levels[0].length) throw new Error("Leaf index out of range");
  const path: PathStep[] = [];
  let i = index;
  for (const level of levels.slice(0, -1)) {
    const isLeft = i % 2 === 0;
    path.push({ hash: level[isLeft ? i + 1 : i - 1].toString("hex"), side: isLeft ? "right" : "left" });
    i = Math.floor(i / 2);
  }
  return path;
}
