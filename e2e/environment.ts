export const baseURL = "http://127.0.0.1:3471";

export const database = {
  host: "127.0.0.1",
  port: 3403,
  user: "root",
  password: "",
  database: "sigil",
};

export const lockoutThreshold = 5;

export const testEnv = {
  NODE_ENV: "development",
  PORT: new URL(baseURL).port,
  APP_ORIGIN: baseURL,
  DB_HOST: database.host,
  DB_PORT: String(database.port),
  DB_USER: database.user,
  DB_PASSWORD: database.password,
  DB_NAME: database.database,
  DB_SSL: "false",
  // db:setup also reads .env, and prioritizes connection URLs over DB_*.
  DATABASE_URL: `mysql://${database.user}@${database.host}:${database.port}/${database.database}`,
  DEMO_MODE: "true",
  SIGNING_SECRET: "sigil-playwright-fixture-signing-key",
  SMTP_URL: "",
  TRUST_PROXY: "0",
  LOGIN_RATE_LIMIT: "40",
  LOCKOUT_THRESHOLD: String(lockoutThreshold),
};
