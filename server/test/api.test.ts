// API + database tests. Needs a MySQL loaded with `npm run db:setup` and DB_* env vars.
// They change data (lockouts, a publication), so run them on a throwaway database.
import request from "supertest";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { connect as connectSocket, createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { formatProofActivity } from "../../client/src/pages/StudentProofs";
import { proofCheckDelay } from "../../client/src/pages/Verify";
import { checkGrade, type PublishedCheckpoint } from "../../client/src/merkle";
import { checkSubmissionTarget, dbSslOptions as setupSslOptions, expand, signSeedCheckpoints, splitStatements, upgradeExisting } from "../../scripts/db-setup.mjs";
import { createApp } from "../src/app.js";
import { config, DEMO_SIGNING_SECRET } from "../src/config.js";
import { dbSslOptions, pool, query } from "../src/db.js";
import { deliverNotifications, expireProofs, reapLoginAttempts } from "../src/jobs.js";
import { publishCheckpoint } from "../src/publish.js";
import { checkpointMessage, signCheckpoint, universityKey, verifyCheckpoint } from "../src/signing.js";

const app = createApp({ loginRateLimit: 1000 });
const demoPassword = (username: string) => [username, "demo"].join("-");

async function signIn(username: string) {
  // Browsers send Origin on every write; the CSRF guard needs it once a session cookie exists.
  const agent = request.agent(app).set("Origin", "http://127.0.0.1");
  const res = await agent.post("/api/auth/login").send({ username, password: demoPassword(username) });
  expect(res.status).toBe(200);
  return agent;
}

beforeAll(async () => {
  // Seed expiry dates are fixed; keep demo proof 1 valid whatever today's date is.
  await query("UPDATE DISCLOSURE_PROOF SET expires_at = NOW() + INTERVAL 30 DAY, status = 'active' WHERE proof_id = 1");
});

afterAll(async () => {
  await pool.end();
});

describe("basics", () => {
  it("answers health checks with a request id", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers["x-request-id"]).toMatch(/^[\w-]+$/);
  });

  it("returns JSON 404 with a request id for unknown API paths", async () => {
    const res = await request(app).get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body.requestId).toBe(res.headers["x-request-id"]);
  });

  it("sends security headers", async () => {
    const res = await request(app).get("/api/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBeDefined();
  });
});

describe("sign-in", () => {
  it("signs in a demo student and keeps the role in the session", async () => {
    const agent = await signIn("student1");
    const me = await agent.get("/api/auth/me");
    expect(me.body.user).toMatchObject({ username: "student1", role: "student" });
    const [row] = await query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM AUDIT_LOG WHERE action = 'login_succeeded' AND actor_user_id = ?",
      [me.body.user.userId],
    );
    expect(Number(row!.n)).toBeGreaterThan(0);
  });

  it("rejects a wrong password with 401 and logs it", async () => {
    const res = await request(app).post("/api/auth/login").send({ username: "student2", password: "nope" });
    expect(res.status).toBe(401);
    await expect.poll(async () => Number((await query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM AUDIT_LOG WHERE action = 'login_failed'",
    ))[0]!.n)).toBeGreaterThan(0);
  });

  it("validates the body with a clear 400", async () => {
    const res = await request(app).post("/api/auth/login").send({ username: "" });
    expect(res.status).toBe(400);
    expect(res.body.issues.length).toBeGreaterThan(0);
  });

  it("locks an account after 5 wrong passwords, even for the right password", async () => {
    let last = 0;
    for (let i = 0; i < 5; i++) {
      last = (await request(app).post("/api/auth/login").send({ username: "instructor3", password: "wrong" })).status;
    }
    expect(last).toBe(423);
    const res = await request(app)
      .post("/api/auth/login")
      .send({ username: "instructor3", password: demoPassword("instructor3") });
    expect(res.status).toBe(423);
    expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(res.headers["retry-after"]).toBeDefined();
  });

  it("rate-limits sign-in attempts per IP with 429", async () => {
    const strict = createApp({ loginRateLimit: 2 });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await request(strict).post("/api/auth/login").send({ username: "x", password: "y" })).status);
    }
    expect(statuses).toEqual([401, 401, 429]);
  });

  it("refuses cross-site writes (CSRF)", async () => {
    const res = await request(app).post("/api/auth/logout").set("Origin", "https://evil.example");
    expect(res.status).toBe(403);
  });

  it("refuses a cookie-carrying write with no Origin, and any cross-site Sec-Fetch-Site", async () => {
    const login = await request(app)
      .post("/api/auth/login")
      .send({ username: "student1", password: demoPassword("student1") });
    const cookie = String(login.headers["set-cookie"]![0]).split(";")[0]!;
    const write = () => request(app).post("/api/auth/logout").set("Cookie", cookie);
    expect((await write()).status).toBe(403); // no Origin, no Sec-Fetch-Site
    expect((await write().set("Origin", "http://127.0.0.1").set("Sec-Fetch-Site", "cross-site")).status).toBe(403);
    expect((await write().set("Origin", "http://127.0.0.1").set("Sec-Fetch-Site", "same-site")).status).toBe(403);
    expect((await request(app).get("/api/student/transcript").set("Cookie", cookie)).status).toBe(200); // still signed in
    expect((await write().set("Sec-Fetch-Site", "same-origin")).status).toBe(200);
  });

  it("locks unknown usernames the same way, so 423 does not reveal which accounts exist", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await request(app).post("/api/auth/login").send({ username: "ghost_user_x1", password: "wrong" })).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 423, 423]);
  });

  it("counts every spelling MySQL treats as one unknown username together", async () => {
    const spellings = ["ghost_y2", "GHOST_Y2", "ghóst_y2", "Ghost_Y2 ", "gHoSt_y2"];
    const statuses: number[] = [];
    for (const username of spellings) {
      statuses.push((await request(app).post("/api/auth/login").send({ username, password: "wrong" })).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 423]);
  });

  it("gives known and unknown wrong passwords the same response under latin1", async () => {
    const [column] = await query<{ charset_name: string; collation_name: string }>(
      "SELECT CHARACTER_SET_NAME AS charset_name, COLLATION_NAME AS collation_name FROM information_schema.COLUMNS " +
      "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'APP_USER' AND COLUMN_NAME = 'username'",
    );
    await query("ALTER TABLE APP_USER MODIFY username VARCHAR(50) CHARACTER SET latin1 COLLATE latin1_swedish_ci NOT NULL");
    try {
      const login = (username: string) => request(app).post("/api/auth/login").send({ username, password: "incorrect" });
      const [known, unknown] = await Promise.all([login("student4"), login("latin1_é_missing")]);
      expect([known.status, unknown.status]).toEqual([401, 401]);
      expect(unknown.body.error).toBe(known.body.error);
    } finally {
      const { charset_name, collation_name } = column!;
      expect(charset_name).toMatch(/^[a-z0-9_]+$/);
      expect(collation_name).toMatch(/^[a-z0-9_]+$/);
      await query(`ALTER TABLE APP_USER MODIFY username VARCHAR(50) CHARACTER SET ${charset_name} COLLATE ${collation_name} NOT NULL`);
    }
  });

  it("persists the same cooldown for known and unknown usernames", async () => {
    const [before] = await query<{ n: number }>("SELECT COUNT(*) AS n FROM LOGIN_ATTEMPT WHERE locked_until > NOW()");
    for (let i = 0; i < 5; i++) {
      const statuses = [];
      for (const username of ["registrar3", "shared_lockout_unknown"]) {
        statuses.push((await request(app).post("/api/auth/login").send({ username, password: "wrong" })).status);
      }
      expect(statuses).toEqual(i === 4 ? [423, 423] : [401, 401]);
    }
    const [after] = await query<{ n: number; span: number }>(
      "SELECT COUNT(*) AS n, TIMESTAMPDIFF(SECOND, MIN(locked_until), MAX(locked_until)) AS span " +
      "FROM (SELECT locked_until FROM LOGIN_ATTEMPT WHERE locked_until > NOW() ORDER BY locked_until DESC LIMIT 2) AS recent",
    );
    const [total] = await query<{ n: number }>("SELECT COUNT(*) AS n FROM LOGIN_ATTEMPT WHERE locked_until > NOW()");
    expect(Number(total!.n)).toBe(Number(before!.n) + 2);
    expect(Number(after!.n)).toBe(2);
    expect(Number(after!.span)).toBeLessThanOrEqual(2);
  });

  it("rejects modified session data and a signed session copied to a different ID", async () => {
    const login = await request(app).post("/api/auth/login").send({ username: "student1", password: demoPassword("student1") });
    const registrar = await request(app).post("/api/auth/login").send({ username: "registrar1", password: demoPassword("registrar1") });
    const cookie = (res: typeof login) => String(res.headers["set-cookie"]![0]).split(";")[0]!;
    const sessionId = (value: string) => decodeURIComponent(value.split("=")[1]!).slice(2).split(".")[0]!;
    const studentCookie = cookie(login);
    const id = sessionId(studentCookie);
    const me = () => request(app).get("/api/auth/me").set("Cookie", studentCookie);
    expect((await me()).body.user.role).toBe("student");
    const [studentSession] = await query<{ data: string }>("SELECT data FROM sessions WHERE session_id = ?", [id]);
    const [registrarSession] = await query<{ data: string }>("SELECT data FROM sessions WHERE session_id = ?", [sessionId(cookie(registrar))]);
    const tampered = JSON.parse(studentSession!.data);
    const payload = JSON.parse(tampered.payload);
    payload.cookie.expires = "2099-01-01T00:00:00.000Z";
    tampered.payload = JSON.stringify(payload);
    for (const data of [JSON.stringify(tampered), registrarSession!.data]) {
      await query("UPDATE sessions SET data = ? WHERE session_id = ?", [data, id]);
      expect((await me()).body.user).toBeNull();
    }
  });

  it("ends a session when the account's role or password changes after sign-in", async () => {
    const agent = await signIn("student2");
    expect((await agent.get("/api/student/transcript")).status).toBe(200);
    const [u] = await query<{ password_hash: string }>("SELECT password_hash FROM APP_USER WHERE username = 'student2'");
    await query("UPDATE APP_USER SET password_hash = CONCAT(LEFT(password_hash, 59), IF(RIGHT(password_hash, 1) = 'x', 'y', 'x')) WHERE username = 'student2'");
    try {
      // /me is checked too, so a reload does not show the old account.
      expect((await agent.get("/api/auth/me")).body.user).toBeNull();
      expect((await agent.get("/api/student/transcript")).status).toBe(401); // session destroyed
    } finally {
      await query("UPDATE APP_USER SET password_hash = ? WHERE username = 'student2'", [u!.password_hash]);
    }
    expect((await (await signIn("student2")).get("/api/student/transcript")).status).toBe(200);
  });
});

describe("role guards", () => {
  it("needs a session for protected routes", async () => {
    expect((await request(app).get("/api/student/transcript")).status).toBe(401);
  });

  it("keeps students out of registrar routes", async () => {
    const agent = await signIn("student1");
    expect((await agent.get("/api/registrar/overview")).status).toBe(403);
  });
});

describe("public registry", () => {
  it("is cacheable and can be narrowed to given checkpoint ids", async () => {
    const res = await request(app).get("/api/public/checkpoints?ids=1,2");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toMatch(/public/);
    expect(res.body.checkpoints.map((c: { checkpoint_id: number }) => c.checkpoint_id).sort()).toEqual([1, 2]);
  });

  it("rejects malformed filters with 400", async () => {
    expect((await request(app).get("/api/public/checkpoints?university_id=abc")).status).toBe(400);
    expect((await request(app).get("/api/public/checkpoints?ids=1,,2")).status).toBe(400);
  });

  it("lists the demo accounts for the landing page", async () => {
    const res = await request(app).get("/api/public/demo");
    expect(res.body.enabled).toBe(true);
    expect(res.body.accounts.map((a: { role: string }) => a.role)).toEqual(["student", "instructor", "registrar"]);
  });

  it("caches and rate limits demo account discovery", async () => {
    const path = "/api/public/demo";
    const first = await request(app).get(path);
    expect(first.status).toBe(200);
    await query("UPDATE APP_USER SET username = ? WHERE username = ?", ["demo_discovery_temp", "registrar1"]);
    try {
      expect((await request(app).get(path)).body).toEqual(first.body);
    } finally {
      await query("UPDATE APP_USER SET username = ? WHERE username = ?", ["registrar1", "demo_discovery_temp"]);
    }
    let status = 200;
    for (let i = 0; i < 60 && status === 200; i++) status = (await request(app).get(path)).status;
    expect(status).toBe(429);
  });
});

describe("proof verification", () => {
  it("records repeated lookups of the same proof once a minute", async () => {
    const count = async () =>
      Number((await query<{ n: number }>("SELECT COUNT(*) AS n FROM PROOF_VIEW WHERE proof_id = 1"))[0]!.n);
    const before = await count();
    await request(app).get("/api/public/proofs/demo-token-1");
    await new Promise((r) => setTimeout(r, 300)); // the view insert does not block the answer
    expect(await count()).toBe(before + 1);
    for (let i = 0; i < 3; i++) await request(app).get("/api/public/proofs/demo-token-1");
    await new Promise((r) => setTimeout(r, 300));
    expect(await count()).toBe(before + 1);
    expect(formatProofActivity(1)).toBe("1 event");
    expect(formatProofActivity(2)).toBe("2 events");
  });

  it("returns the same proof by POST as by GET", async () => {
    const legacy = await request(app).get("/api/public/proofs/demo-token-1");
    const lookup = await request(app).post("/api/public/proofs/lookup").send({ token: "demo-token-1" });
    expect(legacy.status).toBe(200);
    expect(lookup.status).toBe(200);
    expect(lookup.body).toMatchObject({ ...legacy.body, proof: { ...legacy.body.proof, checkedAt: expect.any(String) } });
    expect(lookup.headers["cache-control"]).toBe("no-store");
  });

  it("accepts a signed-in browser's same-origin proof lookup", async () => {
    const agent = await signIn("student1");
    const lookup = await agent.post("/api/public/proofs/lookup")
      .set("Host", "127.0.0.1")
      .set("Sec-Fetch-Site", "same-origin")
      .send({ token: "demo-token-1" });
    expect(lookup.status).toBe(200);
    expect(lookup.body.proof.status).toBe("Valid");
  });

  it("rejects missing, empty, and long proof lookup tokens", async () => {
    const lookup = () => request(app).post("/api/public/proofs/lookup");
    expect((await lookup()).status).toBe(400);
    for (const body of [{}, { token: "" }, { token: "a".repeat(201) }]) {
      const res = await lookup().send(body);
      expect(res.status).toBe(400);
      expect(res.headers["cache-control"]).toBe("no-store");
    }
  });

  it("returns 404 for an unknown proof lookup token", async () => {
    const res = await request(app).post("/api/public/proofs/lookup").send({ token: "not-a-real-token" });
    expect(res.status).toBe(404);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("returns a valid proof whose checkpoints carry real Ed25519 signatures", async () => {
    const res = await request(app).get("/api/public/proofs/demo-token-1");
    expect(res.status).toBe(200);
    expect(res.body.proof.status).toBe("Valid");
    expect(res.body.grades.length).toBeGreaterThan(0);
    for (const g of res.body.grades) {
      const fields = {
        university_id: g.university_id,
        term: g.checkpoint_term,
        version_no: g.version_no,
        root_hash: g.root_hash,
        leaf_count: g.leaf_count,
      };
      expect(verifyCheckpoint(fields, g.public_key, g.signature)).toBe(true);
      // A changed root must not verify with the same signature.
      expect(verifyCheckpoint({ ...fields, root_hash: "0".repeat(64) }, g.public_key, g.signature)).toBe(false);
    }
  });

  it("hides all grades when a proof checkpoint signature cannot be verified", async () => {
    const path = "/api/public/proofs/demo-token-1";
    const first = await request(app).get(path);
    expect(first.body.proof.status).toBe("Valid");
    const { university_id, public_key } = first.body.grades[0];
    await query("UPDATE UNIVERSITY SET public_key = ? WHERE university_id = ?", ["0".repeat(64), university_id]);
    try {
      const response = await request(app).get(path);
      expect(response.body.proof).toMatchObject({ status: "Invalid or outdated grades", student: null });
      expect(response.body.grades).toEqual([]);
    } finally {
      await query("UPDATE UNIVERSITY SET public_key = ? WHERE university_id = ?", [public_key, university_id]);
    }
  });

  it("uses UTC database sessions and sends a UTC proof expiry and check time", async () => {
    const connections = await Promise.all(Array.from({ length: 5 }, () => pool.getConnection()));
    try {
      for (const db of connections) {
        const [[row]] = (await db.query("SELECT @@session.time_zone AS tz, NOW() = UTC_TIMESTAMP() AS utc")) as unknown as [
          { tz: string; utc: number }[],
        ];
        expect(row).toEqual({ tz: "+00:00", utc: 1 });
      }
    } finally {
      connections.forEach((db) => db.release());
    }
    const response = await request(app).get("/api/public/proofs/demo-token-1");
    expect(response.body.proof.expiresAt).toMatch(/T\d\d:\d\d:\d\dZ$/);
    expect(response.body.proof.checkedAt).toMatch(/T\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it("makes a proof recheck due at expiry or after a minute", async () => {
    const { body } = await request(app).get("/api/public/proofs/demo-token-1");
    const checkedAt = body.proof.checkedAt as string;
    const expiresSoon = new Date(Date.parse(checkedAt) + 5000).toISOString();
    expect(proofCheckDelay(expiresSoon, checkedAt, 1000)).toBe(4000);
    expect(proofCheckDelay(expiresSoon, checkedAt, 5000)).toBe(0);
    expect(proofCheckDelay(body.proof.expiresAt, checkedAt, 60_000)).toBe(0);
  });

  it("leaves registry-supplied issuer keys unconfirmed without an independent pin", async () => {
    const { body } = await request(app).get("/api/public/proofs/demo-token-1");
    const grade = body.grades[0];
    const results = await request(app).get("/api/public/checkpoints").query({ ids: grade.checkpoint_id });
    const stored = results.body.checkpoints[0] as PublishedCheckpoint;
    const registry = new Map([[stored.checkpoint_id, stored]]);
    const pins = { [grade.university_id]: grade.public_key };
    expect(await checkGrade(grade, registry)).toMatchObject({
      leafOk: true, pathOk: true, registryOk: true, signature: "untrusted",
    });
    expect((await checkGrade(grade, registry, {})).signature).toBe("untrusted");
    expect(await checkGrade(grade, registry, pins)).toMatchObject({
      leafOk: true, pathOk: true, registryOk: true, signature: "valid",
    });
    for (const patch of [
      { leaf_count: stored.leaf_count + 1 }, { term: "Wrong term" },
      { signature: "0".repeat(128) }, { public_key: "0".repeat(64) },
    ]) {
      expect((await checkGrade(grade, new Map([[stored.checkpoint_id, { ...stored, ...patch }]]), pins)).registryOk).toBe(false);
    }
    const substitute = universityKey(grade.university_id, "independent alternate test key");
    const signature = signCheckpoint(stored, substitute.privateKey);
    const altered = { ...grade, public_key: substitute.publicKeyHex, signature };
    const alteredRegistry = new Map([[stored.checkpoint_id, { ...stored, public_key: substitute.publicKeyHex, signature }]]);
    expect(await checkGrade(altered, alteredRegistry)).toMatchObject({ registryOk: true, signature: "untrusted" });
    expect((await checkGrade(altered, alteredRegistry, pins)).signature).toBe("invalid");
  });

  it("records the view and shows it to the student", async () => {
    await request(app).get("/api/public/proofs/demo-token-1");
    await new Promise((r) => setTimeout(r, 200)); // the view is written in the background
    const agent = await signIn("student1");
    const res = await agent.get("/api/student/proof-views");
    expect(res.body.views.some((v: { proof_id: number; outcome: string }) => v.proof_id === 1 && v.outcome === "Valid")).toBe(
      true,
    );
  });

  it("answers 404 for unknown tokens", async () => {
    expect((await request(app).get("/api/public/proofs/not-a-real-token")).status).toBe(404);
  });
});

describe("notifications", () => {
  it("lists a student's notifications and marks them read", async () => {
    const agent = await signIn("student1");
    const before = await agent.get("/api/student/notifications");
    expect(before.body.notifications.length).toBeGreaterThan(0);
    expect((await agent.post("/api/student/notifications/read").send({})).status).toBe(200);
    const after = await agent.get("/api/student/notifications");
    expect(after.body.notifications.every((n: { read_at: string | null }) => n.read_at !== null)).toBe(true);
  });

  it("delivers pending notifications once (logged when no SMTP is set)", async () => {
    const sent = await deliverNotifications(100);
    expect(sent).toBeGreaterThan(0);
    expect(await deliverNotifications(100)).toBe(0);
  });
});

describe("database rules", () => {
  it("every checkpoint root matches its sealed leaves (merkle_root_of)", async () => {
    const rows = await query<{ ok: number }>(
      "SELECT LOWER(merkle_root_of(checkpoint_id)) = LOWER(root_hash) AS ok FROM MERKLE_CHECKPOINT",
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => Number(r.ok) === 1)).toBe(true);
  });

  it("keeps the audit log and published checkpoints immutable", async () => {
    await expect(query("UPDATE AUDIT_LOG SET action = 'x'")).rejects.toThrow(/append-only/);
    await expect(query("DELETE FROM AUDIT_LOG")).rejects.toThrow(/append-only/);
    await expect(query("UPDATE MERKLE_CHECKPOINT SET leaf_count = 99 WHERE checkpoint_id = 1")).rejects.toThrow(
      /cannot be changed/,
    );
    await expect(query("DELETE FROM MERKLE_CHECKPOINT WHERE checkpoint_id = 1")).rejects.toThrow(/cannot be deleted/);
  });

  it("rejects a grade whose leaf hash doesn't match its fields", async () => {
    // An enrolled student with no grade yet, so the other grade rules pass.
    const [e] = await query<{ student_id: number; course_id: number }>(
      `SELECT e.student_id, e.course_id FROM ENROLLMENT e
       WHERE NOT EXISTS (SELECT 1 FROM GRADE g WHERE g.student_id = e.student_id AND g.course_id = e.course_id)
       LIMIT 1`,
    );
    expect(e).toBeDefined();
    await expect(
      query(
        "INSERT INTO GRADE (grade_id, student_id, course_id, letter_grade, salt, leaf_hash) VALUES (99001, ?, ?, 'A', 's', ?)",
        [e!.student_id, e!.course_id, "0".repeat(64)],
      ),
    ).rejects.toThrow(/leaf_hash does not match/);
  });

  it("marks UTC proof expiries and audits them in a non-UTC scheduler session", async () => {
    await query(
      `INSERT INTO DISCLOSURE_PROOF (proof_id, student_id, verifier_id, status, created_at, expires_at)
       VALUES (99001, 1, 1, 'active', UTC_TIMESTAMP() - INTERVAL 2 DAY, UTC_TIMESTAMP() - INTERVAL 1 MINUTE)`,
    );
    const scheduler = await pool.getConnection();
    try {
      await scheduler.query("SET SESSION time_zone = '-05:00'");
      await scheduler.query("CALL expire_proofs()");
    } finally {
      await scheduler.query("SET SESSION time_zone = '+00:00'");
      scheduler.release();
    }
    const [p] = await query<{ status: string }>("SELECT status FROM DISCLOSURE_PROOF WHERE proof_id = 99001");
    expect(p!.status).toBe("expired");
    const [a] = await query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM AUDIT_LOG WHERE action = 'proof_expired' AND entity_id = 99001",
    );
    expect(Number(a!.n)).toBe(1);
    expect(await expireProofs()).toBe(0);
  });

  it("publishes only with the correct root, then signs and audits it", async () => {
    // Grade 12 is the seed's one unpublished grade (a correction in Fall 2025, university 3).
    await expect(query("CALL publish_checkpoint(3, 'Fall 2025', ?, 'x')", ["f".repeat(64)])).rejects.toThrow(
      /Root hash does not match/,
    );
    const [g] = await query<{ leaf_hash: string }>("SELECT leaf_hash FROM GRADE WHERE grade_id = 12");
    // A signing key that no longer matches the stored public key must not seal anything.
    const [k] = await query<{ public_key: string }>("SELECT public_key FROM UNIVERSITY WHERE university_id = 3");
    await query("UPDATE UNIVERSITY SET public_key = ? WHERE university_id = 3", ["0".repeat(64)]);
    try {
      await expect(publishCheckpoint(null, 3, "Fall 2025")).rejects.toThrow(/signing key does not match/);
    } finally {
      await query("UPDATE UNIVERSITY SET public_key = ? WHERE university_id = 3", [k!.public_key]);
    }
    const fields = await publishCheckpoint(null, 3, "Fall 2025");
    expect(fields.root_hash).toBe(g!.leaf_hash); // one leaf: the root is the leaf
    expect(fields.leaf_count).toBe(1);
    await expect(publishCheckpoint(null, 3, "Fall 2025")).rejects.toThrow(/no unpublished grades/i);
    const [cp] = await query<{ signature: string; public_key: string }>(
      `SELECT mc.signature, u.public_key FROM MERKLE_CHECKPOINT mc JOIN UNIVERSITY u USING (university_id)
       WHERE mc.university_id = 3 AND mc.term = 'Fall 2025' AND mc.version_no = ?`,
      [fields.version_no],
    );
    expect(verifyCheckpoint(fields, cp!.public_key, cp!.signature)).toBe(true);
    expect(checkpointMessage(fields)).toContain("|Fall 2025|");
    const [a] = await query<{ n: number }>("SELECT COUNT(*) AS n FROM AUDIT_LOG WHERE action = 'checkpoint_published'");
    expect(Number(a!.n)).toBeGreaterThan(0);
  });
});

describe("review fixes", () => {
  it("reaps inactive sign-in counters in batches and keeps current locks", async () => {
    const expired = [randomBytes(32), randomBytes(32)];
    const locked = randomBytes(32);
    await query(
      `INSERT INTO LOGIN_ATTEMPT (username_key, failed_logins, locked_until, reap_after)
       VALUES (?, 1, NULL, NOW() - INTERVAL 1 SECOND),
              (?, 1, NULL, NOW() - INTERVAL 1 SECOND),
              (?, 5, NOW() + INTERVAL 10 MINUTE, NOW() - INTERVAL 1 SECOND)`,
      [...expired, locked],
    );
    try {
      expect(await reapLoginAttempts()).toBeGreaterThanOrEqual(2);
      expect(await query("SELECT username_key FROM LOGIN_ATTEMPT WHERE username_key IN (?, ?, ?)", [...expired, locked]))
        .toEqual([{ username_key: locked }]);
    } finally {
      await query("DELETE FROM LOGIN_ATTEMPT WHERE username_key = ?", [locked]);
    }
  });

  it("caps new sign-in counters without revealing whether a name exists", async () => {
    const wrongPassword = (username: string) => request(app).post("/api/auth/login").send({ username, password: "wrong" });
    expect((await wrongPassword("student1")).status).toBe(401); // keep this name tracked
    await query(`INSERT INTO APP_USER (username, password_hash, role, university_id)
      SELECT 'new-known-at-capacity', password_hash, role, university_id FROM APP_USER WHERE username = 'registrar1'`);
    await query(`INSERT IGNORE INTO LOGIN_ATTEMPT (username_key, failed_logins, reap_after)
      WITH RECURSIVE numbers(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM numbers WHERE n < 99)
      SELECT UNHEX(SHA2(CONCAT('login-capacity-test:', a.n, ':', b.n), 256)), 0, '2099-01-01 00:00:00'
      FROM numbers a CROSS JOIN numbers b`);
    try {
      const before = await query("SELECT COUNT(*) AS total FROM LOGIN_ATTEMPT");
      const [unknown, known] = await Promise.all([wrongPassword("new-unknown-at-capacity"), wrongPassword("new-known-at-capacity")]);
      expect([unknown.status, known.status]).toEqual([429, 429]);
      expect(unknown.body.message).toBe(known.body.message);
      expect(await query("SELECT COUNT(*) AS total FROM LOGIN_ATTEMPT")).toEqual(before);
      await signIn("student1");
    } finally {
      await query("DELETE FROM LOGIN_ATTEMPT WHERE reap_after = '2099-01-01 00:00:00'");
      await query("DELETE FROM APP_USER WHERE username = 'new-known-at-capacity'");
    }
  });

  it("binds text parameters when MySQL uses NO_BACKSLASH_ESCAPES", async () => {
    const connections = [];
    for (let i = 0; i < 5; i++) connections.push(await pool.getConnection());
    const active = connections.pop()!;
    const [[saved]] = (await active.query("SELECT @@SESSION.sql_mode AS mode")) as unknown as [{ mode: string }[]];
    try {
      await active.execute("SET SESSION sql_mode = ?", [[saved!.mode, "NO_BACKSLASH_ESCAPES"].filter(Boolean).join(",")]);
      active.release();
      expect(await query("SELECT ? AS value", ["O'Reilly\\Library"])).toEqual([{ value: "O'Reilly\\Library" }]);
      const res = await request(app).get("/api/public/checkpoints").query({ q: "O'Reilly" });
      expect(res.status).toBe(200);
      expect(res.body.checkpoints).toEqual([]);
    } finally {
      const connection = await pool.getConnection();
      await connection.execute("SET SESSION sql_mode = ?", [saved!.mode]);
      connection.release();
      for (const held of connections) held.release();
    }
  });

  it("rejects an explicit empty id list when marking notifications read", async () => {
    const agent = await signIn("student1");
    expect((await agent.post("/api/student/notifications/read").send({ ids: [] })).status).toBe(400);
  });

  it("tells the verifier when the public demo signing key is in use", async () => {
    const res = await request(app).get("/api/public/proofs/demo-token-1");
    expect(res.body.signingKey).toBe("demo");
  });
});

it("searches checkpoint roots and university names by literal prefix", async () => {
  const [first] = await query<{ root_hash: string; name: string }>(
    "SELECT mc.root_hash, u.name FROM MERKLE_CHECKPOINT mc JOIN UNIVERSITY u USING (university_id) WHERE mc.checkpoint_id = 1",
  );
  for (const prefix of [first!.root_hash.slice(0, 12).toUpperCase(), first!.name.slice(0, 9)]) {
    const res = await request(app).get("/api/public/checkpoints").query({ q: prefix, university_id: 1, term: "Fall 2025", before: 9 });
    expect(res.status).toBe(200);
    expect(res.body.checkpoints.map((c: { checkpoint_id: number }) => c.checkpoint_id)).toEqual([1]);
  }
  for (const value of [first!.name.slice(1), "%", "_"]) {
    const res = await request(app).get("/api/public/checkpoints").query({ q: value, university_id: 1 });
    expect(res.status).toBe(200);
    expect(res.body.checkpoints).toEqual([]);
  }
});

it("recovers a shared-account seal after the registrar confirms its exact grade set", async () => {
  const student = await signIn("student1");
  const registrar = await signIn("registrar1");
  const otherRegistrar = await signIn("registrar2");
  const term = "Fall 2030";
  const gradeId = 90;
  await query(
    "INSERT INTO COURSE (course_id, instructor_id, course_code, title, credit_hours, term) VALUES (90, 1, 'R2-REC', 'Recovery Test', 3, ?)",
    [term],
  );
  await query("INSERT INTO ENROLLMENT (student_id, course_id, enrolled_at) VALUES (1, 90, NOW())");
  await query("CALL submit_original_grade(1, ?, 1, 90, 'A')", [gradeId]);
  const [grade] = await query<{ leaf_hash: string }>("SELECT leaf_hash FROM GRADE WHERE grade_id = ?", [gradeId]);
  const originalSignature = "invalid-test-signature";
  await query("CALL publish_checkpoint(1, ?, ?, ?)", [term, grade!.leaf_hash, originalSignature]);
  const [sealed] = await query<{ checkpoint_id: number; signature: string }>(
    "SELECT checkpoint_id, signature FROM MERKLE_CHECKPOINT WHERE university_id = 1 AND term = ?", [term],
  );
  const id = sealed!.checkpoint_id;
  const path = `/api/registrar/publish/${id}/recovery`;
  const token = "recovery-test-" + randomBytes(16).toString("hex");
  await query(
    `INSERT INTO DISCLOSURE_PROOF (proof_id, student_id, verifier_id, status, created_at, expires_at, share_token)
     VALUES (93, 1, 1, 'active', NOW(), NOW() + INTERVAL 7 DAY, ?)`,
    [createHash("sha256").update(token).digest("hex")],
  );
  await query("INSERT INTO DISCLOSED_GRADE VALUES (93, ?)", [gradeId]);
  const lookup = () => request(app).get("/api/public/proofs/" + token);
  const registry = () => request(app).get("/api/public/checkpoints").query({ ids: id });
  expect((await lookup()).body.grades).toEqual([]);
  expect((await registry()).body.checkpoints[0].signature).toBeNull();
  expect((await student.get(path)).status).toBe(403);
  expect((await otherRegistrar.get(path)).status).toBe(404);
  expect((await registrar.get(path)).body.grades).toEqual([{ grade_id: gradeId, leaf_hash: grade!.leaf_hash, leaf_index: 0 }]);
  const confirm = { root_hash: grade!.leaf_hash, leaf_count: 1 };
  expect((await otherRegistrar.post(path).send(confirm)).status).toBe(404);
  expect((await registrar.post(path).send({ ...confirm, leaf_count: 2 })).status).toBe(409);
  expect((await registrar.post(path).send(confirm)).status).toBe(201);
  expect((await registrar.post(path).send(confirm)).status).toBe(409);

  expect(await query("SELECT checkpoint_id, signature FROM MERKLE_CHECKPOINT WHERE checkpoint_id = ?", [id])).toEqual([sealed]);
  expect(await query("SELECT checkpoint_id, leaf_hash FROM GRADE WHERE grade_id = ?", [gradeId]))
    .toEqual([{ checkpoint_id: id, leaf_hash: grade!.leaf_hash }]);
  const [audit] = await query<{ username: string }>(
    `SELECT u.username FROM AUDIT_LOG a JOIN APP_USER u ON u.user_id = a.actor_user_id
     WHERE a.action = 'checkpoint_recovered' AND a.entity_id = ?`, [id],
  );
  expect(audit?.username).toBe("registrar1");
  const proof = await lookup();
  expect(proof.body.proof.status).toBe("Valid");
  const entry = (await registry()).body.checkpoints[0] as PublishedCheckpoint;
  expect(await checkGrade(proof.body.grades[0], new Map([[id, entry]]))).toMatchObject({
    leafOk: true, pathOk: true, registryOk: true, signature: "untrusted",
  });
});

describe("usability data", () => {
  const termKey = (t: string) => {
    const [season, year] = t.split(" ");
    return Number(year) * 10 + ({ Winter: 1, Spring: 2, Summer: 3, Fall: 4, Autumn: 4 } as Record<string, number>)[season!]!;
  };

  it("names the student on a valid proof", async () => {
    const res = await request(app).get("/api/public/proofs/demo-token-1");
    const [s] = await query<{ name: string }>(
      `SELECT CONCAT(s.first_name, ' ', s.last_name) AS name
       FROM DISCLOSURE_PROOF dp JOIN STUDENT s ON s.student_id = dp.student_id WHERE dp.proof_id = 1`,
    );
    expect(res.body.proof.student).toBe(s!.name);
  });

  it("puts the person's name in the session", async () => {
    const agent = await signIn("student1");
    const me = await agent.get("/api/auth/me");
    expect(typeof me.body.user.displayName).toBe("string");
    expect(me.body.user.displayName.length).toBeGreaterThan(0);
  });

  it("orders the transcript chronologically (year, then season)", async () => {
    const agent = await signIn("student1");
    const res = await agent.get("/api/student/transcript");
    const keys = res.body.transcript.map((r: { term: string }) => termKey(r.term));
    expect(keys).toEqual([...keys].sort((a: number, b: number) => a - b));
  });

  it("pages checkpoint browsing by descending ID and keeps ID lookups independent", async () => {
    const expected = (await query<{ checkpoint_id: number }>(
      "SELECT checkpoint_id FROM MERKLE_CHECKPOINT ORDER BY checkpoint_id DESC",
    )).map((r) => r.checkpoint_id);
    const actual = [];
    let before: number | null = null;
    do {
      const res = await request(app).get("/api/public/checkpoints").query({ limit: 3, ...(before ? { before } : {}) });
      expect(res.status).toBe(200);
      expect(res.body.checkpoints.length).toBeLessThanOrEqual(3);
      actual.push(...res.body.checkpoints.map((row: { checkpoint_id: number }) => row.checkpoint_id));
      if (res.body.next !== null) expect(res.body.next).toBe(actual.at(-1));
      before = res.body.next;
    } while (before !== null);
    expect(actual).toEqual(expected);
    expect((await request(app).get("/api/public/checkpoints?limit=51")).status).toBe(400);
    const ids = await request(app).get("/api/public/checkpoints?ids=1,2&limit=1&before=1");
    expect(ids.body.checkpoints.map((row: { checkpoint_id: number }) => row.checkpoint_id)).toEqual([2, 1]);
  });
});

describe("role screens", () => {
  it("student: grade history never sends salts and is limited to own courses", async () => {
    const agent = await signIn("student1");
    const res = await agent.get("/api/student/courses/1/history");
    expect(res.status).toBe(200);
    expect(res.body.versions.length).toBeGreaterThanOrEqual(2); // original + correction
    expect(JSON.stringify(res.body)).not.toContain("salt");
    expect((await agent.get("/api/student/courses/2/history")).status).toBe(404);
  });

  it("student: creates a proof link that verifies, then revokes it", async () => {
    const agent = await signIn("student1");
    const options = await agent.get("/api/student/proof-options");
    const gradeId = options.body.grades[0].grade_id as number;
    const [other] = await query<{ grade_id: number }>("SELECT grade_id FROM GRADE WHERE student_id <> 1 AND checkpoint_id IS NOT NULL LIMIT 1");
    const bad = await agent
      .post("/api/student/proofs")
      .send({ grade_ids: [gradeId, other!.grade_id], organization_name: "Acme", contact_email: "hr@acme.test", expires_in_days: 7 });
    expect(bad.status).toBe(400);

    const made = await agent
      .post("/api/student/proofs")
      .send({ grade_ids: [gradeId], organization_name: "Acme", contact_email: "hr@acme.test", expires_in_days: 7 });
    expect(made.status).toBe(201);
    const [stored] = await query<{ share_token: string }>("SELECT share_token FROM DISCLOSURE_PROOF WHERE proof_id = ?", [made.body.proof_id]);
    expect(stored!.share_token).not.toBe(made.body.token); // only the hash is kept
    const seen = await request(app).get(`/api/public/proofs/${made.body.token}`);
    expect(seen.body.proof.status).toBe("Valid");
    expect(seen.body.grades.map((g: { grade_id: number }) => g.grade_id)).toEqual([gradeId]);

    const list = await agent.get("/api/student/proofs");
    const listed = list.body.proofs.find((p: { proof_id: number }) => p.proof_id === made.body.proof_id);
    expect(listed.link_status).toBe("Active");
    expect(Number(listed.seconds_left)).toBeGreaterThan(0);
    expect((await agent.post(`/api/student/proofs/${made.body.proof_id}/revoke`)).status).toBe(200);
    expect((await request(app).get(`/api/public/proofs/${made.body.token}`)).body.proof.status).toBe("Revoked");
    expect((await agent.post(`/api/student/proofs/${made.body.proof_id}/revoke`)).status).toBe(404);
    const student2 = await signIn("student2");
    expect((await student2.post("/api/student/proofs/1/revoke")).status).toBe(404); // not theirs
  });

  it("creates a private verifier regardless of directory email membership", async () => {
    const student = await signIn("student1");
    const another = await signIn("student2");
    const gradeId = (await student.get("/api/student/proof-options")).body.grades[0].grade_id;
    const [directory] = await query<{ verifier_id: number; contact_email: string }>(
      "SELECT verifier_id, contact_email FROM VERIFIER WHERE owner_student_id IS NULL ORDER BY verifier_id LIMIT 1",
    );
    const proof = { grade_ids: [gradeId], organization_name: "Private verifier", expires_in_days: 7 };
    for (const email of [directory!.contact_email, "undisclosed@example.test"]) {
      expect((await student.post("/api/student/proofs").send({ ...proof, contact_email: email })).status).toBe(201);
    }
    const select = (result: { body: { verifiers: { verifier_id: number; organization_name: string }[] } }) =>
      result.body.verifiers.filter((v) => v.organization_name === proof.organization_name);
    const own = select(await student.get("/api/student/proof-options"));
    expect(own).toHaveLength(2);
    expect(select(await another.get("/api/student/proof-options"))).toHaveLength(0);
    const otherId = (await another.get("/api/student/proof-options")).body.grades[0].grade_id;
    for (const id of own.map((v) => v.verifier_id)) {
      expect((await another.post("/api/student/proofs").send({
        grade_ids: [otherId], verifier_id: id, expires_in_days: 7,
      })).status).toBe(400);
    }
    expect((await student.post("/api/student/proofs").send({
      grade_ids: [gradeId], verifier_id: directory!.verifier_id, expires_in_days: 7,
    })).status).toBe(201);
  });

  it("instructor: saves drafts, submits final grades once, only for own courses", async () => {
    await query("UPDATE COURSE SET submission_deadline = NOW() + INTERVAL 30 DAY WHERE course_id = 11");
    const agent = await signIn("instructor1");
    const roster = await agent.get("/api/instructor/courses/11/roster");
    expect(roster.status).toBe(200);
    expect(roster.body.course.open).toBe(true);
    const ids = roster.body.roster.map((s: { student_id: number }) => s.student_id) as number[];
    expect((await agent.put("/api/instructor/courses/11/drafts").send({ grades: ids.map((id) => ({ student_id: id, letter_grade: "B" })) })).status).toBe(200);
    expect((await agent.post("/api/instructor/courses/11/submit").send({ grades: [{ student_id: ids[0], letter_grade: "Z" }] })).status).toBe(400);
    const submit = await agent.post("/api/instructor/courses/11/submit").send({ grades: ids.map((id) => ({ student_id: id, letter_grade: "A-" })) });
    expect(submit.status).toBe(200);
    const after = await agent.get("/api/instructor/courses/11/roster");
    expect(after.body.roster.every((s: { entry_state: string }) => s.entry_state === "Submitted")).toBe(true);
    expect((await agent.post("/api/instructor/courses/11/submit").send({ grades: ids.map((id) => ({ student_id: id, letter_grade: "A" })) })).status).toBe(409);
    expect((await agent.put("/api/instructor/courses/11/drafts").send({ grades: [{ student_id: ids[0], letter_grade: "B" }] })).status).toBe(409);
    expect((await agent.put("/api/instructor/courses/11/drafts").send({ grades: [{ student_id: ids[0], letter_grade: null }] })).status).toBe(409);
    expect((await agent.get("/api/instructor/courses/2/roster")).status).toBe(404);
  });

  it("correction: instructor requests, registrar approves, then publishes the term", async () => {
    const instructor = await signIn("instructor1");
    const options = await instructor.get("/api/instructor/corrections");
    const target = options.body.grades.find((g: { grade_id: number }) => g.grade_id === 13);
    expect(target).toBeTruthy();
    expect((await instructor.post("/api/instructor/corrections").send({ grade_id: 13, proposed_letter_grade: target.letter_grade, change_reason: "Same grade" })).status).toBe(400);
    const made = await instructor.post("/api/instructor/corrections").send({ grade_id: 13, proposed_letter_grade: "A", change_reason: "Regraded the final project" });
    expect(made.status).toBe(201);
    expect((await instructor.post("/api/instructor/corrections").send({ grade_id: 13, proposed_letter_grade: "A", change_reason: "Again please" })).status).toBe(409);
    const stranger = await signIn("instructor2");
    expect((await stranger.post("/api/instructor/corrections").send({ grade_id: 13, proposed_letter_grade: "B", change_reason: "Not my course" })).status).toBe(404);

    const other = await signIn("registrar2");
    expect((await other.post(`/api/registrar/corrections/${made.body.request_id}`).send({ approve: true })).status).toBe(400); // other university

    const registrar = await signIn("registrar1");
    const queue = await registrar.get("/api/registrar/corrections");
    expect(queue.body.pending.some((r: { request_id: number }) => r.request_id === made.body.request_id)).toBe(true);
    expect((await registrar.post(`/api/registrar/corrections/${made.body.request_id}`).send({ approve: false })).status).toBe(400);
    expect((await registrar.post(`/api/registrar/corrections/${made.body.request_id}`).send({ approve: true, comment: "Looks right" })).status).toBe(200);

    const student = await signIn("student1");
    const history = await student.get("/api/student/courses/21/history");
    expect(history.body.versions[0]).toMatchObject({ letter_grade: "A", is_current: 1, checkpoint_id: null });

    const terms = await registrar.get("/api/registrar/publish");
    const spring = terms.body.terms.find((t: { term: string }) => t.term === "Spring 2026");
    expect(Number(spring.unpublished)).toBeGreaterThan(0);
    expect((await registrar.post("/api/registrar/publish").send({ term: "Spring 2026", expected_count: Number(spring.unpublished) + 5, expected_version: Number(spring.latest_version) + 1 })).status).toBe(409);
    // The route needs both confirmation values.
    expect((await registrar.post("/api/registrar/publish").send({ term: "Spring 2026", expected_count: Number(spring.unpublished) })).status).toBe(400);
    const next = Number(spring.latest_version) + 1;
    expect((await registrar.post("/api/registrar/publish").send({ term: "Spring 2026", expected_count: Number(spring.unpublished), expected_version: next + 1 })).status).toBe(409);
    const confirm = { term: "Spring 2026", expected_count: Number(spring.unpublished), expected_version: next };
    const published = await registrar.post("/api/registrar/publish").send(confirm);
    expect(published.status).toBe(201);
    expect(published.body.version_no).toBe(Number(spring.latest_version) + 1);
    const registry = await request(app).get("/api/public/checkpoints?university_id=1&term=Spring%202026");
    expect(registry.body.checkpoints.some((c: { version_no: number }) => c.version_no === published.body.version_no)).toBe(true);
    expect((await registrar.post("/api/registrar/publish").send({ term: "Spring 2026" })).status).toBe(400);
    // Replaying the old confirmation is stale, not a bad request.
    expect((await registrar.post("/api/registrar/publish").send(confirm)).status).toBe(409);
  });

  it("registrar: ledger search covers every version at their own university", async () => {
    const registrar = await signIn("registrar1");
    const res = await registrar.get(`/api/registrar/ledger?q=${encodeURIComponent("CS-UY 1134")}`);
    expect(res.status).toBe(200);
    const types = new Set(res.body.rows.map((r: { entry_type: string }) => r.entry_type));
    expect(types.has("Superseded") && types.has("Correction")).toBe(true);
    expect(res.body.rows.every((r: { course_code: string }) => r.course_code === "CS-UY 1134")).toBe(true);
    const fullName = res.body.rows[0].student as string;
    expect((await registrar.get(`/api/registrar/ledger?q=${encodeURIComponent(fullName)}`)).body.rows.length).toBeGreaterThan(0);
    const other = await signIn("registrar2");
    expect((await other.get(`/api/registrar/ledger?q=${encodeURIComponent("CS-UY 1134")}`)).body.rows.length).toBe(0);
  });

  it("registrar: ledger filters by term and entry type on the server", async () => {
    const registrar = await signIn("registrar1");
    // The whole ledger (seed data is far below the 5000-row limit) has more than one term.
    const everything = (await registrar.get("/api/registrar/ledger")).body.rows as { grade_id: number; term: string }[];
    const termsSeen = [...new Set(everything.map((r) => r.term))];
    expect(termsSeen.length).toBeGreaterThan(1);
    const term = termsSeen[0];
    const byTerm = await registrar.get(`/api/registrar/ledger?term=${encodeURIComponent(term)}`);
    expect(byTerm.status).toBe(200);
    const ids = (rows: { grade_id: number }[]) => rows.map((r) => r.grade_id).sort((a, b) => a - b);
    expect(ids(byTerm.body.rows)).toEqual(ids(everything.filter((r) => r.term === term)));
    // The seed supplies the original in course 11, the superseded grade 1 and its
    // replacement 11. The correction workflow above also replaces grade 13.
    const fixtures = await query<{ grade_id: number; supersedes_grade_id: number | null; superseded: number }>(
      `SELECT g.grade_id, g.supersedes_grade_id,
              EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id) AS superseded
       FROM GRADE g JOIN COURSE_CONTEXT c USING (course_id)
       WHERE c.university_id = ? AND c.course_code LIKE ?`, [1, "CS-UY %"],
    );
    expect(ids(fixtures)).toEqual(expect.arrayContaining([1, 11, 13]));
    for (const [type, expected] of [
      ["Original", fixtures.filter((r) => !r.superseded && r.supersedes_grade_id === null)],
      ["Correction", fixtures.filter((r) => !r.superseded && r.supersedes_grade_id !== null)],
      ["Superseded", fixtures.filter((r) => r.superseded)],
    ] as const) {
      expect(expected.length).toBeGreaterThan(0);
      const res = await registrar.get("/api/registrar/ledger").query({ q: "CS-UY ", type });
      expect(res.status).toBe(200);
      expect(ids(res.body.rows)).toEqual(ids(expected));
      expect(res.body.rows.every((r: { entry_type: string }) => r.entry_type === type)).toBe(true);
    }
    expect((await registrar.get("/api/registrar/ledger?type=Pending")).status).toBe(400);
  });
});

describe("local and submission configuration", () => {
  it("grants the app only the student columns it uses", () => {
    const grants = readFileSync("sql/05_security/grants.sql", "utf8");
    const appStudentGrants = [...grants.matchAll(/^GRANT (.+) ON sigil\.STUDENT TO role_app;/gm)].map((match) => match[1]);
    expect(appStudentGrants).toEqual(["SELECT (student_id, first_name, last_name, email, netid)"]);
  });

  it("rejects a trusted MySQL TLS certificate for a different hostname", async () => {
    // This test-only certificate and private key are public fixtures.
    const cert = readFileSync(new URL("./mysql-test.crt", import.meta.url));
    const key = readFileSync(new URL("./mysql-test.key", import.meta.url));
    const packet = (sequence: number, body: Buffer) => Buffer.concat([Buffer.from([body.length, 0, 0, sequence]), body]);
    // MySQL protocol 10 greeting advertising SSL, protocol 4.1 and plugin authentication.
    const greeting = packet(0, Buffer.concat([
      Buffer.from("\x0a8.4.0\x00", "latin1"),
      Buffer.from([1, 0, 0, 0]), Buffer.from("abcdefgh\0"),
      Buffer.from([0, 0x8a, 45, 2, 0, 8, 0, 21]), Buffer.alloc(10),
      Buffer.from("ijklmnopqrst\0mysql_native_password\0"),
    ]));
    const tls = createTlsServer({ cert, key }, (socket) => {
      socket.once("data", () => socket.write(packet(3, Buffer.from([0, 0, 0, 2, 0, 0, 0]))));
      socket.once("end", () => socket.end());
    });
    tls.listen(0, "127.0.0.1");
    await once(tls, "listening");
    const tlsPort = (tls.address() as AddressInfo).port;
    const clients = new Set<Socket>();
    const server = createTcpServer((socket) => {
      clients.add(socket);
      socket.once("close", () => clients.delete(socket));
      socket.write(greeting);
      let received = Buffer.alloc(0);
      const upgrade = (data: Buffer) => {
        received = Buffer.concat([received, data]);
        if (received.length < 36) return; // 4-byte header and 32-byte SSL request
        socket.off("data", upgrade);
        const peer = connectSocket(tlsPort, "127.0.0.1");
        socket.on("error", () => peer.destroy());
        peer.on("error", () => socket.destroy());
        socket.on("close", () => peer.destroy());
        peer.on("close", () => socket.destroy());
        peer.write(received.subarray(36));
        socket.pipe(peer).pipe(socket);
      };
      socket.on("data", upgrade);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    try {
      for (const options of [dbSslOptions, setupSslOptions]) {
        const connect = (host: string) => mysql.createConnection({
          host, port, user: "fixture", ssl: { ...options, ca: cert }, connectTimeout: 2_000,
          stream: () => connectSocket(port, "127.0.0.1"),
        });
        const matched = await connect("db.sigil.test");
        await matched.end();
        await expect(connect("different.sigil.test")).rejects.toThrow(/Hostname\/IP does not match certificate/);
      }
    } finally {
      for (const client of clients) client.destroy();
      await Promise.all([new Promise<void>((resolve) => server.close(() => resolve())),
        new Promise<void>((resolve) => tls.close(() => resolve()))]);
    }
  });

  it("upgrades a demo v2 database, protects legacy recipients and rotates keys without losing proofs", async () => {
    const database = "sigil_upgrade_" + randomBytes(8).toString("hex");
    const admin = await mysql.createConnection({ ...config.db, database: undefined });
    const upgrade = async (secret = DEMO_SIGNING_SECRET) => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("SIGNING_SECRET", secret);
      try { await upgradeExisting(admin); }
      finally { vi.unstubAllEnvs(); }
    };
    const inFixture = async (
      secret: string, run: (publish: typeof publishCheckpoint, app: typeof createApp) => Promise<void>, production = false,
    ) => {
      vi.resetModules();
      for (const name of ["DATABASE_URL", "JAWSDB_URL", "PUBLISHER_DATABASE_URL", "SESSION_DATABASE_URL"])
        vi.stubEnv(name, "");
      vi.stubEnv("DB_HOST", config.db.host);
      vi.stubEnv("DB_PORT", String(config.db.port));
      vi.stubEnv("DB_USER", config.db.user);
      vi.stubEnv("DB_PASSWORD", config.db.password);
      vi.stubEnv("DB_NAME", database);
      vi.stubEnv("SIGNING_SECRET", secret);
      if (production) {
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("SESSION_SECRET", "upgrade-test-session-secret");
      }
      try {
        const db = await import("../src/db.js");
        try { await run((await import("../src/publish.js")).publishCheckpoint, (await import("../src/app.js")).createApp); }
        finally { await db.pool.end(); }
      } finally { vi.unstubAllEnvs(); }
    };
    try {
      await admin.query("CREATE DATABASE " + mysql.escapeId(database));
      await admin.changeUser({ database });
      for (const statement of splitStatements(expand("build.sql"))) await admin.query(statement);
      await signSeedCheckpoints(admin, DEMO_SIGNING_SECRET);
      await admin.query("UPDATE DISCLOSURE_PROOF SET expires_at = NOW() + INTERVAL 30 DAY WHERE proof_id = 1");
      // Restore the v2 schema before exercising the actual release command.
      for (const statement of [
        "DROP TRIGGER checkpoint_before_insert",
        "DROP TRIGGER checkpoint_key_no_update",
        "DROP TABLE CHECKPOINT_RECOVERY",
        "DROP TABLE sessions",
        "DROP TABLE LOGIN_ATTEMPT",
        "ALTER TABLE UNIVERSITY DROP COLUMN signing_public_key",
        "ALTER TABLE MERKLE_CHECKPOINT DROP COLUMN signing_public_key, DROP INDEX idx_checkpoint_root_id, " +
          "DROP INDEX idx_checkpoint_term_id, DROP INDEX idx_checkpoint_university_term_id",
        "ALTER TABLE VERIFIER DROP INDEX uq_directory_email",
        "ALTER TABLE VERIFIER DROP FOREIGN KEY VERIFIER_ibfk_1",
        "ALTER TABLE VERIFIER DROP COLUMN owner_student_id, DROP COLUMN directory_visible, ADD UNIQUE (contact_email)",
        "ALTER TABLE APP_USER COMMENT = 'sigil-setup-v2'",
      ]) await admin.query(statement);
      // Drop the old uni/ID index only after another index supports its foreign key.
      await admin.query("ALTER TABLE MERKLE_CHECKPOINT DROP INDEX idx_checkpoint_university_id");
      await admin.execute("INSERT INTO VERIFIER VALUES (?, ?, ?)", [100, "Jane Example", "jane@example.test"]);
      await admin.execute("UPDATE DISCLOSURE_PROOF SET verifier_id = ? WHERE proof_id = 1", [100]);
      const [before] = await admin.query("SELECT grade_id, leaf_hash FROM GRADE ORDER BY grade_id");
      await upgrade();
      await upgrade(); // safe to retry the release with the same configuration
      await inFixture(DEMO_SIGNING_SECRET, async (publish) => { await publish(null, 3, "Fall 2025"); }, true);
      expect((await admin.query("SELECT grade_id, leaf_hash FROM GRADE ORDER BY grade_id"))[0]).toEqual(before);
      const privateSecret = randomBytes(32).toString("hex");
      await upgrade(privateSecret);
      await admin.query("INSERT INTO COURSE (course_id, instructor_id, course_code, title, credit_hours, term) " +
        "VALUES (100, 3, 'R2-KEY', 'Signing Key Rotation', 3, 'Fall 2025')");
      await admin.query("INSERT INTO ENROLLMENT (student_id, course_id, enrolled_at) VALUES (3, 100, NOW())");
      await admin.query("CALL submit_original_grade(3, 100, 3, 100, 'A')");
      await inFixture(privateSecret, async (publish) => { await publish(null, 3, "Fall 2025"); }, true);
      const [versions] = (await admin.query(
        `SELECT mc.*, COALESCE(mc.signing_public_key, u.public_key) AS public_key
         FROM MERKLE_CHECKPOINT mc JOIN UNIVERSITY u USING (university_id)
         WHERE mc.university_id = 3 AND mc.term = 'Fall 2025' ORDER BY mc.version_no`,
      )) as unknown as [(Parameters<typeof verifyCheckpoint>[0] & { public_key: string; signature: string })[]];
      expect(versions.map((c) => c.public_key)).toEqual([
        universityKey(3, DEMO_SIGNING_SECRET).publicKeyHex, universityKey(3, DEMO_SIGNING_SECRET).publicKeyHex,
        universityKey(3, privateSecret).publicKeyHex,
      ]);
      expect(versions.every((c) => verifyCheckpoint(c, c.public_key, c.signature))).toBe(true);
      await inFixture(privateSecret, async (_publish, makeApp) => {
        const fixtureApp = makeApp();
        const proof = await request(fixtureApp).get("/api/public/proofs/demo-token-1");
        expect(proof.body.proof).toMatchObject({ status: "Valid", organization: "Jane Example" });
        expect(proof.body.signingKey).toBe("demo");
        const student = request.agent(fixtureApp).set("Origin", "http://127.0.0.1");
        expect((await student.post("/api/auth/login").send({ username: "student2", password: "student2-demo" })).status).toBe(200);
        const options = await student.get("/api/student/proof-options");
        expect(options.status).toBe(200);
        const verifierIds = options.body.verifiers.map((v: { verifier_id: number }) => v.verifier_id);
        expect(verifierIds).toContain(1);
        expect(verifierIds).not.toContain(100);
        expect((await student.post("/api/student/proofs").send({
          grade_ids: [options.body.grades[0].grade_id], verifier_id: 100, expires_in_days: 7,
        })).status).toBe(400);
      });
    } finally {
      await admin.query("DROP DATABASE IF EXISTS " + mysql.escapeId(database));
      await admin.end();
    }
  });

  it("publishes the local demo port on IPv4 loopback only", () => {
    expect(readFileSync("compose.yaml", "utf8")).toMatch(/ports:\s*\r?\n\s*- "127\.0\.0\.1:3000:3000"/);
  });

  it("refuses to seed a submission fixture in an existing application schema", () => {
    const fixture = "sigil_fixture_" + "a".repeat(32);
    const secret = "sigil-demo-signing-secret";
    expect(() => checkSubmissionTarget("sigil", secret, new Set())).toThrow();
    expect(() => checkSubmissionTarget(fixture, "other secret", new Set())).toThrow();
    expect(() => checkSubmissionTarget(fixture, secret, new Set(["--reset"]))).toThrow();
    expect(() => checkSubmissionTarget(fixture, secret, new Set())).not.toThrow();
  });
});

describe("student phone numbers", () => {
  it("lists, adds and deletes only the student's own numbers", async () => {
    const student = await signIn("student2");
    const before = await student.get("/api/student/phones");
    expect(before.status).toBe(200);
    const [me] = await query<{ student_id: number }>("SELECT student_id FROM APP_USER WHERE username = 'student2'");
    const own = await query<{ phone_number: string }>(
      "SELECT phone_number FROM STUDENT_PHONE WHERE student_id = ? ORDER BY phone_number",
      [me!.student_id],
    );
    expect(before.body.phones).toEqual(own);

    const added = await student.post("/api/student/phones").send({ phone_number: "917-555-0199" });
    expect(added.status).toBe(201);
    // Stored in one form, so every way of writing the same number is a duplicate.
    expect(added.body.phone_number).toBe("+19175550199");
    for (const same of ["917-555-0199", "9175550199", "(917) 555 0199", "917.555.0199", "+1 917 555 0199", "1-917-555-0199"]) {
      const dup = await student.post("/api/student/phones").send({ phone_number: same });
      expect(dup.status, same).toBe(409);
    }
    expect((await student.post("/api/student/phones").send({ phone_number: "call me" })).status).toBe(400);
    expect((await student.post("/api/student/phones").send({ phone_number: "1-----2" })).status).toBe(400);
    // 16 characters would be truncated by VARCHAR(15), so it is refused instead.
    expect((await student.post("/api/student/phones").send({ phone_number: "+123456789012345" })).status).toBe(400);
    expect((await student.post("/api/student/phones").send({ phone_number: "+12345678901234" })).status).toBe(201);
    expect((await student.post("/api/student/phones/delete").send({ phone_number: "+12345678901234" })).status).toBe(200);
    // A bracketed area code is a common format.
    expect((await student.post("/api/student/phones").send({ phone_number: "(917) 555-0123" })).status).toBe(201);
    expect((await student.post("/api/student/phones/delete").send({ phone_number: "(917) 555-0123" })).status).toBe(200);
    expect((await student.post("/api/student/phones").send({ phone_number: "917-555-0198", student_id: 1 })).status).toBe(400);
    const listed = await student.get("/api/student/phones");
    expect(listed.body.phones.map((p: { phone_number: string }) => p.phone_number)).toContain("+19175550199");
    // The database refuses a formatted number even if a query skips the API.
    await expect(
      query("INSERT INTO STUDENT_PHONE (student_id, phone_number) VALUES (?, '917-555-0100')", [me!.student_id]),
    ).rejects.toThrow(/check constraint/i);
    // A North American number without +1 would duplicate the stored form, so it is refused too.
    await expect(
      query("INSERT INTO STUDENT_PHONE (student_id, phone_number) VALUES (?, '9175550199')", [me!.student_id]),
    ).rejects.toThrow(/check constraint/i);
    // MySQL's $ matches before a final line break; the CHECK must still refuse it.
    await expect(
      query("INSERT INTO STUDENT_PHONE (student_id, phone_number) VALUES (?, ?)", [me!.student_id, "+19175550199\n"]),
    ).rejects.toThrow(/check constraint/i);

    // Another student's number can't be deleted (404), and stays in the table.
    const [other] = await query<{ phone_number: string }>(
      "SELECT phone_number FROM STUDENT_PHONE WHERE student_id <> ? LIMIT 1",
      [me!.student_id],
    );
    expect((await student.post("/api/student/phones/delete").send({ phone_number: other!.phone_number })).status).toBe(404);
    const [still] = await query<{ n: number }>("SELECT COUNT(*) AS n FROM STUDENT_PHONE WHERE phone_number = ?", [other!.phone_number]);
    expect(Number(still!.n)).toBeGreaterThan(0);

    // Any written form of the number deletes the stored row.
    const deleted = await student.post("/api/student/phones/delete").send({ phone_number: "(917) 555-0199" });
    expect(deleted.status).toBe(200);
    const after = await student.get("/api/student/phones");
    expect(after.body.phones).toEqual(own);
  });

  it("caps each student at five numbers", async () => {
    const student = await signIn("student3");
    const start = (await student.get("/api/student/phones")).body.phones.length as number;
    const extra: string[] = [];
    for (let i = start; i < 5; i++) {
      const n = `646-555-01${String(i).padStart(2, "0")}`;
      expect((await student.post("/api/student/phones").send({ phone_number: n })).status).toBe(201);
      extra.push(n);
    }
    expect((await student.post("/api/student/phones").send({ phone_number: "646-555-0199" })).status).toBe(409);
    for (const n of extra) expect((await student.post("/api/student/phones/delete").send({ phone_number: n })).status).toBe(200);
  });

  it("keeps instructors and anonymous users out", async () => {
    expect((await request(app).get("/api/student/phones")).status).toBe(401);
    const instructor = await signIn("instructor1");
    expect((await instructor.get("/api/student/phones")).status).toBe(403);
  });
});
