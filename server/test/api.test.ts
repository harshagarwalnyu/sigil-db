// API + database tests. Needs a MySQL loaded with `npm run db:setup` and DB_* env vars.
// They change data (lockouts, a publication), so run them on a throwaway database.
import bcrypt from "bcryptjs";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { gradeCsvTemplate } from "../../client/src/pages/GradeCsvImport";
import { createApp } from "../src/app.js";
import { pool, query } from "../src/db.js";
import { deliverNotifications, expireProofs } from "../src/jobs.js";
import { publishCheckpoint } from "../src/publish.js";
import { checkpointMessage, verifyCheckpoint } from "../src/signing.js";

const app = createApp({ loginRateLimit: 1000 });
const demoPassword = (username: string) => [username, "demo"].join("-");

async function signIn(username: string, password = demoPassword(username)) {
  // Browsers send Origin on every write; the CSRF guard needs it once a session cookie exists.
  const agent = request.agent(app).set("Origin", "http://127.0.0.1");
  const res = await agent.post("/api/auth/login").send({ username, password });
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

  it.each(["correct", "incorrect"])("rejects an in-flight %s password after the hash changes", async (attempt) => {
    const username = "student4";
    const [original] = await query<{ user_id: number; password_hash: string; failed_logins: number; last_login_at: string | null }>(
      "SELECT user_id, password_hash, failed_logins, last_login_at FROM APP_USER WHERE username = ?",
      [username],
    );
    const { user_id, password_hash, failed_logins, last_login_at } = original!;
    const loginAudits = () => query(
      "SELECT audit_id FROM AUDIT_LOG WHERE entity = 'APP_USER' AND entity_id = ? AND action LIKE 'login_%' ORDER BY audit_id",
      [user_id],
    );
    const before = await loginAudits();
    const compare = bcrypt.compare.bind(bcrypt);
    const paused = vi.spyOn(bcrypt, "compare").mockImplementationOnce(async (candidate, hash) => {
      expect(hash).toBe(password_hash);
      // Change only the case of one bcrypt character to catch collation-insensitive comparisons.
      const changedHash = hash.slice(0, 7) + hash.slice(7).replace(/[A-Za-z]/, (letter) =>
        letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
      );
      await query("UPDATE APP_USER SET password_hash = ? WHERE user_id = ?", [changedHash, user_id]);
      return compare(candidate, hash);
    });
    try {
      const password = attempt === "correct" ? demoPassword(username) : "wrong-password";
      const res = await request(app).post("/api/auth/login").send({ username, password }).expect(401);
      expect(paused).toHaveBeenCalledOnce();
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(await loginAudits()).toEqual(before);
      expect(await query("SELECT failed_logins, last_login_at FROM APP_USER WHERE user_id = ?", [user_id]))
        .toEqual([{ failed_logins, last_login_at }]);
    } finally {
      paused.mockRestore();
      await query("UPDATE APP_USER SET password_hash = ? WHERE user_id = ?", [password_hash, user_id]);
    }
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

describe("registrar accounts", () => {
  const path = "/api/registrar/accounts";
  const password = "first-account-password";
  const newStudent = (username: string) => ({
    role: "student",
    username,
    password,
    profile: {
      create: { firstName: "Casey", lastName: "Lee", email: `${username}@example.test`, dateOfBirth: "2004-12-01" },
    },
  });

  it("creates a student profile and account, audits both, and signs in with the initial password", async () => {
    const registrar = await signIn("registrar1");
    const username = "registrar_new_student";
    const added = await registrar.post(path).send(newStudent(username)).expect(201);
    const { userId } = added.body;
    expect(added.body).toEqual({ userId: expect.any(Number), username });
    const student = await signIn(username, password);
    const me = await student.get("/api/auth/me").expect(200);
    expect(me.body.user).toMatchObject({ userId, username, role: "student", displayName: "Casey Lee" });
    const { studentId } = me.body.user;
    const [stored] = await query<{ password_hash: string; university_id: number }>(
      "SELECT a.password_hash, s.university_id FROM APP_USER a JOIN STUDENT s ON s.student_id = a.student_id WHERE a.user_id = ?",
      [userId],
    );
    expect(stored?.university_id).toBe(1);
    expect(stored?.password_hash).toMatch(/^\$2[aby]\$10\$/);

    const events = await query(
      `SELECT actor_user_id, action, entity, entity_id, detail FROM AUDIT_LOG
       WHERE (entity = 'APP_USER' AND entity_id = ? AND action = 'account_created')
          OR (entity = 'STUDENT' AND entity_id = ? AND action = 'student_created')
       ORDER BY audit_id`,
      [userId, studentId],
    );
    const actorId = (await registrar.get("/api/auth/me").expect(200)).body.user.userId;
    expect(events).toMatchObject([
      { actor_user_id: actorId, action: "student_created", entity_id: studentId },
      { actor_user_id: actorId, action: "account_created", entity_id: userId },
    ]);
    expect(JSON.stringify(events)).not.toContain(password);
    expect(JSON.stringify(events)).not.toContain(stored!.password_hash);
  });

  it("includes a newly created student's NetID in the CSV template for their course", async () => {
    const registrar = await signIn("registrar1");
    const make = (username: string, netid: string) => {
      const body = newStudent(username);
      return registrar.post(path).send({ ...body, profile: { create: { ...body.profile.create, netid } } });
    };
    await make("invalid_netid", "CL9876").expect(400);
    const netid = "cl9876";
    const { body } = await make("student_with_netid", netid).expect(201);
    const duplicate = await make("duplicate_netid", netid).expect(409);
    expect(duplicate.body.error).toBe("Account or profile is already in use.");
    const [profile] = await query<{ student_id: number }>("SELECT student_id FROM APP_USER WHERE user_id = ?", [body.userId]);
    const courseId = 11;
    await query("INSERT INTO ENROLLMENT (student_id, course_id, enrolled_at) VALUES (?, ?, NOW())", [profile!.student_id, courseId]);
    try {
      const instructor = await signIn("instructor1");
      const roster = await instructor.get(`/api/instructor/courses/${courseId}/roster`).expect(200);
      expect(gradeCsvTemplate(roster.body.roster).split("\r\n")).toContain(`${netid},`);
    } finally {
      await query("DELETE FROM ENROLLMENT WHERE student_id = ? AND course_id = ?", [profile!.student_id, courseId]);
    }
  });

  it("links an existing student profile and creates a new instructor profile", async () => {
    const registrar = await signIn("registrar1");
    const [profile] = await query<{ id: number }>(
      "SELECT COALESCE(MAX(student_id), 0) + 1 AS id FROM STUDENT",
    );
    await query(
      "INSERT INTO STUDENT (student_id, university_id, first_name, last_name, email, date_of_birth) VALUES (?, ?, ?, ?, ?, ?)",
      [profile!.id, 1, "Alex", "Link", "alex.link@example.test", "2004-03-03"],
    );
    const lookup = await registrar.get(path + "/profiles").query({ role: "student", q: "Alex Link" }).expect(200);
    expect(lookup.body.profiles).toEqual([{ id: Number(profile!.id), name: "Alex Link", email: "alex.link@example.test" }]);
    const linked = { role: "student", username: "linked_student", password, profile: { id: Number(profile!.id) } };
    await registrar.post(path).send(linked).expect(201);
    await registrar.post(path).send({ ...linked, username: "linked_twice" }).expect(409);
    const assigned = await registrar.get(path + "/profiles").query({ role: "student", q: "Alex Link" }).expect(200);
    expect(assigned.body.profiles).toEqual([]);

    const instructor = await registrar.post(path).send({
      role: "instructor",
      username: "registrar_new_instructor",
      password,
      profile: { create: { firstName: "Robin", lastName: "Lee", email: "robin.lee@example.test" } },
    }).expect(201);
    const account = await signIn("registrar_new_instructor", password);
    const me = await account.get("/api/auth/me").expect(200);
    expect(me.body.user).toMatchObject({ userId: instructor.body.userId, role: "instructor", displayName: "Robin Lee" });
  });

  it("returns a neutral 409 for duplicate usernames and rolls back profile creation", async () => {
    const registrar = await signIn("registrar1");
    const duplicate = (username: string) => registrar.post(path).send(newStudent(username)).expect(409);
    const local = await duplicate("student1");
    const foreign = await duplicate("student2");
    expect(foreign.body.error).toBe(local.body.error);
    expect(await query("SELECT student_id FROM STUDENT WHERE email IN (?, ?)", [
      "student1@example.test", "student2@example.test",
    ])).toEqual([]);
  });

  it("rejects bad usernames, non-student and non-instructor roles, and passwords outside the byte limits", async () => {
    const registrar = await signIn("registrar1");
    for (const username of ["UPPER", "a-b", "xy", "name\n", "a".repeat(51)]) {
      await registrar.post(path).send(newStudent(username)).expect(400);
    }
    for (const invalidPassword of ["é".repeat(5), "é".repeat(37)]) {
      await registrar.post(path).send({ ...newStudent("invalid_password"), password: invalidPassword }).expect(400);
      await registrar.post(path + "/1/password").send({ password: invalidPassword }).expect(400);
    }
    const valid = newStudent("strict_body");
    await registrar.post(path).send({ ...valid, role: "registrar" }).expect(400);
    await registrar.post(path).send({ ...valid, universityId: 2 }).expect(400);
    await registrar.post(path + "/1/password").send({ password, universityId: 2 }).expect(400);
    await registrar.post(path + "/1/unlock").send({ universityId: 2 }).expect(400);
  });

  it("returns the same 404 for foreign or missing account and profile IDs", async () => {
    const registrar = await signIn("registrar1");
    for (const id of [2, 2147483647]) {
      await registrar.post(path + `/${id}/password`).send({ password }).expect(404);
      await registrar.post(path + `/${id}/unlock`).send({}).expect(404);
      await registrar.post(path).send({ ...newStudent("foreign_profile"), profile: { id } }).expect(404);
    }
    await registrar.post(path + "/8/password").send({ password }).expect(404); // same-university registrar
  });

  it("denies students and instructors and uses the existing CSRF guard", async () => {
    for (const username of ["student1", "instructor1"]) {
      const agent = await signIn(username);
      await agent.get(path).expect(403);
      await agent.get(path + "/profiles").query({ role: "student" }).expect(403);
      await agent.post(path).send(newStudent("forbidden")).expect(403);
      await agent.post(path + "/1/password").send({ password }).expect(403);
      await agent.post(path + "/1/unlock").send({}).expect(403);
    }
    const registrar = await signIn("registrar1");
    await registrar.post(path).set("Sec-Fetch-Site", "cross-site").send(newStudent("cross_site")).expect(403);
  });

  it("ends both old sessions through the password-hash fingerprint and accepts the new password", async () => {
    const registrar = await signIn("registrar1");
    const username = "reset_account";
    const added = await registrar.post(path).send(newStudent(username)).expect(201);
    const old = await signIn(username, password);
    const second = await signIn(username, password);
    const newPassword = "é".repeat(36); // 72 UTF-8 bytes
    const reset = await registrar.post(path + `/${added.body.userId}/password`).send({ password: newPassword }).expect(200);
    expect(reset.body).toEqual({ ok: true });

    // The reset leaves the session rows in place. The existing guard compares
    // the stored password-hash fingerprint with the new hash and rejects old cookies.
    const expired = await old.get("/api/auth/me").expect(200);
    expect(expired.body.user).toBeNull();
    const guarded = await second.get("/api/student/phones").expect(401);
    expect(guarded.body.error).toBe("Your account changed. Sign in again.");
    await request(app).post("/api/auth/login").send({ username, password }).expect(401);
    const fresh = await signIn(username, newPassword);
    expect((await fresh.get("/api/auth/me").expect(200)).body.user.username).toBe(username);
  });

  it("unlocks an account, clears failed sign-ins, and audits the change once", async () => {
    const registrar = await signIn("registrar1");
    const username = "unlock_account";
    const added = await registrar.post(path).send(newStudent(username)).expect(201);
    const { userId } = added.body;
    await query("UPDATE APP_USER SET failed_logins = ?, locked_until = NOW() + INTERVAL 10 MINUTE WHERE user_id = ?", [3, userId]);
    await request(app).post("/api/auth/login").send({ username, password }).expect(423);
    await registrar.post(path + `/${userId}/unlock`).send({}).expect(200);
    await registrar.post(path + `/${userId}/unlock`).send({}).expect(200);
    expect(await query("SELECT failed_logins, locked_until FROM APP_USER WHERE user_id = ?", [userId]))
      .toEqual([{ failed_logins: 0, locked_until: null }]);
    expect(await query("SELECT audit_id FROM AUDIT_LOG WHERE entity = 'APP_USER' AND action = 'account_unlocked' AND entity_id = ?", [userId]))
      .toHaveLength(1);
    await signIn(username, password);
  });

  it("lists only university student and instructor accounts with no hashes, including when searching", async () => {
    const registrar = await signIn("registrar1");
    const listed = await registrar.get(path).expect(200);
    const expected = await query<{ user_id: number }>(
      `SELECT a.user_id FROM APP_USER a
       LEFT JOIN STUDENT s ON a.student_id = s.student_id LEFT JOIN INSTRUCTOR i ON a.instructor_id = i.instructor_id
       WHERE s.university_id = ? OR i.university_id = ? ORDER BY a.user_id DESC`,
      [1, 1],
    );
    expect(listed.body.accounts.map((account: { user_id: number }) => account.user_id)).toEqual(expected.map((row) => row.user_id));
    expect(listed.text).not.toMatch(/password|\$2[aby]\$/i);

    const first = await registrar.get(path).query({ limit: 1 }).expect(200);
    const next = await registrar.get(path).query({ limit: 1, cursor: first.body.nextCursor }).expect(200);
    expect(first.body.accounts[0].user_id).toBe(expected[0]!.user_id);
    expect(next.body.accounts[0].user_id).toBe(expected[1]!.user_id);
    const foreign = await registrar.get(path).query({ q: "student2" }).expect(200);
    expect(foreign.body.accounts).toEqual([]);
    const local = await registrar.get(path).query({ q: "student1" }).expect(200);
    expect(local.body.accounts).toEqual([expect.objectContaining({ username: "student1", role: "student" })]);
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
  });

  it("returns the same proof by POST as by GET", async () => {
    const legacy = await request(app).get("/api/public/proofs/demo-token-1");
    const lookup = await request(app).post("/api/public/proofs/lookup").send({ token: "demo-token-1" });
    expect(legacy.status).toBe(200);
    expect(lookup.status).toBe(200);
    expect(lookup.body).toEqual(legacy.body);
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
    const all = (await registrar.get("/api/registrar/ledger?q=CS205")).body.rows as { term: string; entry_type: string }[];
    for (const type of ["Original", "Correction", "Superseded"]) {
      const res = await registrar.get(`/api/registrar/ledger?q=CS205&type=${type}`);
      expect(res.status).toBe(200);
      expect(res.body.rows.length).toBe(all.filter((r) => r.entry_type === type).length);
      expect(res.body.rows.every((r: { entry_type: string }) => r.entry_type === type)).toBe(true);
    }
    expect((await registrar.get("/api/registrar/ledger?type=Pending")).status).toBe(400);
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

describe("registrar courses", () => {
  const catalog = "/api/registrar/courses";
  const terms = "Winter 2091";
  const courseBody = (courseCode: string) => ({
    instructorId: 1, courseCode, title: "Registrar course fixture", creditHours: 4,
    term: terms, submissionDeadline: null,
  });
  const instructorCourse = (courseId: number) => `/api/instructor/courses/${courseId}`;
  const grade = (studentId = 1) => ({ grades: [{ student_id: studentId, letter_grade: "B" }] });
  const reason = { reason: "Roster update approved" };

  async function addCourse(registrar: Awaited<ReturnType<typeof signIn>>, code: string) {
    const made = await registrar.post(catalog).send(courseBody(code)).expect(201);
    return Number(made.body.courseId);
  }

  it("registrar creates and edits a course with a local instructor and preserves graded course metadata", async () => {
    const registrar = await signIn("registrar1");
    const instructor = await signIn("instructor1");
    const body = { ...courseBody("CAT-EDIT"), section: "002", submissionDeadline: "2091-01-01T10:00:00-05:00" };
    await registrar.post(catalog).send({ ...body, instructorId: 2 }).expect(404);
    await registrar.post(catalog).send({ ...body, term: "2091 Winter" }).expect(400);
    await registrar.post(catalog).send({ ...body, creditHours: 0 }).expect(400);
    await registrar.post(catalog).send({ ...body, submissionDeadline: "2091-01-01T10:00:00" }).expect(400);
    await registrar.post(catalog).send({ ...body, archived_at: null }).expect(400);
    const { body: { courseId } } = await registrar.post(catalog).send(body).expect(201);
    const path = `${catalog}/${courseId}`;
    await registrar.post(catalog).send(body).expect(409);
    await registrar.patch(path).send({}).expect(400);
    await registrar.patch(path).send({ title: "Updated course", creditHours: 3 }).expect(200);
    const detail = await registrar.get(path).expect(200);
    expect(detail.body.course).toMatchObject({
      instructor_id: 1, title: "Updated course", credit_hours: 3, section: "002",
      submission_deadline: "2091-01-01 15:00:00",
    });
    const list = await registrar.get(catalog).query({ q: "Updated course", term: terms }).expect(200);
    expect(list.body.courses.map((course: { course_id: number }) => course.course_id)).toEqual([courseId]);
    await registrar.post(path + "/enrollments").send({ studentId: 1 }).expect(201);
    await instructor.post(instructorCourse(courseId) + "/submit").send(grade()).expect(200);
    for (const change of [
      { courseCode: "CHANGED" }, { title: "Changed" }, { creditHours: 1 },
      { term: "Spring 2091" }, { section: "001" }, { submissionDeadline: null },
      { submissionDeadline: "2091-05-01T00:00:00Z" },
    ]) await registrar.patch(path).send(change).expect(409);
    await registrar.patch(path).send({ submissionDeadline: "2025-12-20T15:00:00Z" }).expect(200);
    const after = await registrar.get(path).expect(200);
    expect(after.body.course).toMatchObject({
      course_code: body.courseCode, title: "Updated course", credit_hours: 3, instructor_id: 1,
      term: terms, section: "002", submission_deadline: "2025-12-20 15:00:00", has_final: 1,
    });
    const actions = await query<{ action: string }>(
      "SELECT action FROM AUDIT_LOG WHERE entity = 'COURSE' AND entity_id = ? ORDER BY audit_id",
      [courseId],
    );
    expect(actions.map(({ action }) => action)).toEqual(["course_created", "course_updated", "course_updated"]);
  });

  it("registrar archives a completed course without hiding its ledger or blocking publication and correction", async () => {
    const registrar = await signIn("registrar1");
    const instructor = await signIn("instructor1");
    const student = await signIn("student1");
    const courseId = await addCourse(registrar, "CAT-ARCHIVE");
    const path = `${catalog}/${courseId}`;
    await registrar.post(path + "/enrollments").send({ studentId: 1 }).expect(201);
    await registrar.post(path + "/archive").send(reason).expect(409);
    await instructor.post(instructorCourse(courseId) + "/submit").send(grade()).expect(200);
    await registrar.post(path + "/archive").send({ reason: " " }).expect(400);
    await registrar.post(path + "/archive").send(reason).expect(200);
    await registrar.post(path + "/archive").send(reason).expect(200);
    const audited = await query<{ detail: unknown }>(
      "SELECT detail FROM AUDIT_LOG WHERE action = 'course_archived' AND entity_id = ?", [courseId],
    );
    expect(audited).toMatchObject([{ detail: { universityId: 1, courseId, ...reason } }]);
    const hidden = await registrar.get(catalog).query({ q: "CAT-ARCHIVE" }).expect(200);
    expect(hidden.body.courses).toEqual([]);
    const visible = await registrar.get(catalog).query({ q: "CAT-ARCHIVE", includeArchived: true }).expect(200);
    expect(visible.body.courses).toMatchObject([{ course_id: courseId, open: 0 }]);
    expect(visible.body.courses[0].archived_at).toBeTruthy();
    await registrar.post(path + "/enrollments").send({ studentId: 1 }).expect(409);
    await instructor.put(instructorCourse(courseId) + "/drafts").send(grade()).expect(400);
    await instructor.post(instructorCourse(courseId) + "/submit").send(grade()).expect(400);
    await expect(query("CALL submit_original_grade(?, ?, ?, ?, ?)", [1, 900001, 1, courseId, "A"]))
      .rejects.toThrow(/Unauthorized/);
    await expect(query("CALL submit_course_grades(?, ?, ?)", [1, courseId, JSON.stringify([{ grade_id: 900001, student_id: 1, letter_grade: "A" }])]))
      .rejects.toThrow(/Invalid batch/);
    const ledger = await registrar.get("/api/registrar/ledger").query({ q: "CAT-ARCHIVE" }).expect(200);
    const originalId = ledger.body.rows[0].grade_id;
    expect(originalId).toBeTruthy();
    const publish = await registrar.get("/api/registrar/publish").expect(200);
    const term = publish.body.terms.find((row: { term: string }) => row.term === terms);
    await registrar.post("/api/registrar/publish").send({
      term: terms, expected_count: Number(term.unpublished), expected_version: Number(term.latest_version) + 1,
    }).expect(201);
    const correction = await instructor.post("/api/instructor/corrections").send({
      grade_id: originalId, proposed_letter_grade: "A", change_reason: "Final project rubric was corrected.",
    }).expect(201);
    await registrar.post(`/api/registrar/corrections/${correction.body.request_id}`).send({ approve: true, comment: "Verified." }).expect(200);
    const history = await student.get(`/api/student/courses/${courseId}/history`).expect(200);
    expect(history.body.versions).toMatchObject([{ letter_grade: "A", supersedes_grade_id: originalId }, { grade_id: originalId }]);
  });

  it("registrar enrolls, drops with a draft, and re-enrolls before the deadline", async () => {
    const registrar = await signIn("registrar1");
    const instructor = await signIn("instructor1");
    const courseId = await addCourse(registrar, "CAT-REENROLL");
    const path = `${catalog}/${courseId}/enrollments`;
    await registrar.patch(`${catalog}/${courseId}`).send({ submissionDeadline: "2091-04-01T00:00:00Z" }).expect(200);
    await registrar.post(path).send({ studentId: 1 }).expect(201);
    await registrar.post(path).send({ studentId: 1 }).expect(409);
    // Keep the initial enrollment earlier than the reactivation, even within one wall-clock second.
    await query("UPDATE ENROLLMENT SET enrolled_at = NOW() - INTERVAL 1 DAY WHERE student_id = ? AND course_id = ?", [1, courseId]);
    const roster = await registrar.get(path).expect(200);
    await instructor.put(instructorCourse(courseId) + "/drafts").send(grade()).expect(200);
    const draft = await registrar.get(path).expect(200);
    expect(draft.body.enrollments).toMatchObject([{ student_id: 1, dropped_at: null, has_draft: 1, has_final: 0 }]);
    await registrar.post(path + "/1/drop").send(reason).expect(200);
    await registrar.post(path + "/1/drop").send(reason).expect(200);
    const dropped = await registrar.get(path).expect(200);
    expect(dropped.body.enrollments).toMatchObject([{ student_id: 1, dropped_at: expect.any(String), has_draft: 0 }]);
    await query(
      "INSERT INTO INSTRUCTOR (instructor_id, university_id, first_name, last_name, email) VALUES (?, ?, ?, ?, ?)",
      [800912, 1, "Local", "Instructor", "course-local-instructor@example.test"],
    );
    await registrar.patch(`${catalog}/${courseId}`).send({ instructorId: 800912 }).expect(409);
    await registrar.post(path).send({ studentId: 1 }).expect(201);
    const active = await registrar.get(path).expect(200);
    expect(active.body.enrollments).toMatchObject([{ student_id: 1, dropped_at: null, has_draft: 0 }]);
    expect(active.body.enrollments[0].enrolled_at > roster.body.enrollments[0].enrolled_at).toBe(true);
    const events = await query(
      "SELECT action, detail FROM AUDIT_LOG WHERE entity = 'ENROLLMENT' AND entity_id = ? ORDER BY audit_id",
      [courseId],
    );
    expect(events).toMatchObject([
      { action: "student_enrolled", detail: { courseId, studentId: 1 } },
      { action: "student_dropped", detail: { courseId, studentId: 1, draftCleared: true, ...reason } },
      { action: "student_reenrolled", detail: { courseId, studentId: 1 } },
    ]);
    const emptyId = await addCourse(registrar, "CAT-TRANSFER");
    await registrar.patch(`${catalog}/${emptyId}`).send({ instructorId: 800912 }).expect(200);
    expect((await registrar.get(`${catalog}/${emptyId}`).expect(200)).body.course.instructor_id).toBe(800912);
  });

  it("enrollment actions reject foreign students, closed courses, and drops with a final grade", async () => {
    const registrar = await signIn("registrar1");
    const instructor = await signIn("instructor1");
    const courseId = await addCourse(registrar, "CAT-GUARDS");
    const coursePath = `${catalog}/${courseId}`;
    const path = coursePath + "/enrollments";
    const missing = await registrar.post(path).send({ studentId: 987654 }).expect(404);
    const foreign = await registrar.post(path).send({ studentId: 2 }).expect(404);
    expect(foreign.body.error).toBe(missing.body.error);
    const search = await registrar.get(catalog + "/profiles").query({ role: "student", q: "aisha.rahman@stanford.edu" }).expect(200);
    expect(search.body.profiles).toEqual([]);
    await registrar.post(path + "/2/drop").send(reason).expect(404);
    await registrar.post(path).send({ studentId: 1, universityId: 1 }).expect(400);
    await registrar.patch(coursePath).send({ submissionDeadline: "2025-12-20T15:00:00Z" }).expect(200);
    await registrar.post(path).send({ studentId: 1 }).expect(409);
    await registrar.patch(coursePath).send({ submissionDeadline: null }).expect(200);
    await registrar.post(path).send({ studentId: 1 }).expect(201);
    await registrar.patch(coursePath).send({ submissionDeadline: "2025-12-20T15:00:00Z" }).expect(200);
    await registrar.post(path + "/1/drop").send(reason).expect(409);
    await registrar.patch(coursePath).send({ submissionDeadline: null }).expect(200);
    await instructor.post(instructorCourse(courseId) + "/submit").send(grade()).expect(200);
    const gradedDrop = await registrar.post(path + "/1/drop").send(reason).expect(409);
    expect(gradedDrop.body.error).toMatch(/final grade/);
    await expect(query("UPDATE ENROLLMENT SET dropped_at=NOW() WHERE student_id=? AND course_id=?", [1, courseId]))
      .rejects.toThrow(/final grade/);
  });

  it("dropped enrollments are excluded from rosters and draft and original-grade submissions", async () => {
    const registrar = await signIn("registrar1");
    const instructor = await signIn("instructor1");
    const student = await signIn("student1");
    const courseId = await addCourse(registrar, "CAT-DROPPED");
    const path = `${catalog}/${courseId}/enrollments`;
    const otherStudent = 800913;
    await query(
      "INSERT INTO STUDENT (student_id, university_id, first_name, last_name, email, date_of_birth) VALUES (?, ?, ?, ?, ?, ?)",
      [otherStudent, 1, "Local", "Student", "course-local-student@example.test", "2000-01-01"],
    );
    await registrar.post(path).send({ studentId: 1 }).expect(201);
    await registrar.post(path).send({ studentId: otherStudent }).expect(201);
    await registrar.post(path + "/1/drop").send(reason).expect(200);
    const roster = await instructor.get(instructorCourse(courseId) + "/roster").expect(200);
    expect(roster.body.roster).toMatchObject([{ student_id: otherStudent }]);
    const courses = await instructor.get("/api/instructor/courses").expect(200);
    const course = courses.body.courses.find((row: { course_id: number }) => row.course_id === courseId);
    expect(Number(course.enrolled)).toBe(1);
    const { body: { transcript } } = await student.get("/api/student/transcript").expect(200);
    expect(transcript.some((row: { course_id: number }) => row.course_id === courseId)).toBe(false);
    await student.get(`/api/student/courses/${courseId}/history`).expect(404);
    await instructor.put(instructorCourse(courseId) + "/drafts").send(grade()).expect(409);
    await instructor.put(instructorCourse(courseId) + "/drafts").send({ grades: [{ student_id: 1, letter_grade: null }] }).expect(409);
    await expect(query(
      "INSERT INTO GRADE_DRAFT (student_id, course_id, letter_grade, saved_at) VALUES (?, ?, ?, NOW())",
      [1, courseId, "A"],
    )).rejects.toThrow(/not enrolled/);
    await instructor.post(instructorCourse(courseId) + "/submit").send(grade()).expect(400);
    await expect(query("CALL submit_original_grade(?, ?, ?, ?, ?)", [1, 900001, 1, courseId, "A"]))
      .rejects.toThrow(/unenrolled/);
    await instructor.post(instructorCourse(courseId) + "/submit").send(grade(otherStudent)).expect(200);
    const gradeRows = await query("SELECT student_id FROM GRADE WHERE course_id = ?", [courseId]);
    expect(gradeRows).toEqual([{ student_id: otherStudent }]);
  });

  it("registrar course and roster routes return 404 for a cross-university course id", async () => {
    const registrar = await signIn("registrar1");
    const missing = await registrar.get(catalog + "/987654").expect(404);
    const foreign = await registrar.get(catalog + "/2").expect(404);
    expect(foreign.body.error).toBe(missing.body.error);
    await registrar.patch(catalog + "/2").send({ title: "Foreign course" }).expect(404);
    await registrar.post(catalog + "/2/archive").send(reason).expect(404);
    await registrar.get(catalog + "/2/enrollments").expect(404);
    await registrar.post(catalog + "/2/enrollments").send({ studentId: 1 }).expect(404);
    await registrar.post(catalog + "/2/enrollments/1/drop").send(reason).expect(404);
  });

  it("course catalog and roster reject student and instructor requests with 403", async () => {
    for (const username of ["student1", "instructor1"]) {
      const agent = await signIn(username);
      await agent.get(catalog).expect(403);
      await agent.get(catalog + "/1/enrollments").expect(403);
      await agent.post(catalog).send(courseBody("FORBIDDEN")).expect(403);
      await agent.post(catalog + "/1/enrollments").send({ studentId: 1 }).expect(403);
    }
  });
});

describe("registrar people and account lifecycle", () => {
  const base = "/api/registrar";
  const accounts = base + "/accounts";
  const courses = base + "/courses";
  const reason = { reason: "The profile is no longer in use." };
  const password = "profile-test-password";
  const course = {
    instructorId: 1, courseCode: "PEOPLE-TEST", title: "Profile test", creditHours: 3,
    term: "Fall 2090", section: "001", submissionDeadline: null,
  };

  async function createPerson(registrar: Awaited<ReturnType<typeof signIn>>, role: "student" | "instructor", username: string) {
    const created = await registrar.post(accounts).send({
      role, username, password,
      profile: { create: {
        firstName: "Morgan", lastName: "Profile", email: `${username}@example.test`,
        ...(role === "student" ? { dateOfBirth: "2001-02-03" } : {}),
      } },
    }).expect(201);
    const userId = Number(created.body.userId);
    const [linked] = await query<{ id: number }>(`SELECT ${role}_id AS id FROM APP_USER WHERE user_id = ?`, [userId]);
    return { userId, id: linked!.id, path: `${base}/${role}s/${linked!.id}` };
  }

  it("registrar edits scoped profiles and archives them only when academic obligations allow it", async () => {
    const registrar = await signIn("registrar1");
    const student = await createPerson(registrar, "student", "people_student");
    const instructor = await createPerson(registrar, "instructor", "people_instructor");
    await registrar.patch(student.path).send({}).expect(400);
    await registrar.patch(student.path).send({ dateOfBirth: "2099-01-01" }).expect(400);
    await registrar.patch(student.path).send({ firstName: "Riley", universityId: 2 }).expect(400);
    await registrar.patch(student.path).send({
      firstName: "Riley", lastName: "Test", email: "riley.people@example.test", dateOfBirth: "2002-03-04", netid: "rp7310",
    }).expect(200);
    await registrar.patch(instructor.path).send({ firstName: "Avery", lastName: "Test", email: null, department: "Math" }).expect(200);

    const found = await registrar.get(base + "/students").query({ q: "rp7310" }).expect(200);
    expect(found.body.students).toMatchObject([{ id: student.id, first_name: "Riley", user_id: student.userId }]);
    const details = await registrar.get(student.path).expect(200);
    expect(details.body.profile).toMatchObject({ date_of_birth: "2002-03-04", email: "riley.people@example.test" });
    const staff = await registrar.get(base + "/instructors").query({ q: "Math" }).expect(200);
    expect(staff.body.instructors).toContainEqual(expect.objectContaining({ id: instructor.id, email: null, department: "Math" }));

    const { body: { courseId } } = await registrar.post(courses).send({ ...course, instructorId: instructor.id }).expect(201);
    const enrollment = `${courses}/${courseId}/enrollments`;
    await registrar.post(enrollment).send({ studentId: student.id }).expect(201);
    await registrar.post(student.path + "/archive").send({ reason: " " }).expect(400);
    await registrar.post(student.path + "/archive").send(reason).expect(409);
    await registrar.post(instructor.path + "/archive").send(reason).expect(409);

    const teacher = await signIn("people_instructor", password);
    await teacher.post(`/api/instructor/courses/${courseId}/submit`).send({
      grades: [{ student_id: student.id, letter_grade: "A" }],
    }).expect(200);
    const { body: { terms } } = await registrar.get(base + "/publish").expect(200);
    const term = terms.find((row: { term: string }) => row.term === course.term);
    await registrar.post(base + "/publish").send({
      term: course.term, expected_count: Number(term.unpublished), expected_version: Number(term.latest_version) + 1,
    }).expect(201);
    const learner = await signIn("people_student", password);
    const transcript = await learner.get("/api/student/transcript").expect(200);
    expect(transcript.body.transcript).toMatchObject([{ course_id: courseId, letter_grade: "A", grade_status: "Sealed" }]);
    const gradeId = transcript.body.transcript[0].grade_id as number;
    const proof = await learner.post("/api/student/proofs").send({
      grade_ids: [gradeId], organization_name: "Acme", contact_email: "hr@acme.test", expires_in_days: 7,
    }).expect(201);

    await registrar.post(student.path + "/archive").send(reason).expect(200);
    await registrar.post(student.path + "/archive").send(reason).expect(200);
    await registrar.post(`${courses}/${courseId}/archive`).send(reason).expect(200);
    await registrar.post(instructor.path + "/archive").send(reason).expect(200);
    await registrar.patch(student.path).send({ firstName: "Other" }).expect(409);
    const lookup = await request(app).post("/api/public/proofs/lookup").send({ token: proof.body.token }).expect(200);
    expect(lookup.body.proof.status).toBe("Valid");
    expect(lookup.body.grades).toMatchObject([{ grade_id: gradeId }]);
    const ledger = await registrar.get(base + "/ledger").query({ q: course.courseCode }).expect(200);
    expect(ledger.body.rows).toMatchObject([{ grade_id: gradeId, letter_grade: "A" }]);

    const hidden = await registrar.get(base + "/students").query({ q: "rp7310" }).expect(200);
    expect(hidden.body.students).toEqual([]);
    const archived = await registrar.get(base + "/students").query({ q: "rp7310", includeArchived: true }).expect(200);
    expect(archived.body.students).toMatchObject([{ id: student.id, archived_at: expect.any(String) }]);
    for (const person of [student, instructor]) {
      const account = await registrar.get(`${accounts}/${person.userId}`).expect(200);
      expect(account.body.account.disabled_at).toBeTruthy();
      expect(account.body.account.profile_archived_at).toBeTruthy();
    }
    const events = await query(
      `SELECT action, detail FROM AUDIT_LOG
       WHERE (entity = 'STUDENT' AND entity_id = ?)
          OR (entity = 'APP_USER' AND entity_id = ? AND action IN ('account_created', 'account_deactivated'))
       ORDER BY audit_id`,
      [student.id, student.userId],
    );
    expect(events).toMatchObject([
      { action: "student_created" }, { action: "account_created" },
      { action: "student_updated", detail: { universityId: 1 } },
      { action: "student_archived", detail: { universityId: 1, ...reason } },
      { action: "account_deactivated", detail: { universityId: 1, ...reason } },
    ]);
  });

  it("refuses new accounts, enrollments, and assignments for archived profiles", async () => {
    const registrar = await signIn("registrar1");
    const { body: { user: { userId: actorId } } } = await registrar.get("/api/auth/me").expect(200);
    const db = await pool.getConnection();
    let studentId: number;
    let instructorId: number;
    try {
      await db.query("CALL create_student_profile(?, ?, ?, ?, ?, ?, @student)", [actorId, "Sam", "Archive", "sam.archive@example.test", "2000-01-01", null]);
      await db.query("CALL create_instructor_profile(?, ?, ?, ?, @instructor)", [actorId, "Sam", "Archive", "staff.archive@example.test"]);
      const [rows] = await db.query<import("mysql2/promise").RowDataPacket[]>("SELECT @student AS studentId, @instructor AS instructorId");
      ({ studentId, instructorId } = rows[0] as { studentId: number; instructorId: number });
    } finally {
      db.release();
    }
    const { body: { courseId } } = await registrar.post(courses).send({ ...course, courseCode: "PEOPLE-NO-ENROLL" }).expect(201);
    const enrollment = `${courses}/${courseId}/enrollments`;
    await registrar.post(enrollment).send({ studentId }).expect(201);
    await registrar.post(`${enrollment}/${studentId}/drop`).send(reason).expect(200);
    await registrar.post(`${base}/students/${studentId}/archive`).send(reason).expect(200);
    await registrar.post(`${base}/instructors/${instructorId}/archive`).send(reason).expect(200);

    for (const [role, id] of [["student", studentId], ["instructor", instructorId]] as const) {
      await registrar.post(accounts).send({ role, username: `archived_${role}`, password, profile: { id } }).expect(409);
      const picker = await registrar.get(accounts + "/profiles").query({ role, q: String(id) }).expect(200);
      expect(picker.body.profiles).toEqual([]);
    }
    await registrar.post(enrollment).send({ studentId }).expect(409);
    await registrar.post(courses).send({ ...course, instructorId }).expect(409);
    await expect(query("UPDATE ENROLLMENT SET dropped_at = NULL WHERE student_id = ? AND course_id = ?", [studentId, courseId]))
      .rejects.toThrow(/student is archived/);
    await expect(query("INSERT INTO COURSE (instructor_id, course_code, title, credit_hours, term) VALUES (?, ?, ?, ?, ?)",
      [instructorId, "PEOPLE-DB", "Profile check", 3, "Fall 2090"])).rejects.toThrow(/instructor is archived/);
  });

  it("returns the wrong-password 401 for a deactivated account and ends existing sessions", async () => {
    const registrar = await signIn("registrar1");
    const username = "people_deactivate";
    const { userId } = await createPerson(registrar, "student", username);
    const session = await signIn(username, password);
    const oldSession = await signIn(username, password);
    const login = (password: string) => request(app).post("/api/auth/login").send({ username, password }).expect(401);
    const wrong = await login("wrong password");
    await registrar.post(`${accounts}/${userId}/deactivate`).send({}).expect(400);
    await registrar.post(`${accounts}/${userId}/deactivate`).send(reason).expect(200);
    await registrar.post(`${accounts}/${userId}/deactivate`).send(reason).expect(200);
    const disabled = await login(password);
    expect(disabled.body.error).toBe(wrong.body.error);
    expect((await session.get("/api/auth/me").expect(200)).body.user).toBeNull();
    await session.get("/api/student/transcript").expect(401);
    await registrar.post(`${accounts}/${userId}/reactivate`).send({}).expect(200);
    expect((await oldSession.get("/api/auth/me").expect(200)).body.user).toBeNull();
    await signIn(username, password);
    const events = await query(
      "SELECT action FROM AUDIT_LOG WHERE entity = 'APP_USER' AND entity_id = ? AND action IN ('account_deactivated', 'account_reactivated') ORDER BY audit_id",
      [userId],
    );
    expect(events).toEqual([{ action: "account_deactivated" }, { action: "account_reactivated" }]);
  });

  it("refuses reactivation when the linked profile is archived", async () => {
    const registrar = await signIn("registrar1");
    const person = await createPerson(registrar, "student", "people_archived_login");
    await registrar.post(person.path + "/archive").send(reason).expect(200);
    await registrar.post(`${accounts}/${person.userId}/reactivate`).send({}).expect(409);
    await request(app).post("/api/auth/login").send({ username: "people_archived_login", password }).expect(401);
  });

  it("returns the same 404 for missing and cross-university profiles and excludes registrar accounts", async () => {
    const registrar = await signIn("registrar1");
    for (const directory of ["students", "instructors"]) {
      const missing = await registrar.get(`${base}/${directory}/2147483647`).expect(404);
      const foreign = await registrar.get(`${base}/${directory}/2`).expect(404);
      expect(foreign.body.error).toBe(missing.body.error);
      await registrar.patch(`${base}/${directory}/2`).send({ firstName: "Foreign" }).expect(404);
      await registrar.post(`${base}/${directory}/2/archive`).send(reason).expect(404);
    }
    const [foreign] = await query<{ user_id: number }>("SELECT user_id FROM APP_USER WHERE username = ?", ["student2"]);
    const [actor] = await query<{ user_id: number }>("SELECT user_id FROM APP_USER WHERE username = ?", ["registrar1"]);
    for (const id of [foreign!.user_id, actor!.user_id]) {
      await registrar.get(`${accounts}/${id}`).expect(404);
      await registrar.post(`${accounts}/${id}/deactivate`).send(reason).expect(404);
      await registrar.post(`${accounts}/${id}/reactivate`).send(reason).expect(404);
    }
  });

  it("returns 403 for student and instructor access to registrar people and account actions", async () => {
    for (const username of ["student1", "instructor1"]) {
      const agent = await signIn(username);
      for (const directory of ["students", "instructors"]) {
        await agent.get(`${base}/${directory}`).expect(403);
        await agent.patch(`${base}/${directory}/1`).send({ firstName: "Other" }).expect(403);
        await agent.post(`${base}/${directory}/1/archive`).send(reason).expect(403);
      }
      await agent.post(accounts + "/1/deactivate").send(reason).expect(403);
    }
  });
});
