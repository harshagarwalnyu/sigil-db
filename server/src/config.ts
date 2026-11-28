// Reads every setting from environment variables so no secret lives in the repo.
// On Heroku, JAWSDB_URL is set by the JawsDB add-on; locally, use DB_* in .env.

export interface DbConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

function dbFromUrl(raw: string): DbConfig {
  const url = new URL(raw);
  return {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ""),
  };
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const isProduction = process.env.NODE_ENV === "production";
const dbUrl = process.env.DATABASE_URL ?? process.env.JAWSDB_URL;

export const config = {
  isProduction,
  port: Number(process.env.PORT ?? 3000),
  db: dbUrl
    ? dbFromUrl(dbUrl)
    : {
        host: process.env.DB_HOST ?? "localhost",
        port: Number(process.env.DB_PORT ?? 3306),
        user: required("DB_USER"),
        password: process.env.DB_PASSWORD ?? "",
        database: process.env.DB_NAME ?? "sigil",
      },
  dbSsl: process.env.DB_SSL === "true",
  // A fixed dev secret is fine locally; production refuses to start without a real one.
  sessionSecret: isProduction ? required("SESSION_SECRET") : process.env.SESSION_SECRET ?? "dev-only-secret",
};
