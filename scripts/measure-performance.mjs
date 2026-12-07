import { createHash, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import mysql from "mysql2/promise";
import { dbConfig, universityKey } from "./db-setup.mjs";
import { buildTree } from "../server/src/merkle.ts";

// Read the actual route SQL so the benchmark follows changes to the app.
function appSql(file, prefix) {
  const source = readFileSync(new URL(`../server/src/${file}.ts`, import.meta.url), "utf8");
  const start = source.indexOf(prefix);
  const quote = source[start - 1];
  if (start < 0 || !['"', "`"].includes(quote)) throw new Error(`SQL not found in ${file}: ${prefix}`);
  return source.slice(start, source.indexOf(quote, start)).replace(
    /\$\{termOrder\("([^"]+)"(?:, "(ASC|DESC)")?\)\}/g,
    (_, column, direction = "ASC") =>
      `CAST(SUBSTRING_INDEX(${column}, ' ', -1) AS UNSIGNED) ${direction}, CASE SUBSTRING_INDEX(${column}, ' ', 1) WHEN 'Winter' THEN 1 WHEN 'Spring' THEN 2 WHEN 'Summer' THEN 3 WHEN 'Fall' THEN 4 WHEN 'Autumn' THEN 4 ELSE 5 END ${direction}`,
  );
}

const config = dbConfig();
if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1"].includes(config.host)) {
  throw new Error("The benchmark requires a local, non-production database");
}
const db = await mysql.createConnection(config);

async function measure(name, sql, params, { explain = sql, write = false, dmlPlan = false } = {}) {
  const formatted = mysql.format(sql, params);
  const [plan] = await db.query(`EXPLAIN ANALYZE ${explain}`, params);
  if (dmlPlan) {
    const [dml] = await db.query(`EXPLAIN FORMAT=JSON ${sql}`, params);
    plan.push(...dml);
  }
  const samples = [];
  for (let iteration = 0; iteration < 6; iteration++) {
    if (write) await db.beginTransaction();
    await db.query(formatted);
    const [[sample]] = await db.query(
      `SELECT ROWS_EXAMINED AS examined, TIMER_WAIT / 1e9 AS ms
       FROM performance_schema.events_statements_history
       WHERE THREAD_ID = PS_CURRENT_THREAD_ID() AND LEFT(SQL_TEXT, 100) = LEFT(?, 100)
       ORDER BY EVENT_ID DESC LIMIT 1`,
      [formatted],
    );
    if (write) await db.rollback();
    if (!sample) throw new Error(`No Performance Schema statement event for ${name}`);
    if (iteration) samples.push({ examined: Number(sample.examined), ms: Number(sample.ms) });
  }
  samples.sort((a, b) => a.ms - b.ms);
  return { name, ...samples[2], plan: plan.map((row) => row.EXPLAIN).join("\n") };
}

try {
  const id = 1_000_000;
  const [[student]] = await db.query(
    `SELECT a.user_id, s.university_id FROM APP_USER a JOIN STUDENT s USING (student_id)
     WHERE s.student_id = ?`, [id],
  );
  if (!student) throw new Error("Run db:scale first");
  const { user_id: user, university_id: uni } = student;
  const term = "Spring 2027";
  const pendingTerm = "Fall 2030";
  const tokenHash = createHash("sha256").update(`sigil-scale-proof:${id}`).digest("hex");
  const ledger = appSql("routes/registrar", "SELECT g.grade_id, g.recorded_at");
  const registry = appSql("routes/public", "SELECT u.university_id, u.name AS university_name");
  const dedupe = appSql("routes/public", "INSERT INTO PROOF_VIEW (proof_id, outcome)");
  const dedupeRead = "SELECT 1 FROM PROOF_VIEW WHERE proof_id = ? AND outcome = ? AND viewed_at > NOW() - INTERVAL 1 MINUTE LIMIT 1";
  const expiry = "UPDATE DISCLOSURE_PROOF SET status = 'expired' WHERE status = 'active' AND expires_at <= NOW()";
  const expiryRead = expiry.replace("UPDATE DISCLOSURE_PROOF SET status = 'expired'", "SELECT proof_id FROM DISCLOSURE_PROOF");
  const leaves = appSql("publish", "SELECT g.leaf_hash FROM GRADE g");
  const cursor = "SELECT leaf_hash FROM GRADE WHERE checkpoint_id = ? ORDER BY leaf_index";
  const pending = "FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id WHERE g.checkpoint_id IS NULL AND c.university_id = ? AND c.term = ?";
  const ledgerParams = (term = null, q = null, type = null) =>
    [uni, term, term, ...Array(6).fill(q ? `%${q}%` : null), q, type, type];

  // Keep both branches of the dedupe predicate repeatable without changing the fixture.
  const miss = [id, "Fresh outcome", id, "Fresh outcome"];
  const hit = [id, "Benchmark outcome", id, "Benchmark outcome"];
  const [[{ epoch }]] = await db.query("SELECT UNIX_TIMESTAMP() AS epoch");
  const cases = [
    ["Login", appSql("auth", "SELECT a.user_id, a.username"), [`scale${id}`]],
    ["currentUser", appSql("auth", "SELECT role, student_id"), [user]],
    ["Session store, lookup", "SELECT data, expires FROM sessions WHERE session_id = ?", ["sigil-scale-0"]],
    ["Session store, expiry sweep", "DELETE FROM sessions WHERE expires < ?", [epoch],
      { explain: "SELECT session_id FROM sessions WHERE expires < ?", write: true, dmlPlan: true }],
    ["Student transcript", appSql("routes/student", "SELECT c.course_id, c.course_code"), [id]],
    ["Instructor roster", appSql("routes/instructor", "SELECT s.student_id, s.netid"), [id]],
    ["Ledger, unfiltered (all five UI sorts and CSV)", ledger, ledgerParams()],
    ["Ledger, term", ledger, ledgerParams(term)],
    ...[["NetID", "scale1000100"], ["first name", "Scale5"], ["last name", "Student14"],
      ["full name", "Scale5 Student5"], ["course", "SYN-100"], ["grade ID", String(id)]]
      .map(([label, q]) => [`Ledger, search ${label}`, ledger, ledgerParams(null, q)]),
    ...["Original", "Correction", "Superseded"]
      .map((type) => [`Ledger, type ${type}`, ledger, ledgerParams(null, null, type)]),
    ["Ledger, term + search + type", ledger, ledgerParams(term, "SYN-10", "Original")],
    ["Registry, all", registry, [null, null, null, null, null, [0]]],
    ["Registry, university", registry, [uni, uni, null, null, null, [0]]],
    ["Registry, term", registry, [null, null, term, term, null, [0]]],
    ["Registry, university + term", registry, [uni, uni, term, term, null, [0]]],
    ["Registry, IDs", registry, [null, null, null, null, 1, [id, id + 1]]],
    ["Proof lookup, token", appSql("routes/public", "SELECT dp.proof_id, v.organization_name"), [tokenHash]],
    ["Proof lookup, disclosed grades", appSql("routes/public", "SELECT g.grade_id, g.student_id, g.course_id"), [id]],
    ["is_proof_valid (function)", "SELECT is_proof_valid(?) AS ok", [id]],
    ["is_proof_valid, proof row", "SELECT student_id, status, expires_at FROM DISCLOSURE_PROOF WHERE proof_id = ?", [id]],
    ["is_proof_valid, count", "SELECT COUNT(*) FROM DISCLOSED_GRADE WHERE proof_id = ?", [id]],
    ["is_proof_valid, bad grades", `SELECT COUNT(*) FROM DISCLOSED_GRADE dg JOIN GRADE g ON g.grade_id = dg.grade_id
       WHERE dg.proof_id = ? AND (g.student_id <> ? OR g.checkpoint_id IS NULL
       OR EXISTS (SELECT 1 FROM GRADE newer WHERE newer.supersedes_grade_id = g.grade_id))`, [id, id]],
    ["PROOF_VIEW dedupe, new", dedupe, miss, { write: true }],
    ["PROOF_VIEW dedupe, repeat", dedupe, hit, { write: true }],
    ["PROOF_VIEW dedupe, range probe", dedupeRead, hit.slice(0, 2)],
    ["Notification job", appSql("jobs", "SELECT n.notification_id, n.kind"), [20]],
    ["Notification claim", appSql("jobs", "UPDATE NOTIFICATION SET sent_at = NOW()"), ["log", 100],
      { explain: "SELECT notification_id FROM NOTIFICATION WHERE ? IS NOT NULL AND notification_id = ? AND sent_at IS NULL", write: true, dmlPlan: true }],
    ["expire_proofs (call)", "CALL expire_proofs()", [], { explain: expiryRead, write: true }],
    ["expire_proofs, update", expiry, [], { explain: expiryRead, write: true, dmlPlan: true }],
    ["Publish, pending leaves", leaves, [uni, pendingTerm]],
    ["Publish, pending count", `SELECT COUNT(*) ${pending}`, [uni, pendingTerm]],
    ["Publish, pending count in sealed term", `SELECT COUNT(*) ${pending}`, [uni, term]],
    ["Publish, seal candidates", `SELECT g.grade_id ${pending} ORDER BY g.grade_id`, [uni, pendingTerm]],
    ["Publish, legacy next minimum", `SELECT MIN(g.grade_id) ${pending}`, [uni, pendingTerm]],
    ["Publish / proof tree, checkpoint leaf scan", cursor, [id]],
    ["Publish, merkle_root_of (function)", "SELECT merkle_root_of(?)", [id], { explain: cursor }],
  ];

  for (const args of cases) {
    if (!args[0].startsWith("PROOF_VIEW dedupe")) {
      console.log(JSON.stringify(await measure(...args)));
      continue;
    }
    // Refresh the staged view immediately before the hit and remove only that row.
    const [view] = await db.query("INSERT INTO PROOF_VIEW (proof_id, outcome) VALUES (?, ?)", hit.slice(0, 2));
    try {
      console.log(JSON.stringify(await measure(...args)));
    } finally {
      await db.query("DELETE FROM PROOF_VIEW WHERE view_id = ?", [view.insertId]);
    }
  }

  // Optional end-to-end run. The procedure commits, so leave this for last.
  if (process.argv.includes("--publish")) {
    const [rows] = await db.query(leaves, [uni, pendingTerm]);
    const tree = buildTree(rows.map((row) => row.leaf_hash));
    const root = tree.at(-1)[0].toString("hex");
    const [[{ version }]] = await db.query(
      "SELECT COALESCE(MAX(version_no), 0) + 1 AS version FROM MERKLE_CHECKPOINT WHERE university_id = ? AND term = ?",
      [uni, pendingTerm],
    );
    const { privateKey } = universityKey(uni, process.env.SIGNING_SECRET || "sigil-demo-signing-secret");
    const signature = sign(null, Buffer.from(`sigil-checkpoint:v1|${uni}|${pendingTerm}|${version}|${root}|${rows.length}`), privateKey).toString("hex");
    const [[{ thread }]] = await db.query("SELECT PS_CURRENT_THREAD_ID() AS thread");
    const observer = await mysql.createConnection(config);
    const total = async () => {
      const [[stats]] = await observer.query(
        `SELECT SUM(VARIABLE_VALUE) AS requests FROM performance_schema.status_by_thread
         WHERE THREAD_ID = ? AND VARIABLE_NAME LIKE 'Handler_read%'`, [thread],
      );
      return Number(stats.requests);
    };
    try {
      const before = await total();
      const now = performance.now();
      const [[result]] = await db.query("CALL publish_checkpoint(?, ?, ?, ?)", [uni, pendingTerm, root, signature]);
      const ms = performance.now() - now;
      console.log(JSON.stringify({ name: "Publish, full procedure (one run)", ms, handlerReads: await total() - before,
        leaves: result[0].leaf_count }));
    } finally {
      await observer.end();
    }
  }
} finally {
  await db.end();
}
