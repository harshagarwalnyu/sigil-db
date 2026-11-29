import { useEffect } from "react";

// Sets the browser tab title for the current route, e.g. "Verify a proof · Sigil".
export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    document.title = title ? `${title} · Sigil` : "Sigil";
  }, [title]);
}
