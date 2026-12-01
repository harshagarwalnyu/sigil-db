import type { ReactNode } from "react";

export type BannerKind = "info" | "success" | "warning" | "error";

// Icon + a text word, so the meaning never relies on the glyph or colour alone.
const look: Record<BannerKind, { icon: string; word: string }> = {
  info: { icon: "i", word: "Info" },
  success: { icon: "✓", word: "Success" },
  warning: { icon: "!", word: "Warning" },
  error: { icon: "✗", word: "Error" },
};

interface Props {
  kind: BannerKind;
  children: ReactNode;
  requestId?: string | null; // the server's reference for a failed request
  action?: ReactNode;
  onDismiss?: () => void;
  // "auto": errors/warnings are alerts, the rest polite status. "none" when a parent live region announces it.
  live?: "auto" | "none";
}

export function StatusBanner({ kind, children, requestId, action, onDismiss, live = "auto" }: Props) {
  const role = live === "none" ? undefined : kind === "error" || kind === "warning" ? "alert" : "status";
  return (
    <div className={`banner banner-${kind}`} role={role}>
      <span className="banner-icon" aria-hidden="true">
        {look[kind].icon}
      </span>
      <div className="banner-body">
        <p>
          <strong>{look[kind].word}:</strong> {children}
        </p>
        {requestId && <p className="small muted">If this keeps happening, give this code to support: {requestId}</p>}
        {action && <div className="banner-action">{action}</div>}
      </div>
      {onDismiss && (
        <button type="button" className="btn-link banner-close" onClick={onDismiss} aria-label="Dismiss message">
          ×
        </button>
      )}
    </div>
  );
}
