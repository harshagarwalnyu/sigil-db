// API + database tests. Needs a MySQL loaded with `npm run db:setup` and DB_* env vars.
// They change data (lockouts, a publication), so run them on a throwaway database.
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { pool, query } from "../src/db.js";
import { deliverNotifications, expireProofs } from "../src/jobs.js";
import { publishCheckpoint } from "../src/publish.js";
import { checkpointMessage, verifyCheckpoint } from "../src/signing.js";

const app = createApp({ loginRateLimit: 1000 });
const demoPassword = (username: string) => [username, "demo"].join("-");

async function signIn(username: string) {
  const agent = request.agent(app);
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
    const [row] = await query<{ n: number }>("SELECT COUNT(*) AS n FROM AUDIT_LOG WHERE action = 'login_failed'");
    expect(Number(row!.n)).toBeGreaterThan(0);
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
});

describe("proof verification", () => {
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

  it("marks past-due proofs expired and audits it", async () => {
    await query(
      `INSERT INTO DISCLOSURE_PROOF (proof_id, student_id, verifier_id, status, created_at, expires_at)
       VALUES (99001, 1, 1, 'active', NOW() - INTERVAL 2 DAY, NOW() - INTERVAL 1 DAY)`,
    );
    expect(await expireProofs()).toBeGreaterThan(0);
    const [p] = await query<{ status: string }>("SELECT status FROM DISCLOSURE_PROOF WHERE proof_id = 99001");
    expect(p!.status).toBe("expired");
    const [a] = await query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM AUDIT_LOG WHERE action = 'proof_expired' AND entity_id = 99001",
    );
    expect(Number(a!.n)).toBe(1);
  });

  it("publishes only with the correct root, then signs and audits it", async () => {
    // Grade 12 is the seed's one unpublished grade (a correction in Fall 2025, university 3).
    await expect(query("CALL publish_checkpoint(3, 'Fall 2025', ?, 'x')", ["f".repeat(64)])).rejects.toThrow(
      /Root hash does not match/,
    );
    const [g] = await query<{ leaf_hash: string }>("SELECT leaf_hash FROM GRADE WHERE grade_id = 12");
    const fields = await publishCheckpoint(null, 3, "Fall 2025");
    expect(fields.root_hash).toBe(g!.leaf_hash); // one leaf: the root is the leaf
    expect(fields.leaf_count).toBe(1);
    await expect(publishCheckpoint(null, 3, "Fall 2025")).rejects.toThrow(/No unpublished grades/);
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
  it("rejects an explicit empty id list when marking notifications read", async () => {
    const agent = await signIn("student1");
    expect((await agent.post("/api/student/notifications/read").send({ ids: [] })).status).toBe(400);
  });

  it("tells the verifier when the public demo signing key is in use", async () => {
    const res = await request(app).get("/api/public/proofs/demo-token-1");
    expect(res.body.signingKey).toBe("demo");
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

  it("lists registry checkpoints newest term first within each university", async () => {
    const res = await request(app).get("/api/public/checkpoints");
    const rows = res.body.checkpoints as { university_name: string; term: string }[];
    for (let i = 1; i < rows.length; i++) {
      if (rows[i]!.university_name === rows[i - 1]!.university_name) {
        expect(termKey(rows[i]!.term)).toBeLessThanOrEqual(termKey(rows[i - 1]!.term));
      }
    }
  });
});
