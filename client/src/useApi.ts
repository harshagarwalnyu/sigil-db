import { useEffect, useState } from "react";
import { api } from "./api";

interface Result<T> {
  path: string;
  data: T | null;
  error: string | null;
}

// Loads one GET endpoint and tracks loading / error state.
// Each result remembers which path it came from, so when the path changes
// (e.g. a new registry filter or proof token) an older answer is never shown.
// Changing `reloadKey` forces a fresh request for the same path.
export function useApi<T>(path: string | null, reloadKey = 0) {
  const [result, setResult] = useState<Result<T> | null>(null);

  useEffect(() => {
    // Forget the old answer when a new request starts, so going back to an
    // earlier path shows "loading" instead of that path's stale result.
    setResult(null);
    if (!path) return;
    let cancelled = false;
    api<T>(path)
      .then((data) => !cancelled && setResult({ path, data, error: null }))
      .catch((e: Error) => !cancelled && setResult({ path, data: null, error: e.message }));
    return () => {
      cancelled = true;
    };
  }, [path, reloadKey]);

  const current = path !== null && result?.path === path ? result : null;
  return {
    data: current?.data ?? null,
    error: current?.error ?? null,
    loading: path !== null && current === null,
  };
}
