import { useEffect, useState } from "react";

// Deadlines come as UTC "YYYY-MM-DD HH:MM:SS".
export const deadlineMs = (utc: string) => new Date(utc.replace(" ", "T") + (utc.endsWith("Z") ? "" : "Z")).getTime();

// The current time, refreshed every 30 seconds so deadline-based UI stays right.
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
