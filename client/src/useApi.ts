import { useCallback, useEffect, useState } from "react";
import { api, toApiError, type ApiError } from "./api";

interface Result<T> {
  path: string;
  key: number; // the reloadKey of the request that produced this result
  tick: number; // the reload() generation that produced this result

  data: T | null;
  error: ApiError | null;
}

// Loads one GET endpoint and tracks loading / refreshing / error state.
// Each result remembers which path it came from, so when the path changes
// (e.g. a new registry filter or proof token) an older answer is never shown.
// When reload() runs for the same path, existing data stays visible while refreshing
// so lists and tables update in place without flashing a skeleton.
// A new path or `reloadKey` is a new request (e.g. checking a proof again, or going Back
// to an earlier proof): the old answer is dropped, so a stale verdict is never shown.
export function useApi<T>(path: string | null, reloadKey = 0) {
  const [result, setResult] = useState<Result<T> | null>(null);
  const [tick, setTick] = useState(0);
  // Keep the old result only for reload() of the same request; forget it on any other change.
  // This runs during render (not in an effect), so no frame ever shows the old answer.
  const [request, setRequest] = useState({ path, key: reloadKey });
  if (request.path !== path || request.key !== reloadKey) {
    setRequest({ path, key: reloadKey });
    setResult(null);
  }

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    api<T>(path)
      .then((data) => {
        if (!cancelled) setResult({ path, key: reloadKey, tick, data, error: null });
      })
      .catch((e: unknown) => {
        if (!cancelled) setResult({ path, key: reloadKey, tick, data: null, error: toApiError(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [path, reloadKey, tick]);

  // Same request again. Data stays on screen; a failed result is cleared, so a retry shows
  // "loading" (and hides the retry button) instead of the old error.
  const reload = useCallback(() => {
    setResult((r) => (r?.error ? null : r));
    setTick((n) => n + 1);
  }, []);

  const current = path !== null && result?.path === path && result.key === reloadKey ? result : null;
  return {
    data: current?.data ?? null,
    error: current?.error?.message ?? null,
    apiError: current?.error ?? null,
    loading: path !== null && current === null,
    // True from the reload() call (same render) until the newer result arrives, so write
    // controls that check it never re-enable against the old rows.
    refreshing: current !== null && current.tick !== tick,
    reload,
  };
}
