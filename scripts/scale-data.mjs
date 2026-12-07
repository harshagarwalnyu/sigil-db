import { createHash, sign } from "node:crypto";
import { parseArgs } from "node:util";
import mysql from "mysql2/promise";
import { buildTree } from "../server/src/merkle.ts";
import { dbConfig, universityKey } from "./db-setup.mjs";

const FIRST_ID = 1_000_000;
const TERMS = ["Spring 2027", "Fall 2027", "Spring 2028", "Fall 2028",
  "Spring 2029", "Fall 2029", "Spring 2030", "Fall 2030"];
const LETTERS = ["A", "A-", "B+", "B", "C+", "C", "D", "F"];
const BATCH_SIZE = 500;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

// Explicit IDs make the fixture reproducible and keep it apart from demo data.
// Each batch still runs every FK, CHECK and trigger.
async function insert(db, table, columns, rows) {
  for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
    await db.query(`INSERT INTO ${table} (${columns}) VALUES ?`, [rows.slice(offset, offset + BATCH_SIZE)]);
  }
}

async function load(db, count) {
  const [[lock]] = await db.query("SELECT GET_LOCK('sigil-scale-data', 0) AS ok");
  if (!lock.ok) throw new Error("A scale load is already running");
  await db.beginTransaction();
  const [[{ occupied }]] = await db.query("SELECT EXISTS(SELECT 1 FROM STUDENT WHERE student_id >= ?) AS occupied", [FIRST_ID]);
  if (occupied) throw new Error("Synthetic ID range is occupied. Use a fresh db:setup database.");
  const [universities] = await db.query("SELECT university_id, public_key FROM UNIVERSITY ORDER BY university_id LIMIT 10");
  const [verifiers] = await db.query("SELECT verifier_id FROM VERIFIER ORDER BY verifier_id LIMIT 10");
  const [[demoUser]] = await db.query("SELECT password_hash FROM APP_USER WHERE username = 'student1'");
  if (universities.length !== 10 || !verifiers.length || !demoUser) {
    throw new Error("Run db:setup before loading scale data");
  }
  const secret = process.env.SIGNING_SECRET || "sigil-demo-signing-secret";
  const students = [];
  const instructors = [];
  const courses = [];
  const accounts = [];
  const enrollments = [];
  const gradeLayers = [[], [], []];
  const proofCandidates = [];
  const groups = new Map();
  for (const [u, university] of universities.entries()) {
    university.key = universityKey(university.university_id, secret);
    if (university.key.publicKeyHex !== university.public_key.toLowerCase()) {
      throw new Error("Use the same SIGNING_SECRET used for db:setup");
    }
    for (let i = 0; i < 100; i++) {
      const id = FIRST_ID + u * 100 + i;
      instructors.push([id, university.university_id, "Synthetic", `Instructor ${id}`, `i${id}@scale.invalid`]);
      accounts.push([`scale-instructor-${id}`, demoUser.password_hash, "instructor", null, id]);
    }
    for (const [t, term] of TERMS.entries()) {
      for (let k = 0; k < 50; k++) {
        const slot = t * 50 + k;
        const id = FIRST_ID + u * 400 + slot;
        const instructor = FIRST_ID + u * 100 + slot % 100;
        courses.push([id, instructor, `SYN-${100 + k}`, `Synthetic course ${k}`, 3, term, "001", "2031-01-01"]);
      }
    }
  }

  let nextGrade = FIRST_ID;
  function grade(layer, studentId, courseId, termIndex, university, letter, older = null) {
    const id = nextGrade++;
    const salt = sha256(`sigil-scale-salt:${id}`);
    // UTF-8 encoding of the trigger's SHA2(CONCAT_WS('|', ...), 256).
    const hash = sha256([id, studentId, courseId, letter, salt].join("|"));
    const row = [id, studentId, courseId, older?.[0] ?? null, letter, salt, hash,
      older ? "Synthetic correction" : null, null, null, `2026-01-${String(1 + id % 28).padStart(2, "0")} 12:00:00`];
    gradeLayers[layer].push(row);
    if (termIndex < TERMS.length - 1) {
      if (!groups.has(university)) groups.set(university, new Map());
      const terms = groups.get(university);
      if (!terms.has(termIndex)) terms.set(termIndex, []);
      terms.get(termIndex).push(row);
    }
    return row;
  }

  for (let i = 0; i < count; i++) {
    const u = i % universities.length;
    const local = Math.floor(i / universities.length);
    const id = FIRST_ID + i;
    const university = universities[u];
    students.push([id, university.university_id, `Scale${local % 73}`, `Student${local % 113}`,
      `s${id}@scale.invalid`, "2002-01-01", `scale${id}`, String(id).padStart(9, "0")]);
    accounts.push([`scale${id}`, demoUser.password_hash, "student", id, null]);
    const current = [];
    for (let j = 0; j < 6; j++) {
      const term = (local + j) % TERMS.length;
      const slot = (local * 17 + Math.floor(local / 8) + j * 11) % 50;
      const course = FIRST_ID + u * 400 + term * 50 + slot;
      enrollments.push([id, course, "2026-01-01"]);
      if (j >= (local % 10 < 7 ? 5 : 4)) continue;
      let letter = (local * 3 + j) % LETTERS.length;
      let latest = grade(0, id, course, term, university, LETTERS[letter]);
      if (j === 0 && local % 5 === 0) {
        latest = grade(1, id, course, term, university, LETTERS[++letter % LETTERS.length], latest);
        if (local % 10 === 0) {
          latest = grade(2, id, course, term, university, LETTERS[++letter % LETTERS.length], latest);
        }
      }
      if (term < TERMS.length - 1) current.push(latest[0]);
    }
    proofCandidates.push(current);
  }

  await insert(db, "INSTRUCTOR", "instructor_id, university_id, first_name, last_name, email", instructors);
  await insert(db, "COURSE", "course_id, instructor_id, course_code, title, credit_hours, term, section, submission_deadline", courses);
  await insert(db, "STUDENT", "student_id, university_id, first_name, last_name, email, date_of_birth, netid, student_number", students);
  await insert(db, "APP_USER", "username, password_hash, role, student_id, instructor_id", accounts);
  await insert(db, "ENROLLMENT", "student_id, course_id, enrolled_at", enrollments);

  // Bulk equivalent of publication for this isolated dataset: later terms are
  // open; completed terms have roots over grade IDs ascending. Insert checkpoints
  // and their sealed leaves in one transaction, then ask MySQL to recompute them.
  const checkpoints = [];
  for (const [university, terms] of groups) {
    for (const [termIndex, rows] of terms) {
      const term = TERMS[termIndex];
      const checkpoint = FIRST_ID + checkpoints.length;
      const tree = buildTree(rows.map((row, index) => {
        row[8] = checkpoint;
        row[9] = index;
        return row[6];
      }));
      const root = tree.at(-1)[0].toString("hex");
      const message = `sigil-checkpoint:v1|${university.university_id}|${term}|1|${root}|${rows.length}`;
      const signature = sign(null, Buffer.from(message), university.key.privateKey).toString("hex");
      checkpoints.push([checkpoint, university.university_id, term, 1, root, rows.length, signature, "2026-01-29"]);
    }
  }
  await insert(db, "MERKLE_CHECKPOINT", "checkpoint_id, university_id, term, version_no, root_hash, leaf_count, signature, published_at", checkpoints);
  const gradeColumns = "grade_id, student_id, course_id, supersedes_grade_id, letter_grade, salt, leaf_hash, change_reason, checkpoint_id, leaf_index, recorded_at";
  for (const rows of gradeLayers) await insert(db, "GRADE", gradeColumns, rows);
  for (const [id, , , , root, count] of checkpoints) {
    const [[actual]] = await db.query(
      "SELECT merkle_root_of(?) AS root, (SELECT COUNT(*) FROM GRADE WHERE checkpoint_id = ?) AS n", [id, id],
    );
    if (actual.root !== root || Number(actual.n) !== count) throw new Error(`Checkpoint ${id} failed validation`);
  }
  console.log(`Loaded ${nextGrade - FIRST_ID} grades and verified ${checkpoints.length} Merkle roots.`);

  const [[{ epoch }]] = await db.query("SELECT UNIX_TIMESTAMP() AS epoch");
  const date = (seconds) => new Date((epoch + seconds) * 1000).toISOString().slice(0, 19).replace("T", " ");
  const proofs = [];
  const disclosures = [];
  const proofCount = Math.floor(count * 1.5);
  for (let i = 0; i < proofCount; i++) {
    const student = i % count;
    const id = FIRST_ID + i;
    const status = i % 100 === 3 ? "revoked" : "active";
    proofs.push([id, FIRST_ID + student, verifiers[i % verifiers.length].verifier_id, status,
      date(-86400 * 60), date(i % 100 === 2 ? -86400 : 86400 * 30), sha256(`sigil-scale-proof:${id}`),
      status === "revoked" ? date(-86400 * 2) : null]);
    for (const gradeId of proofCandidates[student].slice(0, 2)) disclosures.push([id, gradeId]);
  }
  await insert(db, "DISCLOSURE_PROOF", "proof_id, student_id, verifier_id, status, created_at, expires_at, share_token, revoked_at", proofs);
  await insert(db, "DISCLOSED_GRADE", "proof_id, grade_id", disclosures);
  const [[proof]] = await db.query("SELECT is_proof_valid(?) AS ok", [FIRST_ID]);
  if (!proof.ok) throw new Error("Synthetic proof failed validation");
  const views = Array.from({ length: count * 10 }, (_, i) => [
    FIRST_ID + i % proofCount, date(-60 * (2 + Math.floor(i / proofCount))), "Valid",
  ]);
  await insert(db, "PROOF_VIEW", "proof_id, viewed_at, outcome", views);

  await db.query(`UPDATE NOTIFICATION SET sent_at = NOW(), channel = 'log'
    WHERE grade_id >= ? AND notification_id % 100 <> 0`, [FIRST_ID]);
  const [[{ auditCount }]] = await db.query("SELECT COUNT(*) AS auditCount FROM AUDIT_LOG");
  const [studentAccounts] = await db.query("SELECT user_id FROM APP_USER WHERE student_id >= ? ORDER BY student_id", [FIRST_ID]);
  const audit = Array.from({ length: Math.max(0, count * 15 - Number(auditCount)) }, (_, i) => {
    const { user_id } = studentAccounts[i % count];
    return [date(-i), user_id, "login_succeeded", "APP_USER", user_id];
  });
  await insert(db, "AUDIT_LOG", "occurred_at, actor_user_id, action, entity, entity_id", audit);
  const sessions = Array.from({ length: count }, (_, i) => [
    `sigil-scale-${i}`, epoch + (i % 100 === 0 ? -86400 : 86400 * 7), "{}",
  ]);
  await insert(db, "sessions", "session_id, expires, data", sessions);
  await db.commit();
  console.log(`Loaded ${count} students, ${enrollments.length} enrollments, ${proofCount} proofs and ${views.length} views.`);
}

async function main() {
  const { values } = parseArgs({ options: { students: { type: "string", default: "20000" } } });
  const count = Number(values.students);
  const config = dbConfig();
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1"].includes(config.host)) {
    throw new Error("Scale data requires a local, non-production database");
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > 50_000) {
    throw new Error("--students must be an integer from 1 to 50000");
  }
  const db = await mysql.createConnection({ ...config, timezone: "Z" });
  try {
    await db.query("SET time_zone = '+00:00'");
    await load(db, count);
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    await db.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
