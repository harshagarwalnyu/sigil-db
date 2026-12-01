// Ed25519 signatures on Merkle checkpoints, so a verifier can check that a root really
// came from the university and was not swapped in our registry.
//
// Each university's key pair is derived from SIGNING_SECRET (HKDF-SHA256), so no private
// key is ever stored in the database or the repo. scripts/db-setup.mjs uses the same
// derivation to sign the seed checkpoints; keep the two in step.
import { createPrivateKey, createPublicKey, hkdfSync, sign, verify, type KeyObject } from "node:crypto";
import { config } from "./config.js";

// DER header that turns a 32-byte Ed25519 seed into a PKCS#8 private key.
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
// DER header of an Ed25519 SubjectPublicKeyInfo (followed by the raw 32-byte key).
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface CheckpointFields {
  university_id: number;
  term: string;
  version_no: number;
  root_hash: string;
  leaf_count: number;
}

// The exact bytes that get signed. The browser rebuilds this string to verify.
export function checkpointMessage(c: CheckpointFields): string {
  return `sigil-checkpoint:v1|${c.university_id}|${c.term}|${c.version_no}|${c.root_hash.toLowerCase()}|${c.leaf_count}`;
}

export function universityKey(universityId: number, secret = config.signingSecret) {
  const seed = Buffer.from(hkdfSync("sha256", secret, "sigil", `university-key:${universityId}`, 32));
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" });
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return { privateKey, publicKeyHex: Buffer.from(spki).subarray(-32).toString("hex") };
}

export function signCheckpoint(c: CheckpointFields, privateKey?: KeyObject): string {
  const key = privateKey ?? universityKey(c.university_id).privateKey;
  return sign(null, Buffer.from(checkpointMessage(c), "utf8"), key).toString("hex");
}

export function verifyCheckpoint(c: CheckpointFields, publicKeyHex: string, signatureHex: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(publicKeyHex) || !/^[0-9a-f]{128}$/i.test(signatureHex)) return false;
  const key = createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(publicKeyHex, "hex")]),
    format: "der",
    type: "spki",
  });
  return verify(null, Buffer.from(checkpointMessage(c), "utf8"), key, Buffer.from(signatureHex, "hex"));
}

export function checkpointSignature(c: CheckpointFields & {
  public_key: string | null;
  signature: string;
  recovery_key: string | null;
  recovery_signature: string | null;
}) {
  if (verifyCheckpoint(c, c.public_key ?? "", c.signature))
    return { public_key: c.public_key!, signature: c.signature };
  if (c.recovery_key && c.recovery_signature && verifyCheckpoint(c, c.recovery_key, c.recovery_signature))
    return { public_key: c.recovery_key, signature: c.recovery_signature };
  return null;
}
