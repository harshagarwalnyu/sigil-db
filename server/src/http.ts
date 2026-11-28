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

interface MysqlError {
  sqlState?: string;
  message?: string;
}

// Errors raised by our triggers/procedures use SQLSTATE 45000 with a readable
// message (e.g. "Grades are append-only"), so those are shown to the user as 400s.
// Everything else is logged and hidden behind a generic 500.
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  const sqlErr = err as MysqlError;
  if (sqlErr?.sqlState === "45000") {
    res.status(400).json({ error: sqlErr.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
}
