// Small fetch wrapper: sends the session cookie and turns API errors into ApiError
// exceptions whose message is the server's error text (e.g. a trigger's message).
export class ApiError extends Error {
  status: number; // 0 = the request never reached the server
  requestId: string | null; // server's reference for this request, when it sends one
  retryAfterSeconds: number | null; // from the JSON body or the Retry-After header

  constructor(status: number, message: string, requestId: string | null = null, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.requestId = requestId;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// Retry-After may be seconds or an HTTP date.
function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs)) return Math.max(0, secs);
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, Math.round((at - Date.now()) / 1000));
}

// Called when a signed-in request comes back 401 (the session expired); set by AuthProvider.
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn;
}

// Bumped on every sign-in, so a 401 from a request sent before it can't sign the user out.
let authGeneration = 0;
export function newAuthGeneration(): void {
  authGeneration++;
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const sentInGeneration = authGeneration;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method ?? "GET",
      credentials: "same-origin",
      headers: options.body ? { "Content-Type": "application/json" } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Couldn't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Public and auth endpoints answer 401 for their own reasons (e.g. wrong password).
    if (
      res.status === 401 &&
      sentInGeneration === authGeneration &&
      !path.startsWith("/auth/") &&
      !path.startsWith("/public/")
    )
      onUnauthorized?.();
    const fromBody = typeof data.retryAfterSeconds === "number" ? data.retryAfterSeconds : null;
    throw new ApiError(
      res.status,
      typeof data.error === "string" ? data.error : `Request failed (${res.status})`,
      // The reference only helps when the server failed (5xx): it finds that request in the
      // logs. On an ordinary answer like "Wrong username or password" it is noise, so drop it.
      res.status >= 500 && typeof data.requestId === "string" ? data.requestId : null,
      fromBody ?? parseRetryAfter(res.headers.get("Retry-After")),
    );
  }
  return data as T;
}

// Wraps anything thrown into an ApiError so pages can show one kind of error.
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  return new ApiError(0, e instanceof Error ? e.message : String(e));
}

export type Role = "student" | "instructor" | "registrar";

export interface User {
  userId: number;
  username: string;
  role: Role;
  studentId: number | null;
  instructorId: number | null;
  universityId: number | null;
  displayName?: string | null; // student or instructor name (absent in sessions from older servers)
}
