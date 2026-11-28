// Small fetch wrapper: sends the session cookie and turns API errors into exceptions
// whose message is the server's error text (e.g. a trigger's message).
export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export type Role = "student" | "instructor" | "registrar";

export interface User {
  userId: number;
  username: string;
  role: Role;
  studentId: number | null;
  instructorId: number | null;
  universityId: number | null;
}
