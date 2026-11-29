import type { ReactNode } from "react";
import { useDocumentTitle } from "./useDocumentTitle";

// Page heading; also sets document.title so every route has its own tab title.
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  useDocumentTitle(title);
  return (
    <div className="page-header">
      <div>
        {/* tabIndex -1 so focus can move here after a route change */}
        <h1 tabIndex={-1}>{title}</h1>
        {subtitle && <p className="muted page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
