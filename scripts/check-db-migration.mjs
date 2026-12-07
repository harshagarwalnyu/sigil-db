import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect, dbConfig, schemaStatements } from "./db-schema.mjs";
import { migrateDatabase } from "./db-migrate.mjs";
import { setupDatabase } from "./db-setup.mjs";

async function snapshot(db) {
  const [columns] = await db.query(
    `SELECT TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?)
     ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    ["COURSE", "ENROLLMENT"],
  );
  const [triggers] = await db.query(
    `SELECT TRIGGER_NAME, EVENT_MANIPULATION, EVENT_OBJECT_TABLE, ACTION_TIMING, ACTION_STATEMENT
     FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() ORDER BY TRIGGER_NAME`,
  );
  const [keys] = await db.query(
    `SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, ORDINAL_POSITION, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?)
     ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
    ["COURSE", "ENROLLMENT"],
  );
  const [routines] = await db.query(
    `SELECT ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_DEFINITION
     FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() ORDER BY ROUTINE_NAME`,
  );
  const [views] = await db.query(
    `SELECT TABLE_NAME, VIEW_DEFINITION FROM information_schema.VIEWS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?) ORDER BY TABLE_NAME`,
    ["COURSE_CONTEXT", "my_roster"],
  );
  return { columns, keys, triggers, routines, views: views.map(({ TABLE_NAME, VIEW_DEFINITION }) =>
    [TABLE_NAME, VIEW_DEFINITION.replaceAll(`\`${db.config.database}\`.`, "")]) };
}

function data(db) {
  return db.query(
    `SELECT (SELECT COUNT(*) FROM COURSE) AS courses, (SELECT COUNT(*) FROM ENROLLMENT) AS enrollments,
            (SELECT COUNT(*) FROM GRADE) AS grades, (SELECT COUNT(*) FROM AUDIT_LOG) AS audit_entries`,
  ).then(([rows]) => rows);
}

async function check(previousRoot) {
  if (!previousRoot) throw new Error("Usage: npm run db:check-migration -- <previous SQL source root>");
  const previous = schemaStatements("build.sql", previousRoot);
  if (process.env.DATABASE_URL || process.env.JAWSDB_URL) throw new Error("Use a local DB_* connection for this check");
  const cfg = dbConfig();
  const suffix = randomBytes(6).toString("hex");
  const old = { ...cfg, database: `sigil_migration_old_${suffix}` };
  const fresh = { ...cfg, database: `sigil_migration_fresh_${suffix}` };
  const oldDb = await connect(old);
  const restricted = `sigil_migration_${suffix}`;
  const password = randomBytes(20).toString("hex");
  let createdRole = false;
  try {
    for (const statement of previous) await oldDb.query(statement);
    const before = await data(oldDb);
    const [[{ count }]] = await oldDb.query(
      `SELECT COUNT(*) AS count FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
       AND ((TABLE_NAME = 'COURSE' AND COLUMN_NAME = 'archived_at')
         OR (TABLE_NAME = 'ENROLLMENT' AND COLUMN_NAME = 'dropped_at'))`,
    );
    assert.equal(count, 0, "The fixture must use the schema before the migration");
    const [[{ zone }]] = await oldDb.query("SELECT @@global.time_zone AS zone");
    await oldDb.query("SET SESSION time_zone=?", [process.env.SIGIL_LEGACY_TIME_ZONE ?? zone]);
    const [[{ deadlineEpoch }]] = await oldDb.query("SELECT UNIX_TIMESTAMP(submission_deadline) AS deadlineEpoch FROM COURSE WHERE course_id=1");
    await oldDb.query("SET SESSION time_zone='+00:00'");
    const beforeSchema = await snapshot(oldDb);
    await oldDb.query("CREATE USER ?@'%' IDENTIFIED BY ?", [restricted, password]);
    await oldDb.query("GRANT SELECT, CREATE, DROP ON ??.* TO ?@'%'", [old.database, restricted]);
    await assert.rejects(
      migrateDatabase({ ...old, user: restricted, password }),
      /capability preflight failed before live DDL/,
    );
    assert.deepEqual(await snapshot(oldDb), beforeSchema, "Failed preflight must leave live objects unchanged");
    const [[{ probes }]] = await oldDb.query(
      "SELECT COUNT(*) AS probes FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME LIKE 'sigil\\_probe\\_%'",
    );
    assert.equal(probes, 0, "A denied preflight must clean up its scratch table");

    await oldDb.query("SHOW GRANTS FOR role_app").catch(async (error) => {
      if (error.code !== "ER_NONEXISTING_GRANT") throw error;
      await oldDb.query("CREATE ROLE role_app");
      createdRole = true;
    });
    await oldDb.query("GRANT EXECUTE ON PROCEDURE ??.submit_course_grades TO role_app", [old.database]);
    await oldDb.query("GRANT UPDATE (instructor_id) ON ??.COURSE TO role_app", [old.database]);
    await oldDb.query("GRANT INSERT (student_id, course_id, enrolled_at) ON ??.ENROLLMENT TO role_app", [old.database]);
    await assert.rejects(migrateDatabase(old, { afterDrop(_db, { name }) {
      if (name === "submit_course_grades") throw new Error("injected interruption after DROP PROCEDURE");
    } }), /injected interruption/);
    await assert.rejects(oldDb.query("SHOW CREATE PROCEDURE submit_course_grades"), { code: "ER_SP_DOES_NOT_EXIST" });
    await assert.rejects(oldDb.query("SELECT version FROM SCHEMA_VERSION"), { code: "ER_NO_SUCH_TABLE" });
    const submissionGrant = `GRANT EXECUTE ON PROCEDURE \`${old.database}\`.\`submit_course_grades\` TO \`role_app\`@\`%\``;
    const [interruptedGrants] = await oldDb.query("SHOW GRANTS FOR role_app");
    assert.ok(!interruptedGrants.some((row) => Object.values(row).includes(submissionGrant)), "DROP must remove the old grant");
    await migrateDatabase(old);
    const [recoveredGrants] = await oldDb.query("SHOW GRANTS FOR role_app");
    assert.ok(recoveredGrants.some((row) => Object.values(row).includes(submissionGrant)), "Retry must restore EXECUTE");
    assert.ok(recoveredGrants.some((row) => Object.values(row)[0].includes(".`registrar_write_enrollment`")), "Retry must grant the new write routine");
    for (const row of recoveredGrants) {
      const grant = Object.values(row)[0];
      if (grant.includes(`ON \`${old.database}\`.`)) assert.doesNotMatch(grant, /\b(?:UPDATE|INSERT|DELETE)\b/);
    }
    const [[{ version }]] = await oldDb.query("SELECT version FROM SCHEMA_VERSION");
    assert.equal(version, "registrar-courses-v2");
    const [[{ submission_deadline }]] = await oldDb.query("SELECT submission_deadline FROM COURSE WHERE course_id=1");
    assert.equal(submission_deadline, new Date(Number(deadlineEpoch) * 1000).toISOString().slice(0, 19).replace("T", " "),
      "The retry must convert legacy deadlines to UTC exactly once");
    const first = await snapshot(oldDb);
    await migrateDatabase(old);
    assert.deepEqual(await snapshot(oldDb), first, "The second migration must leave the schema unchanged");
    assert.deepEqual(await data(oldDb), before, "Migration must preserve existing rows");
    await migrateDatabase(fresh);
    await setupDatabase(fresh);
    const freshDb = await connect(fresh);
    try {
      assert.deepEqual(first, await snapshot(freshDb), "Migration and fresh setup must produce the same schema");
      await migrateDatabase(fresh);
      assert.deepEqual(first, await snapshot(freshDb), "A freshly set up schema must also be safe to migrate");
    } finally {
      await freshDb.end();
    }
    console.log("PASS: failed preflight left live objects unchanged; interrupted swap recovered objects and grants; migration preserved rows and matched fresh setup");
  } finally {
    try {
      await oldDb.query("DROP USER IF EXISTS ?@'%'", [restricted]);
      if (createdRole) await oldDb.query("DROP ROLE role_app");
      else {
        for (const cfg of [old, fresh]) {
          await oldDb.query("REVOKE IF EXISTS SELECT, LOCK TABLES ON ??.* FROM role_app", [cfg.database]);
        }
      }
      await oldDb.query("DROP DATABASE IF EXISTS ??", [fresh.database]);
      await oldDb.query("DROP DATABASE IF EXISTS ??", [old.database]);
    } finally {
      await oldDb.end();
    }
  }
}

check(process.argv[2]).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
