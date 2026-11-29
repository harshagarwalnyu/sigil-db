// Grey placeholder blocks shown while data loads. Screen readers hear a single
// "Loading" message instead of the blocks.
export function Skeleton({ variant = "table", rows = 4 }: { variant?: "table" | "card"; rows?: number }) {
  return (
    <div className={`skeleton skeleton-${variant}`} role="status">
      <span className="sr-only">Loading…</span>
      <div aria-hidden="true">
        {variant === "card" ? (
          <div className="skeleton-card-box">
            <div className="skeleton-line w-40" />
            <div className="skeleton-line w-80" />
            <div className="skeleton-line w-60" />
          </div>
        ) : (
          Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton-line skeleton-row" />)
        )}
      </div>
    </div>
  );
}
