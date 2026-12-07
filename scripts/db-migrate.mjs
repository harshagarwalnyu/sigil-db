import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, dbConfig, rosterView, schemaStatements, sqlCode } from "./db-schema.mjs";

// Keep DDL fixed, and use the same definitions loaded by db:setup.
const columns = [
  ["COURSE", "archived_at", "ALTER TABLE COURSE ADD COLUMN archived_at DATETIME NULL"],
  ["ENROLLMENT", "dropped_at", "ALTER TABLE ENROLLMENT ADD COLUMN dropped_at DATETIME NULL"],
  ["STUDENT", "archived_at", "ALTER TABLE STUDENT ADD COLUMN archived_at DATETIME NULL"],
  ["INSTRUCTOR", "archived_at", "ALTER TABLE INSTRUCTOR ADD COLUMN archived_at DATETIME NULL"],
  ["APP_USER", "disabled_at", "ALTER TABLE APP_USER ADD COLUMN disabled_at DATETIME NULL"],
  ["APP_USER", "session_version", "ALTER TABLE APP_USER ADD COLUMN session_version INT UNSIGNED NOT NULL DEFAULT 0"],
];
const indexes = [
  ["STUDENT", "student_university_email",
    "ALTER TABLE STUDENT DROP INDEX email, ADD UNIQUE KEY student_university_email (university_id, email)"],
  ["STUDENT", "student_university_netid",
    "ALTER TABLE STUDENT DROP INDEX netid, ADD UNIQUE KEY student_university_netid (university_id, netid)"],
  ["STUDENT", "student_university_number",
    "ALTER TABLE STUDENT DROP INDEX student_number, ADD UNIQUE KEY student_university_number (university_id, student_number)"],
  ["INSTRUCTOR", "instructor_university_email",
    "ALTER TABLE INSTRUCTOR DROP INDEX email, ADD UNIQUE KEY instructor_university_email (university_id, email)"],
];
const workflowObjects = new Set([
  "enrollment_before_insert", "enrollment_before_update", "grade_draft_before_insert", "grade_draft_before_update",
  "check_enrollment_open", "check_grade_draft", "submit_original_grade", "submit_course_grades",
]);

async function appRoutineGrants(db, cfg, definitions) {
  // DROP PROCEDURE revokes its explicit grants.
  if (cfg.database !== "sigil") return new Map();
  try {
    await db.query("SHOW GRANTS FOR role_app");
    return new Map(definitions.flatMap((grant) => {
      const name = /^GRANT EXECUTE ON PROCEDURE sigil\.(\w+) TO role_app$/i.exec(grant)?.[1];
      return name ? [[name, grant]] : [];
    }));
  } catch (err) {
    // Hosted databases can use their schema account directly, without the optional SQL roles.
    if (["ER_NONEXISTING_GRANT", "ER_TABLEACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR", "ER_SPECIFIC_ACCESS_DENIED_ERROR"].includes(err.code)) return new Map();
    throw err;
  }
}

export async function migrateDatabase(cfg = dbConfig()) {
  const workflows = schemaStatements("sql/02_advanced/ui_workflows.sql").filter((statement) => {
    const object = /^(?:DROP|CREATE) (?:TRIGGER|PROCEDURE) (?:IF EXISTS )?(\w+)/i.exec(sqlCode(statement));
    return object && workflowObjects.has(object[1]);
  });
  const roster = rosterView();
  const db = await connect(cfg);
  try {
    const [[lock]] = await db.query("SELECT GET_LOCK(?, 60) AS held", ["sigil-ids:grade"]);
    if (!lock.held) throw new Error("Could not acquire the grade lock for migration");
    const [tables] = await db.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME IN (?, ?)`,
      ["COURSE", "ENROLLMENT"],
    );
    if (!tables.length) {
      console.log("No course schema to migrate. db:setup will load the current schema.");
      return;
    }
    if (tables.length !== 2) throw new Error("Incomplete course schema");
    for (const [table, column, ddl] of columns) {
      const [rows] = await db.query(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        [table, column],
      );
      if (!rows.length) await db.query(ddl);
    }
    for (const [table, name, ddl] of indexes) {
      const [rows] = await db.query(
        "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?",
        [table, name],
      );
      if (!rows.length) await db.query(ddl);
    }
    const definitions = schemaStatements("sql/05_security/grants.sql").map(sqlCode);
    const routineGrants = await appRoutineGrants(db, cfg, definitions);
    const statements = [
      ...workflows,
      ...schemaStatements("sql/02_advanced/accounts.sql"),
      ...schemaStatements("sql/02_advanced/profiles.sql"),
    ];
    for (const statement of statements) {
      await db.query(statement);
      const routine = /^CREATE PROCEDURE (\w+)/i.exec(sqlCode(statement))?.[1];
      const grant = routineGrants.get(routine);
      if (grant) await db.query(grant);
    }
    await db.query("DROP VIEW IF EXISTS my_roster");
    await db.query(roster);
    // Refresh account-backed views installed by the optional grants script.
    const [views] = await db.query("SELECT TABLE_NAME FROM information_schema.VIEWS WHERE TABLE_SCHEMA = DATABASE()");
    const installedViews = new Set(views.map(({ TABLE_NAME }) => TABLE_NAME));
    for (const statement of definitions) {
      const name = /^CREATE OR REPLACE SQL SECURITY DEFINER VIEW (\w+) AS\b/i.exec(statement)?.[1];
      if (name && name !== "my_roster" && installedViews.has(name) && statement.includes("JOIN APP_USER")) {
        await db.query(statement);
      }
    }
    console.log("Registrar course, profile and account schema is current.");
  } finally {
    // Closing the connection also releases the named lock, including on failure.
    await db.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  migrateDatabase().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
