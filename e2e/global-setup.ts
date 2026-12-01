import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { database, testEnv } from "./environment";

export default async function globalSetup() {
  execSync("npm run db:setup -- --reset", {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: { ...process.env, ...testEnv },
    stdio: "inherit",
  });

  const db = await mysql.createConnection(database);
  try {
    // The seeded roster has a fixed December 2026 deadline. Keep it open for the draft test.
    await db.execute(
      `UPDATE COURSE SET submission_deadline = GREATEST(submission_deadline, NOW() + INTERVAL 7 DAY)
       WHERE course_id = 11 AND course_code = 'CS-UY 2124'`,
    );
  } finally {
    await db.end();
  }
}
