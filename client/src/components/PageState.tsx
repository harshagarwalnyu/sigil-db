import type { ReactNode } from "react";
import type { ApiError } from "../api";
import { EmptyState } from "./EmptyState";
import { Skeleton } from "./Skeleton";
import { StatusBanner } from "./StatusBanner";

interface Props<T> {
  loading: boolean;
  error: ApiError | null;
  data: T | null;
  onRetry?: () => void;
  isEmpty?: (data: T) => boolean;
  empty?: { title: string; hint?: ReactNode; action?: ReactNode };
  skeleton?: "table" | "card";
  children: (data: T) => ReactNode;
}

// One place for the loading / error / empty / data states of a useApi() result.
export function PageState<T>({ loading, error, data, onRetry, isEmpty, empty, skeleton = "table", children }: Props<T>) {
  if (loading) return <Skeleton variant={skeleton} />;
  if (error) return <ErrorBanner error={error} onRetry={onRetry} />;
  if (data === null) return null;
  if (isEmpty?.(data)) return <EmptyState title={empty?.title ?? "Nothing here yet"} hint={empty?.hint} action={empty?.action} />;
  return <>{children(data)}</>;
}

export function ErrorBanner({ error, onRetry, onDismiss }: { error: ApiError; onRetry?: () => void; onDismiss?: () => void }) {
  return (
    <StatusBanner
      kind="error"
      requestId={error.requestId}
      onDismiss={onDismiss}
      action={
        onRetry && (
          <button type="button" className="btn-secondary" onClick={onRetry}>
            Try again
          </button>
        )
      }
    >
      {error.message}
    </StatusBanner>
  );
}
