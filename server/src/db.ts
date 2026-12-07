import mysql, { type PoolConnection, type RowDataPacket } from "mysql2/promise";
import { config } from "./config.js";
import { HttpError } from "./http.js";

// One small shared pool. The free JawsDB plan allows 10 connections in total,
// and the session store shares this pool, so keep the limit low.
export const pool = mysql.createPool({
  ...config.db,
  ssl: config.dbSsl ? { rejectUnauthorized: true } : undefined,
  connectionLimit: 5,
  waitForConnections: true,
  dateStrings: true,
  timezone: "Z",
});
pool.pool.on("connection", (connection) => {
  connection.query("SET SESSION time_zone = '+00:00'", (error) => {
    if (error) connection.destroy();
  });
});

export async function callWorkflow(
  db: PoolConnection, sql: string, params: unknown[],
): Promise<RowDataPacket[][]> {
  try {
    const [result] = await db.query(sql, params);
    return result as RowDataPacket[][];
  } catch (error) {
    const { code, errno, sqlState, sqlMessage } = error as {
      code?: string; errno?: number; sqlState?: string; sqlMessage?: string;
    };
    if (code === "ER_LOCK_DEADLOCK" || code === "ER_LOCK_WAIT_TIMEOUT")
      throw new HttpError(503, "Someone else is saving the same records. Try again in a moment.");
    if (code === "ER_DUP_ENTRY") throw new HttpError(409, "This course, enrollment, or grade is already in use.");
    if (errno === 51003) throw new HttpError(403, "Your account has no university.");
    if (errno === 51004) throw new HttpError(404, sqlMessage ?? "Record not found.");
    if (errno === 51001) throw new HttpError(400, sqlMessage ?? "Invalid grading operation.");
    if (sqlState === "45000") throw new HttpError(409, sqlMessage ?? "The course or enrollment is closed.");
    throw Object.assign(new Error("Course or grading write failed"), { code });
  }
}

// Every query goes through placeholders (?), never string concatenation,
// so user input can't change the SQL (prevents SQL injection).
// Terms are stored as "<Season> <Year>"; sorting the string puts Fall 2026 before Spring 2026.
// This orders by year, then season within the year. Use with ASC or DESC.
export function termOrder(column: string, dir: "ASC" | "DESC" = "ASC"): string {
  // Autumn ranks with Fall; an unknown season ranks after the known ones, never first.
  const season = `SUBSTRING_INDEX(${column}, ' ', 1)`;
  return `CAST(SUBSTRING_INDEX(${column}, ' ', -1) AS UNSIGNED) ${dir}, CASE ${season} WHEN 'Winter' THEN 1 WHEN 'Spring' THEN 2 WHEN 'Summer' THEN 3 WHEN 'Fall' THEN 4 WHEN 'Autumn' THEN 4 ELSE 5 END ${dir}`;
}

export async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await pool.query(sql, params);
  return rows as T[];
}

// Runs signed-in writes on one connection with @sigil_actor set, so the audit
// triggers record who made the change. Use it for any INSERT/UPDATE/CALL a user triggers:
//   await withActor(req.session.user!.userId, (db) => db.query("CALL review_correction(?, ?)", [id, ok]));
export async function withActor<T>(userId: number | null, fn: (db: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.query("SET @sigil_actor = ?", [userId]);
    return await fn(conn);
  } finally {
    // Clear it before the connection goes back to the pool.
    await conn.query("SET @sigil_actor = NULL").catch(() => undefined);
    conn.release();
  }
}

// Runs fn while holding a MySQL named lock, so two requests can't pick the same
// app-assigned id (grade, proof and verifier ids are chosen here: a grade's id is part of its hash).
export async function withLock<T>(db: PoolConnection, name: string, fn: () => Promise<T>): Promise<T> {
  // Wait at most 5 s: waiters hold pooled connections, and the pool is small.
  const [[got]] = (await db.query("SELECT GET_LOCK(?, 5) AS ok", [name])) as unknown as [{ ok: number }[]];
  if (!got?.ok) throw new HttpError(503, "Someone else is saving the same records. Try again in a moment.");
  try {
    return await fn();
  } finally {
    // If the release fails, drop the connection (MySQL frees its locks when the session ends)
    // rather than turning an already-committed write into an error.
    await db.query("SELECT RELEASE_LOCK(?)", [name]).catch(() => db.destroy());
  }
}

const idColumns = { GRADE: "grade_id", DISCLOSURE_PROOF: "proof_id", VERIFIER: "verifier_id" };

// Next unused ids for a table whose ids the app assigns. Call inside withLock.
export async function nextIds(db: PoolConnection, table: keyof typeof idColumns, count = 1): Promise<number[]> {
  const column = idColumns[table];
  const [[row]] = (await db.query(`SELECT COALESCE(MAX(${column}), 0) AS top FROM ${table}`)) as unknown as [{ top: number }[]];
  const start = Number(row!.top) + 1;
  return Array.from({ length: count }, (_, i) => start + i);
}

// Pass the write connection when the audit entry must commit with the change.
export async function audit(
  actorUserId: number | null,
  action: string,
  entity: string,
  entityId: number | null,
  detail?: Record<string, unknown>,
  db: Pick<PoolConnection, "query"> = pool,
): Promise<void> {
  await db.query("INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?)", [
    actorUserId,
    action,
    entity,
    entityId,
    detail ? JSON.stringify(detail) : null,
  ]);
}
