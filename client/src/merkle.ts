// Runs in the verifier's browser, so the result doesn't depend on trusting our server:
// 1. re-hash the disclosed grade fields -> must equal the grade's leaf hash
// 2. walk the sibling hashes up the tree -> must equal the checkpoint's root hash
// 3. that root must be the one listed in the public checkpoint registry
// Same tree rules as publish_checkpoint: parent = SHA-256(left bytes || right bytes).

export interface PathStep {
  hash: string;
  side: "left" | "right";
}

export interface DisclosedGrade {
  grade_id: number;
  student_id: number;
  course_id: number;
  letter_grade: string;
  salt: string;
  leaf_hash: string;
  root_hash: string;
  checkpoint_id: number;
  signature: string;
  merkle_path: PathStep[];
}

export interface GradeCheck {
  leafOk: boolean;
  pathOk: boolean;
  registryOk: boolean;
  signature: "demo" | "unchecked";
}

const hex = (bytes: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

const HASH = /^[0-9a-f]{64}$/i;

function fromHex(h: string): Uint8Array {
  if (!HASH.test(h)) throw new Error("Malformed hash in proof");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
}

export async function checkGrade(g: DisclosedGrade, publishedRoots: Map<number, string>): Promise<GradeCheck> {
  // Same field order and separator as the database: CONCAT_WS('|', grade_id, student_id, course_id, letter_grade, salt)
  const payload = [g.grade_id, g.student_id, g.course_id, g.letter_grade, g.salt].join("|");
  const leaf = await sha256(new TextEncoder().encode(payload));
  const leafOk = hex(leaf) === g.leaf_hash.toLowerCase();

  let running = fromHex(g.leaf_hash);
  for (const step of g.merkle_path) {
    if (step.side !== "left" && step.side !== "right") throw new Error("Malformed proof path");
    const sibling = fromHex(step.hash);
    const joined = new Uint8Array(64);
    if (step.side === "left") {
      joined.set(sibling, 0);
      joined.set(running, 32);
    } else {
      joined.set(running, 0);
      joined.set(sibling, 32);
    }
    running = await sha256(joined);
  }
  const pathOk = hex(running) === g.root_hash.toLowerCase();
  const registryOk = publishedRoots.get(g.checkpoint_id)?.toLowerCase() === g.root_hash.toLowerCase();

  // Our seed data uses placeholder signatures, so we say so instead of pretending.
  const signature = g.signature.startsWith("DEMO-ONLY") ? "demo" : "unchecked";
  return { leafOk, pathOk, registryOk, signature };
}
