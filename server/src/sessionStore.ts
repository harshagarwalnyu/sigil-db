import { createHmac, timingSafeEqual } from "node:crypto";
import mysql from "mysql2";
import session, { type SessionData } from "express-session";
import MySQLStoreFactory from "express-mysql-session";
import { config } from "./config.js";
import { sessionPool } from "./db.js";

export function createSessionStore(): session.Store {
  const MySQLStore = MySQLStoreFactory(session);
  const connection = {
    query(sql: string, params: (string | number)[]) {
      // Only the store supplies schema identifiers. Bind all data values on the server.
      let index = 0;
      const values: (string | number)[] = [];
      const statement = sql.replace(/\?\??/g, (marker) => {
        const value = params[index++]!;
        if (marker === "??") return mysql.escapeId(String(value));
        values.push(value);
        return "?";
      });
      return sessionPool.execute(statement, values);
    },
  };
  const db = new MySQLStore({ createDatabaseTable: false, disableTouch: true }, connection as never);
  const key = createHmac("sha256", config.sessionSecret).update("sigil:session-store:v1").digest();
  const tag = (id: string, payload: string) => createHmac("sha256", key).update(JSON.stringify([id, payload])).digest();

  class AuthenticatedStore extends session.Store {
    set(id: string, data: SessionData, callback?: (err?: unknown) => void) {
      const payload = JSON.stringify(data);
      void db.set(id, { cookie: data.cookie, payload, tag: tag(id, payload).toString("hex") }).then(
        () => callback?.(),
        (err) => callback?.(err),
      );
    }

    get(id: string, callback: (err: unknown, data?: SessionData | null) => void) {
      void db.get(id).then((stored) => {
        if (typeof stored?.payload !== "string" || !/^[0-9a-f]{64}$/.test(stored?.tag)) return null;
        if (!timingSafeEqual(tag(id, stored.payload), Buffer.from(stored.tag, "hex"))) return null;
        const data = JSON.parse(stored.payload) as SessionData;
        const expiry = Date.parse(String(data.cookie.expires));
        return Number.isFinite(expiry) && expiry > Date.now() ? data : null;
      }).then((data) => callback(null, data), callback);
    }

    destroy(id: string, callback?: (err?: unknown) => void) {
      void db.destroy(id).then(() => callback?.(), (err) => callback?.(err));
    }
  }
  return new AuthenticatedStore();
}
