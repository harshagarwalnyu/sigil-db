import mysql, { type ExecuteValues } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import { config } from "./config.js";
import { HttpError } from "./http.js";

// Keep the total below ten connections, with short queues on all three pools.
export const dbSslOptions = { rejectUnauthorized: true, verifyIdentity: true };

function createPool(db: typeof config.db, connectionLimit: number) {
  const result = mysql.createPool({
    ...db,
    ssl: config.dbSsl ? dbSslOptions : undefined,
    connectionLimit,
    queueLimit: 50,
    waitForConnections: true,
    dateStrings: true,
    timezone: "Z",
    typeCast(field, next) {
      if (field.type !== "DATETIME" && field.type !== "TIMESTAMP") return next();
      return field.string()?.replace(" ", "T").concat("Z") ?? null;
    },
  });
  // This command is queued before the pool hands the new connection to a caller.
  result.on("connection", (connection) => {
    connection.query("SET SESSION time_zone = '+00:00'", (err) => {
      if (err) connection.destroy();
    });
  });
  return result.promise();
}

export const pool = createPool(config.db, 5);
export const publisherPool = config.publisherDb ? createPool(config.publisherDb, 2) : pool;
export const sessionPool = config.sessionDb ? createPool(config.sessionDb, 2) : pool;

// Used with a checkpoint aliased as mc. Recoveries are append-only, with the most recent first.
export const checkpointRecoveryJoin = `LEFT JOIN LATERAL (
  SELECT public_key, signature FROM CHECKPOINT_RECOVERY WHERE checkpoint_id = mc.checkpoint_id
  ORDER BY recovery_id DESC LIMIT 1
) recovery ON TRUE`;

// Every query goes through placeholders (?), never string concatenation,
// so user input can't change the SQL (prevents SQL injection).
// Terms are stored as "<Season> <Year>"; sorting the string puts Fall 2026 before Spring 2026.
// This orders by year, then season within the year. Use with ASC or DESC.
export function termOrder(column: string, dir: "ASC" | "DESC" = "ASC"): string {
  // Autumn ranks with Fall; an unknown season ranks after the known ones, never first.
  const season = `SUBSTRING_INDEX(${column}, ' ', 1)`;
  return `CAST(SUBSTRING_INDEX(${column}, ' ', -1) AS UNSIGNED) ${dir}, CASE ${season} WHEN 'Winter' THEN 1 WHEN 'Spring' THEN 2 WHEN 'Summer' THEN 3 WHEN 'Fall' THEN 4 WHEN 'Autumn' THEN 4 ELSE 5 END ${dir}`;
}

export function placeholders(values: readonly unknown[]): string {
  return values.map(() => "?").join(", ");
}

export async function query<T>(sql: string, params: ExecuteValues[] = []): Promise<T[]> {
  const [rows] = await pool.execute(sql, params);
  return rows as T[];
}

// Runs signed-in writes on one connection with @sigil_actor set, so the audit
// triggers record who made the change. Use it for any INSERT/UPDATE/CALL a user triggers:
//   await withActor(req.session.user!.userId, (db) => db.execute("CALL review_correction(?, ?)", [id, ok]));
export async function withActor<T>(userId: number | null, fn: (db: PoolConnection) => Promise<T>, actorPool = pool): Promise<T> {
  const conn = await actorPool.getConnection();
  try {
    await conn.execute("SET @sigil_actor = ?", [userId]);
    return await fn(conn);
  } finally {
    // Clear it before the connection goes back to the pool.
    await conn.execute("SET @sigil_actor = NULL").catch(() => undefined);
    conn.release();
  }
}

// Runs fn while holding a MySQL named lock, so two requests can't pick the same
// app-assigned id (grade, proof and verifier ids are chosen here: a grade's id is part of its hash).
export async function withLock<T>(db: PoolConnection, name: string, fn: () => Promise<T>): Promise<T> {
  // Wait at most 5 s: waiters hold pooled connections, and the pool is small.
  const [[got]] = (await db.execute("SELECT GET_LOCK(?, 5) AS ok", [name])) as unknown as [{ ok: number }[]];
  if (!got?.ok) throw new HttpError(503, "Someone else is saving the same records. Try again in a moment.");
  try {
    return await fn();
  } finally {
    // If the release fails, drop the connection (MySQL frees its locks when the session ends)
    // rather than turning an already-committed write into an error.
    await db.execute("SELECT RELEASE_LOCK(?)", [name]).catch(() => db.destroy());
  }
}

// Next unused ids for a table whose ids the app assigns. Call inside withLock.
export async function nextIds(db: PoolConnection, table: "GRADE" | "DISCLOSURE_PROOF" | "VERIFIER", count = 1): Promise<number[]> {
  const column = { GRADE: "grade_id", DISCLOSURE_PROOF: "proof_id", VERIFIER: "verifier_id" }[table];
  const [[row]] = (await db.execute(`SELECT COALESCE(MAX(${column}), 0) AS top FROM ${table}`)) as unknown as [{ top: number }[]];
  const start = Number(row!.top) + 1;
  return Array.from({ length: count }, (_, i) => start + i);
}

// App-level audit entries (sign-in events). Database changes are logged by triggers.
export async function audit(
  actorUserId: number | null,
  action: string,
  entity: string,
  entityId: number | null,
  detail?: Record<string, unknown>,
): Promise<void> {
  await query("INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?)", [
    actorUserId,
    action,
    entity,
    entityId,
    detail ? JSON.stringify(detail) : null,
  ]);
}
