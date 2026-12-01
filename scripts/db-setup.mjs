// Loads the Sigil schema, triggers, procedures and seed data into any MySQL 8 database,
// with no mysql command-line client needed. Uses the same settings as the app:
// DATABASE_URL or JAWSDB_URL, else DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / DB_NAME.
//
//   npm run db:setup                 load into an empty database
//   npm run db:setup -- --if-empty   do nothing if the tables already exist (safe on every start)
//   npm run db:setup -- --upgrade-existing   upgrade a v2 or v3 database and install the configured signing keys
//   npm run db:setup -- --reset      drop our tables first, then reload (WIPES ALL DATA)
//   npm run db:setup -- --dry-run    parse the SQL and print the statement count only
//
// It expands build.sql's SOURCE lines and skips DROP DATABASE / CREATE DATABASE / USE,
// so it works on hosts that give you one fixed database (JawsDB on Heroku).
import { createPrivateKey, createPublicKey, hkdfSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
// Written to APP_USER's table comment only after every statement has succeeded.
// Bump the version when the schema changes, so an older database is not mistaken for current.
const DONE_MARK = "sigil-setup-v4";
const FIXTURE_MARK = "sigil-submission-fixture-v1";
const DEMO_SECRET = "sigil-demo-signing-secret";
export const dbSslOptions = { rejectUnauthorized: true, verifyIdentity: true };

export function checkSubmissionTarget(database, secret, options) {
  if (!/^sigil_fixture_[0-9a-f]{32}$/.test(database) || secret !== "sigil-demo-signing-secret" ||
      options.has("--reset") || options.has("--if-empty"))
    throw new Error("Submission setup requires a new fixture database and the demo signing key");
}

function dbConfig() {
  const url = process.env.DATABASE_URL || process.env.JAWSDB_URL;
  if (url) {
    const u = new URL(url);
    return {
      host: u.hostname,
      port: Number(u.port || 3306),
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: u.pathname.replace(/^\//, ""),
    };
  }
  return {
    host: process.env.DB_HOST ?? "localhost",
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? "root",
    password: process.env.DB_PASSWORD ?? "",
    database: process.env.DB_NAME ?? "sigil",
  };
}

// Inline every "SOURCE file;" line, like the mysql client does.
export function expand(file) {
  return readFileSync(path.join(ROOT, file), "utf8").replace(/^SOURCE\s+([^;\r\n]+);\s*$/gim, (_m, f) =>
    expand(f.trim()),
  );
}

// Split a script into statements, honouring DELIMITER changes (used by triggers and procedures).
export function splitStatements(sql) {
  const statements = [];
  let delimiter = ";";
  let buffer = [];
  for (const line of sql.split(/\r?\n/)) {
    const d = line.match(/^\s*DELIMITER\s+(\S+)\s*$/i);
    if (d) {
      delimiter = d[1];
      continue;
    }
    buffer.push(line);
    if (line.trimEnd().endsWith(delimiter)) {
      const text = buffer.join("\n").trimEnd().slice(0, -delimiter.length).trim();
      const code = text.replace(/^\s*--.*$/gm, "").trim();
      // Skip comment-only chunks and database-level statements (the target database is fixed).
      if (code && !/^(DROP DATABASE|CREATE DATABASE|USE)\b/i.test(code)) statements.push(text);
      buffer = [];
    }
  }
  if (buffer.join("").replace(/^\s*--.*$/gm, "").trim()) throw new Error("SQL ends without a delimiter");
  return statements;
}

// Same key derivation and signed message as server/src/signing.ts (keep in step).
// Replaces the seed's DEMO-ONLY placeholders with real Ed25519 signatures.
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
function universityKey(id, secret) {
  const seed = Buffer.from(hkdfSync("sha256", secret, "sigil", `university-key:${id}`, 32));
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" });
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return { privateKey, publicKeyHex: Buffer.from(spki).subarray(-32).toString("hex") };
}

function signingSecret(upgrade = false) {
  const secret = process.env.SIGNING_SECRET || DEMO_SECRET;
  const legacyDemo = upgrade && process.env.SIGNING_SECRET === DEMO_SECRET;
  if (process.env.NODE_ENV === "production" && secret.length < 32 && !legacyDemo)
    throw new Error("SIGNING_SECRET must be your own random value of 32 or more characters in production");
  return secret;
}

export async function signSeedCheckpoints(db, secret = signingSecret()) {
  const [universities] = await db.query("SELECT university_id FROM UNIVERSITY");
  const keys = new Map();
  for (const { university_id: id } of universities) {
    const key = universityKey(id, secret);
    keys.set(id, key);
    await db.execute("UPDATE UNIVERSITY SET public_key = ? WHERE university_id = ?", [key.publicKeyHex, id]);
  }
  const [checkpoints] = await db.query(
    "SELECT checkpoint_id, university_id, term, version_no, root_hash, leaf_count FROM MERKLE_CHECKPOINT WHERE signature LIKE 'DEMO-ONLY%'",
  );
  for (const c of checkpoints) {
    const message = `sigil-checkpoint:v1|${c.university_id}|${c.term}|${c.version_no}|${c.root_hash.toLowerCase()}|${c.leaf_count}`;
    const signature = sign(null, Buffer.from(message, "utf8"), keys.get(c.university_id).privateKey).toString("hex");
    await db.execute("UPDATE MERKLE_CHECKPOINT SET signature = ? WHERE checkpoint_id = ?", [signature, c.checkpoint_id]);
  }
  console.log(`Signed ${checkpoints.length} checkpoints for ${universities.length} universities.`);
}

// Hosts that don't allow scheduled events can still run Sigil: the app also runs
// expire_proofs() on a timer. Other errors stop the load.
const EVENT_DENIED = new Set(["ER_DBACCESS_DENIED_ERROR", "ER_SPECIFIC_ACCESS_DENIED_ERROR", "ER_EVENTS_DB_ERROR"]);

// Runs one statement; DROP/CREATE EVENT without the EVENT privilege only warns.
async function run(db, statement) {
  try {
    await db.query(statement);
  } catch (err) {
    const code = statement.replace(/^\s*--.*$/gm, "").trim();
    if (/^(CREATE|DROP) EVENT\b/i.test(code) && EVENT_DENIED.has(err.code)) {
      console.warn("This MySQL user can't manage events; the app's timer will expire proofs instead.");
      return;
    }
    throw err;
  }
}

async function connect(cfg, createDatabase) {
  const ssl = process.env.DB_SSL === "true" ? dbSslOptions : undefined;
  try {
    return await mysql.createConnection({ ...cfg, ssl });
  } catch (err) {
    if (!createDatabase || err.code !== "ER_BAD_DB_ERROR") throw err;
    // Local MySQL without the database yet: create it, then connect to it.
    const admin = await mysql.createConnection({ ...cfg, database: undefined, ssl });
    await admin.query(`CREATE DATABASE \`${cfg.database.replace(/`/g, "")}\``);
    await admin.end();
    return mysql.createConnection({ ...cfg, ssl });
  }
}

async function setupMark(db) {
  const [rows] = await db.query(
    "SELECT table_comment AS c FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'APP_USER'",
  );
  return rows[0]?.c;
}

export async function upgradeExisting(db) {
  const secret = signingSecret(true);
  // This connection owns the lock until main closes it, including on failure.
  const [[lock]] = await db.query("SELECT GET_LOCK(CONCAT('sigil:upgrade:', MD5(DATABASE())), 15) AS held");
  if (lock.held !== 1) throw new Error("Could not acquire the Sigil schema upgrade lock");
  const mark = await setupMark(db);
  if (mark === undefined) {
    if (process.env.NODE_ENV === "production") signingSecret();
    return;
  }
  if (!["sigil-setup-v2", "sigil-setup-v3", DONE_MARK].includes(mark))
    throw new Error("Expected a completed Sigil database. See README.md for upgrade details.");

  const [universities] = await db.query(mark === DONE_MARK
    ? "SELECT university_id, COALESCE(signing_public_key, public_key) AS public_key FROM UNIVERSITY"
    : "SELECT university_id, public_key FROM UNIVERSITY");
  if (process.env.NODE_ENV === "production" && secret === DEMO_SECRET &&
      (!universities.length || universities.some((u) => u.public_key.toLowerCase() !== universityKey(u.university_id, secret).publicKeyHex)))
    throw new Error("The public demo secret can only be used with an existing demo-key database");

  // The v2 routines use NOW(). App requests and jobs already call them in UTC
  // sessions; give the existing hourly event the same clock if it is installed.
  if (mark === "sigil-setup-v2") {
    const [events] = await db.query(`
    SELECT TIME_ZONE AS zone FROM information_schema.events
    WHERE EVENT_SCHEMA = DATABASE() AND EVENT_NAME = 'expire_proofs_hourly'
  `);
    if (events.length && events[0].zone !== "+00:00") {
      await db.query(`ALTER EVENT expire_proofs_hourly DO BEGIN
      SET SESSION time_zone = '+00:00';
      CALL expire_proofs();
    END`);
    }
    for (const statement of splitStatements(expand("sql/06_migrations/round_1.sql"))) await db.query(statement);
  }
  if (mark !== DONE_MARK) {
    for (const statement of splitStatements(expand("sql/06_migrations/round_2.sql"))) await db.query(statement);
  }
  await db.beginTransaction();
  try {
    for (const u of universities) {
      const key = universityKey(u.university_id, secret).publicKeyHex;
      if (key !== u.public_key.toLowerCase())
        await db.execute("UPDATE UNIVERSITY SET signing_public_key = ? WHERE university_id = ?", [key, u.university_id]);
    }
    await db.commit();
  } catch (err) {
    await db.rollback();
    throw err;
  }
  if (mark !== DONE_MARK) await db.query(`ALTER TABLE APP_USER COMMENT = '${DONE_MARK}'`);
  console.log("Sigil schema and signing keys are ready.");
}

async function main() {
  const build = splitStatements(expand("build.sql"));
  if (args.has("--dry-run")) {
    console.log(`Parsed ${build.length} statements from build.sql`);
    return;
  }
  const upgrade = args.has("--upgrade-existing");
  if (!upgrade) signingSecret();
  if (upgrade && args.size !== 1) throw new Error("--upgrade-existing must be used by itself");
  if (upgrade && process.env.DYNO && !(process.env.DATABASE_URL || process.env.JAWSDB_URL || process.env.DB_USER)) {
    console.log("No database is attached yet. Postdeploy will initialize the JawsDB database.");
    return;
  }
  const cfg = dbConfig();
  const fixture = args.has("--submission-fixture");
  if (fixture) {
    checkSubmissionTarget(cfg.database, signingSecret(), args);
    const ssl = process.env.DB_SSL === "true" ? dbSslOptions : undefined;
    const admin = await mysql.createConnection({ ...cfg, database: undefined, ssl });
    try {
      // The name was checked above. CREATE without IF NOT EXISTS refuses an existing database.
      await admin.query("CREATE DATABASE `" + cfg.database + "`");
      console.log("Created submission fixture database.");
    } finally {
      await admin.end();
    }
  }
  const db = await connect(cfg, !upgrade);
  try {
    await db.query("SET SESSION time_zone = '+00:00'");
    if (upgrade) {
      await upgradeExisting(db);
      return;
    }
    if (args.has("--if-empty") && !args.has("--reset")) {
      const mark = await setupMark(db);
      if (mark === DONE_MARK) {
        console.log(`Database ${cfg.database} is already set up; nothing to do.`);
        return;
      }
      if (mark?.startsWith("sigil-setup")) {
        throw new Error(
          "This database was set up by an older version of Sigil. See README.md for the database upgrade. " +
            "For disposable demo data, use npm run db:setup -- --reset.",
        );
      }
      if (mark !== undefined) {
        // An earlier run stopped part-way. Don't start the app on half a database.
        throw new Error(
          "An earlier setup did not finish. Reload with: npm run db:setup -- --reset " +
            "(Docker: docker compose down -v, then docker compose up --build).",
        );
      }
    }
    if (args.has("--reset")) {
      console.log("Dropping existing Sigil tables...");
      for (const s of splitStatements(expand("sql/00_reset_tables.sql"))) await run(db, s);
    }
    console.log(`Loading ${build.length} statements into ${cfg.database} on ${cfg.host}...`);
    for (const [i, s] of build.entries()) {
      try {
        await run(db, s);
      } catch (err) {
        console.error(`Statement ${i + 1} failed:\n${s.slice(0, 400)}`);
        throw err;
      }
    }
    await signSeedCheckpoints(db);
    // The landing page links to demo proof 1; keep it valid for 90 days from setup.
    await db.query(
      "UPDATE DISCLOSURE_PROOF SET expires_at = GREATEST(expires_at, NOW() + INTERVAL 90 DAY) WHERE proof_id = 1 AND status = 'active'",
    );
    // Mark success last, so --if-empty can tell a finished load from one that stopped part-way.
    await db.query(`ALTER TABLE APP_USER COMMENT = '${fixture ? FIXTURE_MARK : DONE_MARK}'`);
    console.log("Done. Demo logins: student1 / student1-demo (see README).");
  } finally {
    await db.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
