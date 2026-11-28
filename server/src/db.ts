import mysql from "mysql2/promise";
import { config } from "./config.js";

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

// Every query goes through placeholders (?), never string concatenation,
// so user input can't change the SQL (prevents SQL injection).
export async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await pool.query(sql, params);
  return rows as T[];
}
