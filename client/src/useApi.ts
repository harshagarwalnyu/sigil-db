import { useCallback, useEffect, useState } from "react";
import { api, toApiError, type ApiError } from "./api";

type RequestOptions = Parameters<typeof api>[1];

interface Result<T> {
  path: string;
  options: RequestOptions;
  data: T | null;
  error: ApiError | null;
}

// Loads an endpoint and tracks loading / error state. Pass memoized options
// when the request needs a method or body. Each result belongs to its path and options.
// Changing `reloadKey` or calling `reload()` forces a fresh request.
export function useApi<T>(path: string | null, reloadKey = 0, options?: RequestOptions) {
  const [result, setResult] = useState<Result<T> | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    // Forget the old answer when a new request starts, so going back to an
    // earlier request shows "loading" instead of its stale result.
    setResult(null);
    if (!path) return;
    let cancelled = false;
    api<T>(path, options)
      .then((data) => !cancelled && setResult({ path, options, data, error: null }))
      .catch((e: unknown) => !cancelled && setResult({ path, options, data: null, error: toApiError(e) }));
    return () => {
      cancelled = true;
    };
  }, [path, options, reloadKey, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  const current = path !== null && result?.path === path && result.options === options ? result : null;
  return {
    data: current?.data ?? null,
    error: current?.error?.message ?? null,
    apiError: current?.error ?? null,
    loading: path !== null && current === null,
    reload,
  };
}
