import { useState } from "react";
import { toApiError, type ApiError } from "../api";

// Tracks one write action (busy, error, success message) for a form or button.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run(task: () => Promise<unknown>, successMessage?: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await task();
      if (successMessage) setDone(successMessage);
      return true;
    } catch (e) {
      setError(toApiError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, done, run, clear: () => (setError(null), setDone(null)) };
}

export const LETTERS = ["A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "F"] as const;
