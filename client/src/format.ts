// The API returns datetimes as 'YYYY-MM-DD HH:MM:SS' in UTC; label them so nobody reads local time.
export function formatUtc(value: string | null | undefined): string {
  if (!value) return "-";
  const plain = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?(\.\d+)?Z?$/.exec(value);
  if (plain) return `${plain[1]} ${plain[2]} UTC`;
  return value; // dates without a time, or anything unexpected, shown as-is
}

// Parse a UTC datetime string ('YYYY-MM-DD HH:MM:SS' or ISO) into epoch milliseconds.
export function parseUtcMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const ms = Date.parse(iso.endsWith("Z") ? iso : `${iso}Z`);
  return Number.isNaN(ms) ? null : ms;
}

// Human-friendly relative label ("in 19 days", "3 hours ago", "just now") alongside exact UTC.
export function formatRelative(value: string | null | undefined, nowMs = Date.now()): string | null {
  const ms = parseUtcMs(value);
  if (ms === null) return null;
  const diffSec = Math.round((ms - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 60) return "just now";
  const mins = Math.round(abs / 60);
  if (mins < 60) {
    const unit = mins === 1 ? "minute" : "minutes";
    return diffSec > 0 ? `in ${mins} ${unit}` : `${mins} ${unit} ago`;
  }
  const hours = Math.round(abs / 3600);
  if (hours < 48) {
    const unit = hours === 1 ? "hour" : "hours";
    return diffSec > 0 ? `in ${hours} ${unit}` : `${hours} ${unit} ago`;
  }
  const days = Math.round(abs / 86400);
  const unit = days === 1 ? "day" : "days";
  return diffSec > 0 ? `in ${days} ${unit}` : `${days} ${unit} ago`;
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

// Grade points in hundredths, so the sums stay exact integers.
const GRADE_POINTS_X100: Record<string, number> = {
  A: 400,
  "A-": 370,
  "B+": 330,
  B: 300,
  "B-": 270,
  "C+": 230,
  C: 200,
  "C-": 170,
  "D+": 130,
  D: 100,
  F: 0,
};

// Credit-weighted GPA over graded courses, rounded half up to 2 decimals like
// ROUND(SUM(...)/SUM(credit_hours), 2) in sql/04_queries/khalid.sql (exact decimal math).
export function computeGpa(rows: { letter_grade: string | null; credit_hours: number }[]): string | null {
  let points = 0; // sum of credits x grade points x 100
  let credits = 0;
  for (const r of rows) {
    if (!r.letter_grade) continue;
    const pts = GRADE_POINTS_X100[r.letter_grade.trim().toUpperCase()]; // MySQL compares grades case-insensitively
    if (pts === undefined) continue;
    const ch = Number(r.credit_hours);
    if (!Number.isInteger(ch) || ch <= 0) continue; // credit_hours is a positive INT
    points += ch * pts;
    credits += ch;
  }
  if (credits === 0) return null;
  // MySQL divides to 5 decimals (scale 1 + div_precision_increment 4), then ROUND(..., 2).
  // Both steps round half up; do the same with integers only.
  const x100000 = Math.floor((2 * points * 1000 + credits) / (2 * credits));
  const hundredths = Math.floor((x100000 + 500) / 1000);
  return `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`;
}
