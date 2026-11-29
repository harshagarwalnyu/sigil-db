import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import MySQLStoreFactory from "express-mysql-session";
import helmet from "helmet";
import { createAuthRouter } from "./auth.js";
import { config } from "./config.js";
import { pool } from "./db.js";
import { errorHandler, HttpError } from "./http.js";
import { requestLogger, sameOriginWrites } from "./middleware.js";
import { instructorRouter } from "./routes/instructor.js";
import { publicRouter } from "./routes/public.js";
import { registrarRouter } from "./routes/registrar.js";
import { studentRouter } from "./routes/student.js";

export interface AppOptions {
  loginRateLimit?: number;
}

// Builds the Express app without starting it, so tests can drive it with supertest.
export function createApp(options: AppOptions = {}) {
  const app = express();
  const MySQLStore = MySQLStoreFactory(session);

  // Preserve the query parameter shapes used by the registry's filter validation.
  app.set("query parser", "extended");

  // Heroku terminates HTTPS at its router; trust that one hop so secure cookies and
  // the per-IP login limit see the real client (TRUST_PROXY, 0 for direct access).
  app.set("trust proxy", config.trustProxy);
  app.use(requestLogger);
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));

  // Sessions are stored in MySQL (table "sessions"), so every user keeps their own
  // login and they survive restarts. The cookie only holds a random session id.
  app.use(
    session({
      name: "sigil.sid",
      secret: config.sessionSecret,
      store: new MySQLStore({ createDatabaseTable: true }, pool as never),
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: config.isProduction,
        maxAge: 2 * 60 * 60 * 1000, // 2 hours
      },
    }),
  );

  // API answers depend on who is signed in, so by default no browser or proxy may
  // cache them (the public checkpoint registry opts back in).
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use("/api", sameOriginWrites);
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api/auth", createAuthRouter(options.loginRateLimit));
  app.use("/api/public", publicRouter);
  app.use("/api/student", studentRouter);
  app.use("/api/instructor", instructorRouter);
  app.use("/api/registrar", registrarRouter);
  app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found")));

  // Serve the built React app; any other GET falls back to index.html (client routing).
  // Hashed asset files never change, so browsers may keep them for a year.
  const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../client/dist");
  app.use("/assets", express.static(path.join(clientDist, "assets"), { immutable: true, maxAge: "1y" }));
  app.use(express.static(clientDist));
  app.get("/{*splat}", (_req, res) => {
    res.sendFile("index.html", { root: clientDist });
  });

  app.use(errorHandler);
  return app;
}
