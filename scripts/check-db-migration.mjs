import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect, dbConfig, schemaStatements } from "./db-schema.mjs";
import { migrateDatabase } from "./db-migrate.mjs";
import { setupDatabase } from "./db-setup.mjs";

async function snapshot(db) {
  const [columns] = await db.query(
    `SELECT TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?, ?, ?, ?)
     ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    ["COURSE", "ENROLLMENT", "STUDENT", "INSTRUCTOR", "APP_USER"],
  );
  const [triggers] = await db.query(
    `SELECT TRIGGER_NAME, EVENT_MANIPULATION, EVENT_OBJECT_TABLE, ACTION_TIMING, ACTION_STATEMENT
     FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() ORDER BY TRIGGER_NAME`,
  );
  const [keys] = await db.query(
    `SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, ORDINAL_POSITION, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?, ?, ?, ?)
     ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
    ["COURSE", "ENROLLMENT", "STUDENT", "INSTRUCTOR", "APP_USER"],
  );
  const [routines] = await db.query(
    `SELECT ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_DEFINITION
     FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() ORDER BY ROUTINE_NAME`,
  );
  const [uniqueIndexes] = await db.query(
    `SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?, ?) AND NON_UNIQUE = 0
     ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
    ["STUDENT", "INSTRUCTOR", "APP_USER"],
  );
  const [views] = await db.query(
    `SELECT TABLE_NAME, VIEW_DEFINITION FROM information_schema.VIEWS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?) ORDER BY TABLE_NAME`,
    ["COURSE_CONTEXT", "my_roster"],
  );
  return { columns, keys, uniqueIndexes, triggers, routines, views: views.map(({ TABLE_NAME, VIEW_DEFINITION }) =>
    [TABLE_NAME, VIEW_DEFINITION.replaceAll(`\`${db.config.database}\`.`, "")]) };
}

function data(db) {
  return db.query(
    `SELECT (SELECT COUNT(*) FROM STUDENT) AS students, (SELECT COUNT(*) FROM INSTRUCTOR) AS instructors,
            (SELECT COUNT(*) FROM APP_USER) AS accounts, (SELECT COUNT(*) FROM COURSE) AS courses, (SELECT COUNT(*) FROM ENROLLMENT) AS enrollments,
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
  try {
    for (const statement of previous) await oldDb.query(statement);
    const before = await data(oldDb);
    const [[{ count }]] = await oldDb.query(
      `SELECT COUNT(*) AS count FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
       AND ((TABLE_NAME = 'COURSE' AND COLUMN_NAME = 'archived_at')
         OR (TABLE_NAME = 'ENROLLMENT' AND COLUMN_NAME = 'dropped_at')
         OR (TABLE_NAME IN ('STUDENT', 'INSTRUCTOR') AND COLUMN_NAME = 'archived_at')
         OR (TABLE_NAME = 'APP_USER' AND COLUMN_NAME IN ('disabled_at', 'session_version')))`,
    );
    assert.equal(count, 0, "The fixture must use the schema before the migration");
    await migrateDatabase(old);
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
    console.log("PASS: two migrations preserved existing rows and matched fresh setup");
  } finally {
    try {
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
