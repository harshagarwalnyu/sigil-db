import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { config } from "./config.js";
import { HttpError } from "./http.js";

// Gives every request an id (reusing Heroku's X-Request-Id when present), returns it
// in the X-Request-Id header and writes one JSON log line per API call. Share tokens
// in the URL are secrets, so proof paths are logged with the token replaced.
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.get("x-request-id");
  const id = incoming && /^[\w-]{1,100}$/.test(incoming) ? incoming : randomUUID();
  res.locals.requestId = id;
  res.set("X-Request-Id", id);
  if (!req.path.startsWith("/api/") || req.path === "/api/health") return next();
  // Captured now: routers rewrite req.path while handling the request. No query string.
  const path = req.path.replace(/^\/api\/public\/proofs\/[^/]+/i, "/api/public/proofs/:token");
  const started = process.hrtime.bigint();
  res.on("finish", () => {
    console.log(
      JSON.stringify({
        level: res.statusCode >= 500 ? "error" : "info",
        requestId: id,
        method: req.method,
        path,
        status: res.statusCode,
        ms: Number(process.hrtime.bigint() - started) / 1e6,
        userId: req.session?.user?.userId ?? null,
      }),
    );
  });
  next();
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// CSRF defence for cookie-authenticated writes, in three layers on top of the
// SameSite=Lax cookie:
//   1. Sec-Fetch-Site (sent by every current browser) must not say cross-site or same-site.
//   2. An Origin header, when present, must be this site.
//   3. A write that carries the session cookie must say where it came from (Origin, or
//      Sec-Fetch-Site same-origin). Browsers always send Origin on fetch POST/PUT/DELETE,
//      so only a non-browser client or an old browser hits this, and those cannot be
//      tricked into sending the user's cookie by another site anyway.
// Requests with no session cookie (curl, server-to-server, the first sign-in) carry
// nothing to abuse, so they pass when they send neither header.
const crossSite = () => new HttpError(403, "Cross-site request is blocked");

export function sameOriginWrites(req: Request, _res: Response, next: NextFunction): void {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const fetchSite = req.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return next(crossSite());
  const origin = req.get("origin");
  if (!origin) {
    const hasSession = /(?:^|;\s*)sigil\.sid=/.test(req.get("cookie") ?? "");
    if (hasSession && fetchSite !== "same-origin") return next(new HttpError(403, "Cross-site request is blocked: missing Origin"));
    return next();
  }
  let from: URL;
  try {
    from = new URL(origin);
  } catch {
    return next(crossSite());
  }
  const expected = config.appOrigin ? new URL(config.appOrigin) : null;
  // In development the Vite server on another localhost port proxies to the API.
  const devLocal = !config.isProduction && LOCAL_HOSTS.has(from.hostname);
  const sameSiteOrigin = expected ? from.origin === expected.origin : from.host === req.get("host");
  if (!sameSiteOrigin && !devLocal) return next(crossSite());
  next();
}
