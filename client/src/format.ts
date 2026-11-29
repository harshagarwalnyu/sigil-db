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
