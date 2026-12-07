import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, dbConfig, rosterView, schemaStatements, sqlCode } from "./db-schema.mjs";

const VERSION = "registrar-courses-v2";
const LOCK = "sigil-ids:grade";
const workflowObjects = new Set([
  "course_clock", "check_enrollment_open", "check_grade_draft", "write_original_grades",
  "enrollment_before_insert", "enrollment_before_update", "grade_draft_before_insert",
  "grade_draft_before_update", "grade_original_state", "save_course_drafts",
  "submit_original_grade", "submit_selected_grades", "submit_course_grades",
]);
const restrictedTables = ["COURSE", "ENROLLMENT", "GRADE", "GRADE_DRAFT"];

function definitions(file) {
  return schemaStatements(file).flatMap((sql) => {
    const match = /^CREATE (PROCEDURE|TRIGGER) (\w+)/.exec(sqlCode(sql));
    return match ? [{ kind: match[1], name: match[2], sql }] : [];
  });
}

const workflows = definitions("sql/02_advanced/ui_workflows.sql").filter(({ name }) => workflowObjects.has(name));
const objects = [
  ...definitions("sql/02_advanced/accounts.sql"),
  ...["course_clock", "check_enrollment_open", "check_grade_draft", "write_original_grades",
    "save_course_drafts", "submit_original_grade", "submit_selected_grades", "submit_course_grades"]
    .map((name) => workflows.find((object) => object.name === name)),
  ...definitions("sql/02_advanced/registrar_courses.sql"),
  ...workflows.filter(({ kind }) => kind === "TRIGGER"),
];
const procedureNames = new Set(objects.filter(({ kind }) => kind === "PROCEDURE").map(({ name }) => name));
// The stock grants file is the desired manifest, independently of current privileges.
const routineGrants = schemaStatements("sql/05_security/grants.sql").map(sqlCode).flatMap((sql) => {
  const match = /^GRANT EXECUTE ON PROCEDURE sigil\.(\w+) TO role_app$/.exec(sql);
  return match && procedureNames.has(match[1]) ? [match[1]] : [];
});

async function column(db, table, name) {
  const [[row]] = await db.query(
    "SELECT COLUMN_TYPE AS type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?",
    [table, name],
  );
  return row?.type;
}

async function preflight(db, schema, hasRole) {
  const name = `sigil_probe_${randomBytes(8).toString("hex")}`;
  const trigger = `${name}_t`;
  const procedure = `${name}_p`;
  const view = `${name}_v`;
  const cleanup = [];
  async function probe(create, drop, verify) {
    await create();
    cleanup.push(drop);
    if (verify) await verify();
    await drop();
    cleanup.pop();
  }
  try {
    await db.query("CREATE TABLE ?? (id INT)", [name]);
    cleanup.push(() => db.query("DROP TABLE IF EXISTS ??", [name]));
    await probe(() => db.query("CREATE TRIGGER ?? BEFORE INSERT ON ?? FOR EACH ROW SET NEW.id = NEW.id", [trigger, name]),
      () => db.query("DROP TRIGGER IF EXISTS ??", [trigger]));
    await probe(async () => {
      await db.query(`CREATE PROCEDURE ??() SQL SECURITY DEFINER
        BEGIN
          DECLARE started DATETIME(6) DEFAULT SYSDATE(6);
          DO SLEEP(0.020);
          IF SYSDATE(6) <= started THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Migration requires a post-lock SYSDATE clock';
          END IF;
        END`, [procedure]);
    }, () => db.query("DROP PROCEDURE IF EXISTS ??", [procedure]), async () => {
      await db.query("CALL ??()", [procedure]);
      if (hasRole) await grantRoutine(db, schema, procedure);
    });
    await probe(async () => {
      await db.query("CREATE SQL SECURITY DEFINER VIEW ?? AS SELECT id FROM ??", [view, name]);
    }, () => db.query("DROP VIEW IF EXISTS ??", [view]), async () => {
      await db.query("CREATE OR REPLACE SQL SECURITY DEFINER VIEW ?? AS SELECT id FROM ??", [view, name]);
    });
    await cleanup.at(-1)();
    cleanup.pop();
  } catch (error) {
    for (const drop of cleanup.reverse()) await drop().catch(() => undefined);
    throw new Error(`Course migration capability preflight failed before live DDL. Check schema privileges and the server's trigger/binlog policy. ${error.message}`);
  }
}

async function roleGrants(db) {
  try {
    const [rows] = await db.query("SHOW GRANTS FOR role_app");
    return rows.map((row) => Object.values(row)[0]);
  } catch (error) {
    if (["ER_NONEXISTING_GRANT", "ER_TABLEACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR", "ER_SPECIFIC_ACCESS_DENIED_ERROR"]
      .includes(error.code)) return null;
    throw error;
  }
}

async function grantRoutine(db, schema, name) {
  await db.query("GRANT EXECUTE ON PROCEDURE ??.?? TO role_app", [schema, name]);
}

async function applyGrants(db, schema) {
  await db.query("GRANT SELECT, LOCK TABLES ON ??.* TO role_app", [schema]);
  for (const name of routineGrants) await grantRoutine(db, schema, name);
  for (const table of restrictedTables) {
    await db.query("REVOKE IF EXISTS INSERT, UPDATE, DELETE ON ??.?? FROM role_app", [schema, table]);
  }
  const grants = await roleGrants(db);
  const quotedSchema = db.escapeId(schema);
  const grantee = " TO `role_app`@`%`";
  for (const name of routineGrants) {
    const expected = `GRANT EXECUTE ON PROCEDURE ${quotedSchema}.${db.escapeId(name)}${grantee}`;
    if (!grants.includes(expected)) throw new Error(`Course migration could not verify EXECUTE for role_app on ${name}`);
  }
  const atSchema = grants.find((grant) => grant.includes(` ON ${quotedSchema}.*${grantee}`));
  if (!atSchema || !/^GRANT SELECT, LOCK TABLES ON /.test(atSchema)) {
    throw new Error("Course migration could not verify the role_app schema read and lock privileges");
  }
  for (const grant of grants) {
    const [privileges, target] = grant.slice("GRANT ".length).split(" ON ");
    if (!target) throw new Error("Course migration cannot verify write denials for role_app with inherited roles");
    const object = target.split(" TO ")[0];
    const relevant = object === "*.*" || object === `${quotedSchema}.*` ||
      restrictedTables.some((table) => object.toLowerCase() === `${quotedSchema}.${db.escapeId(table)}`.toLowerCase());
    if (relevant && /\b(?:ALL PRIVILEGES|INSERT|UPDATE|DELETE)\b/.test(privileges)) {
      throw new Error(`Course migration found a conflicting direct write grant for role_app on ${object}`);
    }
  }
}

async function procedureDefinition(db, name) {
  const [[row]] = await db.query(
    `SELECT ROUTINE_DEFINITION AS body, SECURITY_TYPE AS security
     FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=DATABASE() AND ROUTINE_NAME=? AND ROUTINE_TYPE='PROCEDURE'`,
    [name],
  );
  if (!row?.body || row.security !== "DEFINER") throw new Error(`Cannot verify definer procedure ${name}`);
  return row.body;
}

async function replaceObject(db, schema, object, hasRole, afterDrop) {
  const { kind, name, sql } = object;
  const [[previous]] = await db.query(`SHOW CREATE ${kind} ??`, [name]).catch((error) => {
    if (["ER_SP_DOES_NOT_EXIST", "ER_TRG_DOES_NOT_EXIST"].includes(error.code)) return [[]];
    throw error;
  });
  const restore = previous?.["Create Procedure"] ?? previous?.["SQL Original Statement"];
  // MySQL has no RENAME PROCEDURE or CREATE OR REPLACE TRIGGER. Keep the drop
  // and create adjacent, and restore the old definition if creation fails.
  await db.query(`DROP ${kind} IF EXISTS ??`, [name]);
  // The migration regression check can model a lost connection here.
  await afterDrop?.(db, object);
  try {
    await db.query(sql);
  } catch (error) {
    if (restore) {
      try {
        await db.query(restore);
        if (hasRole && routineGrants.includes(name)) await grantRoutine(db, schema, name);
      } catch (restoreError) {
        throw new Error(`Replacing ${name} failed: ${error.message}. Restoring it failed: ${restoreError.message}`);
      }
    }
    throw new Error(`Replacing ${name} failed: ${error.message}`);
  }
  if (hasRole && routineGrants.includes(name)) await grantRoutine(db, schema, name);
}

async function verifyObjects(db, stagedBodies) {
  for (const { kind, name } of objects) {
    if (kind === "PROCEDURE") {
      const body = await procedureDefinition(db, name);
      if (stagedBodies?.get(name) !== undefined && body !== stagedBodies.get(name)) {
        throw new Error(`Installed procedure ${name} differs from its staged definition`);
      }
    } else {
      const [[trigger]] = await db.query("SHOW CREATE TRIGGER ??", [name]);
      if (!trigger?.["SQL Original Statement"]) throw new Error(`Cannot verify trigger ${name}`);
    }
  }
  await db.query("SELECT * FROM my_roster LIMIT 0");
  if (await column(db, "COURSE", "archived_at") !== "datetime" ||
      await column(db, "ENROLLMENT", "dropped_at") !== "datetime" ||
      await column(db, "ENROLLMENT", "enrolled_at") !== "datetime(6)") {
    throw new Error("Cannot verify the course and enrollment timestamp columns");
  }
}

const legacyTimes = [
  ["COURSE", "submission_deadline"], ["COURSE", "archived_at"],
  ["ENROLLMENT", "enrolled_at"], ["ENROLLMENT", "dropped_at"],
];

async function normalizeLegacyTimes(db, zone, validateOnly = false) {
  if (["UTC", "Etc/UTC", "GMT", "+00:00"].includes(zone)) return;
  const fixed = /^([+-])(0[0-9]|1[0-4]):([0-5][0-9])$/.exec(zone);
  if (fixed) {
    const minutes = (fixed[1] === "+" ? -1 : 1) * (Number(fixed[2]) * 60 + Number(fixed[3]));
    for (const [table, columnName] of legacyTimes) {
      if (!validateOnly) {
        await db.query("UPDATE ?? SET ??=TIMESTAMPADD(MINUTE, ?, ??)", [table, columnName, minutes, columnName]);
      }
    }
    return;
  }
  await db.query("SET SESSION time_zone=?", [zone]);
  try {
    for (const [table, columnName] of legacyTimes) {
      if (!await column(db, table, columnName)) continue;
      const field = db.escapeId(columnName);
      const epoch = `UNIX_TIMESTAMP(${field})`;
      // The default zone may observe DST. Reject gaps, overlaps and values
      // outside MySQL's UNIX_TIMESTAMP range before converting any live data.
      const alternates = [-1, 1].map((day) =>
        `FROM_UNIXTIME(${epoch} + UNIX_TIMESTAMP(${field} + INTERVAL ${day} DAY) - ${epoch} - (${day} * 86400)) = ${field}`,
      );
      const [invalid] = await db.query(
        `SELECT 1 FROM ?? WHERE ${field} IS NOT NULL AND
         (${epoch} IS NULL OR ${epoch} <= 0 OR NOT (FROM_UNIXTIME(${epoch}) <=> ${field}) OR
          ${alternates.map((comparison, i) => `(${comparison} AND UNIX_TIMESTAMP(${field} + INTERVAL ${i === 0 ? -1 : 1} DAY) <> ${epoch} + (${i === 0 ? -86400 : 86400}))`).join(" OR ")}) LIMIT 1`,
        [table],
      );
      if (invalid.length) throw new Error(
        `Cannot convert a legacy ${table}.${columnName} using ${zone}. Resolve ambiguous or out-of-range timestamps before retrying. A known fixed offset can be supplied with SIGIL_LEGACY_TIME_ZONE.`,
      );
      if (!validateOnly) {
        await db.query(`UPDATE ?? SET ${field}=TIMESTAMPADD(MICROSECOND, ${epoch} * 1000000,
          '1970-01-01 00:00:00') WHERE ${field} IS NOT NULL`, [table]);
      }
    }
  } finally {
    await db.query("SET SESSION time_zone='+00:00'");
  }
}

async function recordVersion(db, zone) {
  await db.query("CREATE TABLE IF NOT EXISTS SCHEMA_VERSION (version VARCHAR(64) PRIMARY KEY) ENGINE=InnoDB");
  await db.beginTransaction();
  try {
    await normalizeLegacyTimes(db, zone);
    await db.query("INSERT INTO SCHEMA_VERSION (version) VALUES (?)", [VERSION]);
    await db.commit();
  } catch (error) {
    await db.rollback();
    throw error;
  }
}

export async function migrateDatabase(cfg = dbConfig(), { afterDrop, fresh = false } = {}) {
  const db = await connect(cfg);
  try {
    const [[lock]] = await db.query("SELECT GET_LOCK(?, 60) AS held", [LOCK]);
    if (!lock.held) throw new Error("Could not acquire the grade lock for migration");
    const [tables] = await db.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'
       AND TABLE_NAME IN ('COURSE','ENROLLMENT','SCHEMA_VERSION')`,
    );
    const names = new Set(tables.map(({ TABLE_NAME }) => TABLE_NAME.toUpperCase()));
    if (!names.size) {
      console.log("No course schema to migrate. db:setup will load the current schema.");
      return;
    }
    if (!names.has("COURSE") || !names.has("ENROLLMENT")) throw new Error("Incomplete course schema");
    if (names.has("SCHEMA_VERSION")) {
      const [versions] = await db.query("SELECT version FROM SCHEMA_VERSION WHERE version=?", [VERSION]);
      if (versions.length) {
        console.log("Registrar course schema is current.");
        return;
      }
    }
    const [[{ zone, systemZone }]] = await db.query(
      "SELECT @@global.time_zone AS zone, @@system_time_zone AS systemZone",
    );
    const legacyZone = fresh ? "+00:00" : process.env.SIGIL_LEGACY_TIME_ZONE ??
      (zone === "SYSTEM" && ["UTC", "GMT"].includes(systemZone) ? "+00:00" : zone);
    const hasRole = (await roleGrants(db)) !== null;
    if (!fresh) {
      await preflight(db, cfg.database, hasRole);
      await normalizeLegacyTimes(db, legacyZone, true);
      if (!await column(db, "COURSE", "archived_at")) await db.query("ALTER TABLE COURSE ADD COLUMN archived_at DATETIME NULL");
      if (!await column(db, "ENROLLMENT", "dropped_at")) await db.query("ALTER TABLE ENROLLMENT ADD COLUMN dropped_at DATETIME NULL");
      if (await column(db, "ENROLLMENT", "enrolled_at") !== "datetime(6)") {
        await db.query("ALTER TABLE ENROLLMENT MODIFY COLUMN enrolled_at DATETIME(6) NOT NULL");
      }
      const stagedBodies = new Map();
      const stagedNames = [];
      try {
        for (const { kind, name, sql } of objects) {
          if (kind !== "PROCEDURE") continue;
          const staged = `sigil_stage_${name}`;
          await db.query("DROP PROCEDURE IF EXISTS ??", [staged]);
          await db.query(sql.replace(`CREATE PROCEDURE ${name}`, `CREATE PROCEDURE ${staged}`));
          stagedNames.push(staged);
          stagedBodies.set(name, await procedureDefinition(db, staged));
        }
        for (const object of objects) {
          await replaceObject(db, cfg.database, object, hasRole, afterDrop);
        }
        await db.query(rosterView());
        await verifyObjects(db, stagedBodies);
      } finally {
        for (const name of stagedNames) await db.query("DROP PROCEDURE IF EXISTS ??", [name]);
      }
    } else {
      await verifyObjects(db);
    }
    if (hasRole) await applyGrants(db, cfg.database);
    await recordVersion(db, legacyZone);
    console.log("Registrar course schema, routines and applicable grants verified.");
  } finally {
    await db.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  migrateDatabase().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
