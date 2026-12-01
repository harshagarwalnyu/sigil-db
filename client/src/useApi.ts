import { useCallback, useEffect, useState } from "react";
import { api, toApiError, type ApiError } from "./api";

interface Result<T> {
  path: string;
  data: T | null;
  error: ApiError | null;
}

// Loads one GET endpoint and tracks loading / refreshing / error state.
// Each result remembers which path it came from, so when the path changes
// (e.g. a new registry filter or proof token) an older answer is never shown.
// When reload() runs for the same path, existing data stays visible while refreshing
// so lists and tables update in place without flashing a skeleton.
export function useApi<T>(path: string | null, reloadKey = 0) {
  const [result, setResult] = useState<Result<T> | null>(null);
  const [tick, setTick] = useState(0);
  const [fetchingPath, setFetchingPath] = useState<string | null>(null);

  useEffect(() => {
    if (!path) {
      setFetchingPath(null);
      return;
    }
    let cancelled = false;
    setFetchingPath(path);
    api<T>(path)
      .then((data) => {
        if (!cancelled) setResult({ path, data, error: null });
      })
      .catch((e: unknown) => {
        if (!cancelled) setResult({ path, data: null, error: toApiError(e) });
      })
      .finally(() => {
        if (!cancelled) setFetchingPath((cur) => (cur === path ? null : cur));
      });
    return () => {
      cancelled = true;
    };
  }, [path, reloadKey, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  const current = path !== null && result?.path === path ? result : null;
  return {
    data: current?.data ?? null,
    error: current?.error?.message ?? null,
    apiError: current?.error ?? null,
    loading: path !== null && current === null,
    refreshing: path !== null && current !== null && fetchingPath === path,
    reload,
  };
}
