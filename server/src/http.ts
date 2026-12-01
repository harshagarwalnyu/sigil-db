import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { z } from "zod";

// Lets route handlers be async; any thrown error goes to the error handler.
export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export interface ErrorExtra {
  issues?: { path: string; message: string }[];
  retryAfterSeconds?: number;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: ErrorExtra = {},
  ) {
    super(message);
  }
}

// Checks a request body/params/query against a zod schema. Bad input becomes a
// 400 with a readable message (and the list of problems) instead of a database error.
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const issues = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
  const first = issues[0];
  throw new HttpError(400, first ? (first.path ? `${first.path}: ${first.message}` : first.message) : "Request is not valid", {
    issues,
  });
}

interface KnownError {
  sqlState?: string;
  message?: string;
  status?: number;
  type?: string;
  name?: string;
  code?: string;
  stack?: string;
}

// Errors raised by our triggers/procedures use SQLSTATE 45000 with a readable
// message (e.g. "Grades are append-only"), so those are shown to the user as 400s.
// Everything else is logged and hidden behind a generic 500. Every error answer
// carries the request id, which also appears in the server log.
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  const requestId: string | undefined = res.locals.requestId;
  if (err instanceof HttpError) {
    if (err.extra.retryAfterSeconds) res.set("Retry-After", String(err.extra.retryAfterSeconds));
    res.status(err.status).json({ error: err.message, ...err.extra, requestId });
    return;
  }
  const e = (err ?? {}) as KnownError;
  if (e.sqlState === "45000") {
    res.status(400).json({ error: e.message, requestId });
    return;
  }
  // A broken %-escape in the URL makes Express throw a URIError: that's the caller's mistake.
  if (err instanceof URIError) {
    res.status(400).json({ error: "URL is not valid", requestId });
    return;
  }
  // Body-parser errors (bad JSON, body too large) carry a 4xx status and a "type".
  // Their message and "body" can contain what the user sent (even a password),
  // so neither is echoed back nor logged.
  if (e.type && typeof e.status === "number" && e.status >= 400 && e.status < 500) {
    res.status(e.status).json({ error: "Request body is not valid", requestId });
    return;
  }
  // Log only safe fields, never the raw error object (it may hold request data).
  console.error(
    JSON.stringify({ level: "error", requestId, name: e.name, code: e.code, sqlState: e.sqlState, message: e.message, stack: e.stack }),
  );
  res.status(500).json({ error: "An error occurred", requestId });
}
