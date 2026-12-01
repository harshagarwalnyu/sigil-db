// Loads the Sigil schema, triggers, procedures and seed data into any MySQL 8 database,
// with no mysql command-line client needed. Uses the same settings as the app:
// DATABASE_URL or JAWSDB_URL, else DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / DB_NAME.
//
//   npm run db:setup                 load into an empty database
//   npm run db:setup -- --if-empty   do nothing if the tables already exist (safe on every start)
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
const DONE_MARK = "sigil-setup-v2";

function dbConfig() {
  const url = process.env.DATABASE_URL ?? process.env.JAWSDB_URL;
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
function expand(file) {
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

// Same rule as the app: production keys must not come from the public demo secret.
function signingSecret() {
  const secret = process.env.SIGNING_SECRET || "sigil-demo-signing-secret";
  if (process.env.NODE_ENV === "production" && (secret === "sigil-demo-signing-secret" || secret.length < 32))
    throw new Error("SIGNING_SECRET must be your own random value of 32 or more characters in production");
  return secret;
}

async function signSeedCheckpoints(db) {
  const secret = signingSecret();
  const [universities] = await db.query("SELECT university_id FROM UNIVERSITY");
  const keys = new Map();
  for (const { university_id: id } of universities) {
    const key = universityKey(id, secret);
    keys.set(id, key);
    await db.query("UPDATE UNIVERSITY SET public_key = ? WHERE university_id = ?", [key.publicKeyHex, id]);
  }
  const [checkpoints] = await db.query(
    "SELECT checkpoint_id, university_id, term, version_no, root_hash, leaf_count FROM MERKLE_CHECKPOINT WHERE signature LIKE 'DEMO-ONLY%'",
  );
  for (const c of checkpoints) {
    const message = `sigil-checkpoint:v1|${c.university_id}|${c.term}|${c.version_no}|${c.root_hash.toLowerCase()}|${c.leaf_count}`;
    const signature = sign(null, Buffer.from(message, "utf8"), keys.get(c.university_id).privateKey).toString("hex");
    await db.query("UPDATE MERKLE_CHECKPOINT SET signature = ? WHERE checkpoint_id = ?", [signature, c.checkpoint_id]);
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

async function connect(cfg) {
  const ssl = process.env.DB_SSL === "true" ? { rejectUnauthorized: true } : undefined;
  try {
    return await mysql.createConnection({ ...cfg, ssl });
  } catch (err) {
    if (err.code !== "ER_BAD_DB_ERROR") throw err;
    // Local MySQL without the database yet: create it, then connect to it.
    const admin = await mysql.createConnection({ ...cfg, database: undefined, ssl });
    await admin.query(`CREATE DATABASE \`${cfg.database.replace(/`/g, "")}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
    await admin.end();
    return mysql.createConnection({ ...cfg, ssl });
  }
}

async function main() {
  const build = splitStatements(expand("build.sql"));
  if (args.has("--dry-run")) {
    console.log(`Parsed ${build.length} statements from build.sql`);
    return;
  }
  signingSecret(); // refuse before changing anything
  const cfg = dbConfig();
  const db = await connect(cfg);
  try {
    if (args.has("--if-empty") && !args.has("--reset")) {
      const [rows] = await db.query(
        "SELECT table_comment AS c FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'APP_USER'",
      );
      if (rows.length && rows[0].c === DONE_MARK) {
        console.log(`Database ${cfg.database} is already set up; nothing to do.`);
        return;
      }
      if (rows.length && String(rows[0].c).startsWith("sigil-setup")) {
        throw new Error(
          "This database was set up by an older version of Sigil. Reload it (wipes data) with: " +
            "npm run db:setup -- --reset (Docker: docker compose down -v, then docker compose up --build).",
        );
      }
      if (rows.length) {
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
    // The reset dropped the login sessions; recreate the table now so an app that is
    // already running can sign people in without a restart (same schema as express-mysql-session).
    await db.query(
      "CREATE TABLE IF NOT EXISTS sessions (session_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL, " +
        "expires INT UNSIGNED NOT NULL, data MEDIUMTEXT COLLATE utf8mb4_bin, PRIMARY KEY (session_id)) ENGINE=InnoDB",
    );
    // Mark success last, so --if-empty can tell a finished load from one that stopped part-way.
    await db.query(`ALTER TABLE APP_USER COMMENT = '${DONE_MARK}'`);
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
