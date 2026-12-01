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

function productionSigningSecret(): string {
  const value = required("SIGNING_SECRET");
  if (value === DEMO_SIGNING_SECRET || value.length < 32)
    throw new Error("SIGNING_SECRET must be your own random value of 32 or more characters in production");
  return value;
}

function positiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

const isProduction = process.env.NODE_ENV === "production";
const dbUrl = process.env.DATABASE_URL || process.env.JAWSDB_URL;

function serviceDb(name: string): DbConfig | null {
  const url = process.env[name];
  return url ? dbFromUrl(url) : null;
}

const db = dbUrl
  ? dbFromUrl(dbUrl)
  : {
      host: process.env.DB_HOST ?? "localhost",
      port: Number(process.env.DB_PORT ?? 3306),
      user: required("DB_USER"),
      password: process.env.DB_PASSWORD ?? "",
      database: process.env.DB_NAME ?? "sigil",
    };
const publisherDb = serviceDb("PUBLISHER_DATABASE_URL");
const sessionDb = serviceDb("SESSION_DATABASE_URL");
const serviceAccounts = [db, publisherDb, sessionDb].filter((account) => account !== null);
if (new Set(serviceAccounts.map((account) => account.user)).size !== serviceAccounts.length ||
    serviceAccounts.some((account) => account.database !== db.database))
  throw new Error("Use separate database accounts for the app, publisher, and sessions on the same database");

// Public demo default, documented in the README. Set SIGNING_SECRET to your own
// random value for real use; db:setup and the app must use the same one.
export const DEMO_SIGNING_SECRET = "sigil-demo-signing-secret";

export const config = {
  isProduction,
  port: Number(process.env.PORT ?? 3000),
  db,
  publisherDb,
  sessionDb,
  dbSsl: process.env.DB_SSL === "true",
  // A fixed dev secret is fine locally; production refuses to start without a real one.
  sessionSecret: isProduction ? required("SESSION_SECRET") : process.env.SESSION_SECRET ?? "dev-only-secret",
  // Production must have its own secret: the demo value is public, so anyone could sign checkpoints with it.
  signingSecret: isProduction ? productionSigningSecret() : process.env.SIGNING_SECRET || DEMO_SIGNING_SECRET,
  // Optional: the site's public origin (https://example.com). When unset, the Host header is used.
  appOrigin: process.env.APP_ORIGIN || null,
  // One-click demo sign-in on the landing page. Set DEMO_MODE=false to hide it.
  demoMode: process.env.DEMO_MODE !== "false",
  // Optional SMTP connection string (smtp://user:pass@host:587). Without it,
  // notifications are only shown in the app and logged.
  smtpUrl: process.env.SMTP_URL || null,
  mailFrom: process.env.MAIL_FROM || "Sigil <no-reply@sigil.invalid>",
  // Sign-in attempts allowed per IP address per 15 minutes.
  loginRateLimit: positiveInt("LOGIN_RATE_LIMIT", 20),
  // Proxy hops in front of the app (Heroku's router = 1). 0 when the app is reached
  // directly, so clients can't fake their IP with X-Forwarded-For.
  // Trust one proxy hop only where one is known to exist (Heroku sets DYNO). Elsewhere a
  // client could forge X-Forwarded-For and dodge the per-IP rate limits; set TRUST_PROXY.
  trustProxy: Number(process.env.TRUST_PROXY ?? (process.env.DYNO ? 1 : 0)),
  // Wrong passwords in a row before an account is locked, and for how long.
  lockoutThreshold: positiveInt("LOCKOUT_THRESHOLD", 5),
  lockoutMinutes: positiveInt("LOCKOUT_MINUTES", 15),
};
