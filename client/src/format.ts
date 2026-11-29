// The API returns datetimes as 'YYYY-MM-DD HH:MM:SS' in UTC; label them so nobody reads local time.
export function formatUtc(value: string | null | undefined): string {
  if (!value) return "-";
  const plain = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?(\.\d+)?Z?$/.exec(value);
  if (plain) return `${plain[1]} ${plain[2]} UTC`;
  return value; // dates without a time, or anything unexpected, shown as-is
}

// Copies text; returns false when the browser blocks the clipboard.
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Terms look like "Fall 2025". Orders by year, then season, so Spring 2026 comes after
// Fall 2025 (plain string order would not). Other formats sort after, alphabetically.
const seasons: Record<string, number> = { winter: 1, spring: 2, summer: 3, fall: 4, autumn: 4 };
export function compareTerms(a: string, b: string): number {
  const key = (t: string) => {
    const m = /^(\w+)\s+(\d{4})$/.exec(t.trim());
    const season = m ? seasons[m[1].toLowerCase()] : undefined;
    return m && season ? Number(m[2]) * 10 + season : null;
  };
  const ka = key(a);
  const kb = key(b);
  if (ka !== null && kb !== null) return ka - kb;
  if (ka !== null) return -1;
  if (kb !== null) return 1;
  return a.localeCompare(b);
}
