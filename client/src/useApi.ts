import { useCallback, useEffect, useRef, useState } from "react";
import { api, toApiError, type ApiError } from "./api";

interface Result<T> {
  path: string;
  key: number; // the reloadKey of the request that produced this result
  tick: number; // the reload() generation that produced this result
  refreshError?: ApiError | null; // a background refresh failed; data is the last good answer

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
  // Ticks started by refreshInBackground(): on failure they keep the last good data.
  const backgroundTicks = useRef(new Set<number>());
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
        if (cancelled) return;
        const error = toApiError(e);
        setResult((prev) =>
          backgroundTicks.current.has(tick) && prev?.data && prev.path === path && prev.key === reloadKey
            ? { ...prev, tick, refreshError: error }
            : { path, key: reloadKey, tick, data: null, error },
        );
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

  // Like reload(), but a failure keeps the rows on screen and sets refreshError instead.
  const refreshInBackground = useCallback(() => {
    setTick((n) => {
      backgroundTicks.current.add(n + 1);
      return n + 1;
    });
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
    refreshError: current?.refreshError ?? null,
    reload,
    refreshInBackground,
  };
}
