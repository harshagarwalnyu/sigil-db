import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, dbConfig, rosterView, schemaStatements, sqlCode } from "./db-schema.mjs";

// Keep DDL fixed, and use the same definitions loaded by db:setup.
const columns = [
  ["COURSE", "archived_at", "ALTER TABLE COURSE ADD COLUMN archived_at DATETIME NULL"],
  ["ENROLLMENT", "dropped_at", "ALTER TABLE ENROLLMENT ADD COLUMN dropped_at DATETIME NULL"],
];
const workflowObjects = new Set([
  "enrollment_before_insert", "enrollment_before_update", "grade_draft_before_insert", "grade_draft_before_update",
  "check_enrollment_open", "check_grade_draft", "submit_original_grade", "submit_course_grades",
]);

async function existingSubmissionGrant(db, cfg) {
  // DROP PROCEDURE revokes its explicit grants. Preserve the grant installed by grants.sql.
  if (cfg.database !== "sigil") return null;
  const grant = schemaStatements("sql/05_security/grants.sql").map(sqlCode)
    .find((statement) => statement === "GRANT EXECUTE ON PROCEDURE sigil.submit_course_grades TO role_app");
  if (!grant) throw new Error("Missing submit_course_grades grant in grants.sql");
  try {
    const [rows] = await db.query("SHOW GRANTS FOR role_app");
    const installed = rows.some((row) =>
      Object.values(row).includes("GRANT EXECUTE ON PROCEDURE `sigil`.`submit_course_grades` TO `role_app`@`%`"),
    );
    return installed ? grant : null;
  } catch (err) {
    // Hosted databases can use their schema account directly, without the optional SQL roles.
    if (["ER_NONEXISTING_GRANT", "ER_TABLEACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR", "ER_SPECIFIC_ACCESS_DENIED_ERROR"].includes(err.code)) return null;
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
    if (tables.length !== columns.length) throw new Error("Incomplete course schema");
    for (const [table, column, ddl] of columns) {
      const [rows] = await db.query(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
        [table, column],
      );
      if (!rows.length) await db.query(ddl);
    }
    const submissionGrant = await existingSubmissionGrant(db, cfg);
    for (const statement of workflows) {
      await db.query(statement);
      if (submissionGrant && /^CREATE PROCEDURE submit_course_grades\b/i.test(sqlCode(statement))) {
        await db.query(submissionGrant);
      }
    }
    await db.query("DROP VIEW IF EXISTS my_roster");
    await db.query(roster);
    // Registrar account routines (PR #30). Each one is DROP IF EXISTS + CREATE, so this is idempotent.
    // DROP PROCEDURE revokes EXECUTE, so re-grant role_app where the optional SQL roles are installed.
    const accountStatements = schemaStatements("sql/02_advanced/accounts.sql");
    const accountRoutines = new Set(accountStatements.map((s) => /^CREATE PROCEDURE (\w+)/i.exec(sqlCode(s))?.[1]).filter(Boolean));
    for (const statement of accountStatements) await db.query(statement);
    if (submissionGrant) {
      const grants = schemaStatements("sql/05_security/grants.sql").map(sqlCode).filter((s) => {
        const name = /^GRANT EXECUTE ON PROCEDURE sigil\.(\w+) TO role_app$/i.exec(s)?.[1];
        return name && accountRoutines.has(name);
      });
      for (const grant of grants) await db.query(grant);
    }
    console.log("Course catalog, roster and account routines are current.");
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
