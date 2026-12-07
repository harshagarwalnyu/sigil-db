import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function dbConfig() {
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

export async function connect(cfg) {
  const ssl = process.env.DB_SSL === "true" ? { rejectUnauthorized: true } : undefined;
  try {
    return await openConnection({ ...cfg, ssl });
  } catch (err) {
    if (err.code !== "ER_BAD_DB_ERROR" || process.env.DATABASE_URL || process.env.JAWSDB_URL) throw err;
    // Local MySQL without the database yet: create it, then connect to it.
    const admin = await mysql.createConnection({ ...cfg, database: undefined, ssl });
    try {
      await admin.query("CREATE DATABASE IF NOT EXISTS ??", [cfg.database]);
    } finally {
      await admin.end();
    }
    return openConnection({ ...cfg, ssl });
  }
}

async function openConnection(cfg) {
  const db = await mysql.createConnection({ ...cfg, dateStrings: true, timezone: "Z" });
  try {
    await db.query("SET SESSION time_zone = '+00:00'");
    return db;
  } catch (error) {
    await db.end();
    throw error;
  }
}

function expand(file, root) {
  return readFileSync(path.join(root, file), "utf8").replace(/^SOURCE\s+([^;\r\n]+);\s*$/gim, (_m, f) =>
    expand(f.trim(), root),
  );
}

export function sqlCode(statement) {
  return statement.replace(/^\s*--.*$/gm, "").trim();
}

// Split a script into statements, honouring DELIMITER changes.
export function schemaStatements(file, root = ROOT) {
  const statements = [];
  let delimiter = ";";
  let buffer = [];
  for (const line of expand(file, root).split(/\r?\n/)) {
    const d = line.match(/^\s*DELIMITER\s+(\S+)\s*$/i);
    if (d) {
      delimiter = d[1];
      continue;
    }
    buffer.push(line);
    if (line.trimEnd().endsWith(delimiter)) {
      const statement = buffer.join("\n").trimEnd().slice(0, -delimiter.length).trim();
      const code = sqlCode(statement);
      // The target database is fixed, including on JawsDB.
      if (code && !/^(DROP DATABASE|CREATE DATABASE|USE)\b/i.test(code)) statements.push(statement);
      buffer = [];
    }
  }
  if (sqlCode(buffer.join("\n"))) throw new Error(`SQL ends without a delimiter in ${file}`);
  return statements;
}

export function rosterView() {
  const view = schemaStatements("sql/05_security/grants.sql").map(sqlCode)
    .find((statement) => /^CREATE OR REPLACE SQL SECURITY DEFINER VIEW my_roster AS\b/i.test(statement));
  if (!view) throw new Error("Missing my_roster definition in grants.sql");
  return view;
}
