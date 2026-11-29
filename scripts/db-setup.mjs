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
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
// Written to APP_USER's table comment only after every statement has succeeded.
const DONE_MARK = "sigil-setup-complete";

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

async function connect(cfg) {
  const ssl = process.env.DB_SSL === "true" ? { rejectUnauthorized: true } : undefined;
  try {
    return await mysql.createConnection({ ...cfg, ssl });
  } catch (err) {
    if (err.code !== "ER_BAD_DB_ERROR") throw err;
    // Local MySQL without the database yet: create it, then connect to it.
    const admin = await mysql.createConnection({ ...cfg, database: undefined, ssl });
    await admin.query(`CREATE DATABASE \`${cfg.database.replace(/`/g, "")}\``);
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
      for (const s of splitStatements(expand("sql/00_reset_tables.sql"))) await db.query(s);
    }
    console.log(`Loading ${build.length} statements into ${cfg.database} on ${cfg.host}...`);
    for (const [i, s] of build.entries()) {
      try {
        await db.query(s);
      } catch (err) {
        console.error(`Statement ${i + 1} failed:\n${s.slice(0, 400)}`);
        throw err;
      }
    }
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
