import type { NextFunction, Request, RequestHandler, Response } from "express";

// Lets route handlers be async; any thrown error goes to the error handler.
export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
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
// Everything else is logged and hidden behind a generic 500.
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  const e = (err ?? {}) as KnownError;
  if (e.sqlState === "45000") {
    res.status(400).json({ error: e.message });
    return;
  }
  // A broken %-escape in the URL makes Express throw a URIError: that's the caller's mistake.
  if (err instanceof URIError) {
    res.status(400).json({ error: "Invalid URL" });
    return;
  }
  // Body-parser errors (bad JSON, body too large) carry a 4xx status and a "type".
  // Their message and "body" can contain what the user sent (even a password),
  // so neither is echoed back nor logged.
  if (e.type && typeof e.status === "number" && e.status >= 400 && e.status < 500) {
    res.status(e.status).json({ error: "Invalid request body" });
    return;
  }
  // Log only safe fields, never the raw error object (it may hold request data).
  console.error({ name: e.name, code: e.code, sqlState: e.sqlState, message: e.message, stack: e.stack });
  res.status(500).json({ error: "Something went wrong" });
}
