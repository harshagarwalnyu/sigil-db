// Runs the grade and checkpoint checks in the verifier's browser:
// 1. re-hash the disclosed grade fields -> must equal the grade's leaf hash
// 2. walk the sibling hashes up the tree -> must equal the checkpoint's root hash
// 3. that root must be the one listed in the public checkpoint registry
// 4. the checkpoint's Ed25519 signature must verify against the university's public key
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
  published_at?: string;
  merkle_path: PathStep[];
  // Signed checkpoint fields; older servers may not send them yet.
  university_id?: number;
  checkpoint_term?: string;
  leaf_count?: number;
  version_no?: number;
  public_key?: string;
}

export interface PublishedCheckpoint {
  checkpoint_id: number;
  university_id: number;
  term: string;
  root_hash: string;
  leaf_count: number;
  version_no: number;
  signature: string;
  published_at: string;
  public_key: string | null;
}

export type SignatureCheck = "valid" | "invalid" | "untrusted" | "demo" | "unsupported";
export type IssuerKeys = Readonly<Record<number, string | readonly string[]>>;

export interface GradeCheck {
  leafOk: boolean;
  pathOk: boolean;
  registryOk: boolean;
  signature: SignatureCheck;
  keyFingerprint: string | null; // first 16 hex of SHA-256(public key)
}

const hex = (bytes: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

const HASH = /^[0-9a-f]{64}$/i;
const KEY = /^[0-9a-f]{64}$/i; // raw 32-byte Ed25519 public key
const SIG = /^[0-9a-f]{128}$/i; // 64-byte Ed25519 signature

function bytesFromHex(h: string): Uint8Array {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function fromHex(h: string): Uint8Array {
  if (!HASH.test(h)) throw new Error("Malformed hash in proof");
  return bytesFromHex(h);
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
}

// The exact bytes the university signs when it seals a checkpoint.
export function signedMessage(g: DisclosedGrade): string {
  return `sigil-checkpoint:v1|${g.university_id}|${g.checkpoint_term}|${g.version_no}|${g.root_hash.toLowerCase()}|${g.leaf_count}`;
}

export async function keyFingerprint(publicKey: string | undefined): Promise<string | null> {
  if (!publicKey || !KEY.test(publicKey)) return null;
  return hex(await sha256(bytesFromHex(publicKey))).slice(0, 16);
}

export async function checkSignature(g: DisclosedGrade, registryKey?: string | null, pin?: string | readonly string[]): Promise<SignatureCheck> {
  // Our seed data uses placeholder signatures, so we say so instead of pretending.
  if (typeof g.signature === "string" && g.signature.startsWith("DEMO-ONLY")) return "demo";
  const missing =
    typeof g.university_id !== "number" ||
    typeof g.checkpoint_term !== "string" ||
    typeof g.leaf_count !== "number" ||
    typeof g.version_no !== "number" ||
    typeof registryKey !== "string" ||
    typeof g.signature !== "string";
  if (missing) return "unsupported";
  // Present but malformed: that's a bad signature, not a missing one.
  if (!KEY.test(registryKey) || !SIG.test(g.signature)) return "invalid";

  if (pin !== undefined && ![pin].flat().some((key) =>
    typeof key === "string" && KEY.test(key) && key.toLowerCase() === registryKey.toLowerCase())) return "invalid";
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("raw", bytesFromHex(registryKey) as BufferSource, { name: "Ed25519" }, false, [
      "verify",
    ]);
  } catch {
    return "unsupported"; // this browser has no Ed25519 in WebCrypto
  }
  try {
    const ok = await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      bytesFromHex(g.signature) as BufferSource,
      new TextEncoder().encode(signedMessage(g)) as BufferSource,
    );
    return ok ? "valid" : "invalid";
  } catch {
    return "unsupported";
  }
}

export async function checkGrade(
  g: DisclosedGrade,
  registry: Map<number, PublishedCheckpoint>,
  issuerKeys?: IssuerKeys,
): Promise<GradeCheck> {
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
  const published = registry.get(g.checkpoint_id);
  const registryOk = !!published && published.university_id === g.university_id &&
    published.term === g.checkpoint_term && published.version_no === g.version_no &&
    published.leaf_count === g.leaf_count && published.root_hash.toLowerCase() === g.root_hash.toLowerCase() &&
    published.signature === g.signature && published.published_at === g.published_at &&
    typeof published.public_key === "string" && typeof g.public_key === "string" &&
    published.public_key.toLowerCase() === g.public_key.toLowerCase();

  const pinnedKey = g.university_id === undefined ? undefined : issuerKeys?.[g.university_id];
  const registryKey = published?.public_key;
  const [checked, fingerprint] = await Promise.all([checkSignature(g, registryKey, pinnedKey), keyFingerprint(registryKey ?? undefined)]);
  const signature = checked === "valid" && pinnedKey === undefined ? "untrusted" : checked;
  return { leafOk, pathOk, registryOk, signature, keyFingerprint: fingerprint };
}
