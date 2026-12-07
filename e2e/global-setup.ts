import { execSync, fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { baseURL, lockoutThreshold } from "./environment";

const cwd = fileURLToPath(new URL("../", import.meta.url));
let ownedDatabase: { host: string; port: number; user: string; password: string; schema: string } | undefined;
let server: ChildProcess | undefined;
let serverClosed: Promise<void> | undefined;

export default async function globalSetup() {
  const host = process.env.E2E_DB_HOST ?? process.env.DB_HOST ?? "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error("E2E MySQL must use 127.0.0.1, localhost, or ::1.");
  }
  const port = Number(process.env.E2E_DB_PORT ?? 3400);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("E2E_DB_PORT must be a TCP port from 1 to 65535.");
  }

  const connection = { host, port, user: "root", password: "" };
  const schema = `sigil_e2e_${Date.now()}_${randomUUID().replaceAll("-", "")}`;
  const env = {
    ...process.env,
    NODE_ENV: "development",
    PORT: new URL(baseURL).port,
    APP_ORIGIN: baseURL,
    DB_HOST: host,
    DB_PORT: String(port),
    DB_USER: connection.user,
    DB_PASSWORD: connection.password,
    DB_NAME: schema,
    DB_SSL: "false",
    // Explicit empty values override .env and make both entry points use DB_*.
    DATABASE_URL: "",
    JAWSDB_URL: "",
    DEMO_MODE: "true",
    SIGNING_SECRET: "sigil-playwright-fixture-signing-key",
    SMTP_URL: "",
    TRUST_PROXY: "0",
    LOGIN_RATE_LIMIT: "40",
    LOCKOUT_THRESHOLD: String(lockoutThreshold),
  };

  execSync("npm run build", { cwd, env, stdio: "inherit" });
  const admin = await mysql.createConnection(connection);
  try {
    // A successful CREATE without IF NOT EXISTS establishes ownership for teardown.
    await admin.query("CREATE DATABASE ??", [schema]);
    ownedDatabase = { ...connection, schema };
  } finally {
    await admin.end();
  }

  execSync("npm run db:setup", { cwd, env, stdio: "inherit" });

  const db = await mysql.createConnection({ ...connection, database: schema });
  try {
    // The seeded roster has a fixed December 2026 deadline. Keep it open for the draft test.
    await db.execute(
      `UPDATE COURSE SET submission_deadline = GREATEST(submission_deadline, NOW() + INTERVAL 7 DAY)
       WHERE course_id = 11 AND course_code = 'CS-UY 2124'`,
    );
  } finally {
    await db.end();
  }

  const child = fork("e2e/start-server.mjs", [], { cwd, env, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  server = child;
  serverClosed = new Promise((resolve) => child.once("close", () => resolve()));
  await Promise.race([
    once(child, "message", { signal: AbortSignal.timeout(30_000) }),
    serverClosed.then(() => {
      throw new Error("E2E web server exited before it started listening.");
    }),
  ]);
}

export async function cleanup() {
  try {
    server?.kill();
    await serverClosed;
  } finally {
    if (ownedDatabase) {
      const { schema, ...connection } = ownedDatabase;
      const admin = await mysql.createConnection(connection);
      try {
        await admin.query("DROP DATABASE ??", [schema]);
        ownedDatabase = undefined;
      } finally {
        await admin.end();
      }
    }
  }
}
