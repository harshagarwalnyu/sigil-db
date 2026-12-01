// One stored form for every phone number, so "917-555-0123", "(917) 555 0123",
// "9175550123" and "+1 917 555 0123" are the same number and the same row.
//
// Rules (the database CHECK on STUDENT_PHONE accepts only the result):
//   - Remove spaces, dashes, dots and brackets. Keep a leading "+".
//   - No "+" and a North American number (area code and exchange start with 2-9),
//     with or without the leading 1: stored as +1 and the 10 digits.
//   - Other numbers without "+" keep their digits only. We do not guess a country,
//     so a French "06 12 34 56 78" stays 0612345678.
//   - At most 15 characters in total, so a number with "+" has at most 14 digits.
// Returns null if the input is not a phone number we accept.
const NANP = /^1?([2-9][0-9]{2}[2-9][0-9]{6})$/;

export function normalizePhone(input: string): string | null {
  const value = input.trim();
  if (!/^\+?[0-9(][0-9 ().-]*[0-9]$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  const nanp = NANP.exec(digits);
  const stored = value.startsWith("+") ? `+${digits}` : nanp ? `+1${nanp[1]}` : digits;
  return isStoredPhone(stored) ? stored : null;
}

// Same rule as the CHECK constraint on STUDENT_PHONE.
export function isStoredPhone(stored: string): boolean {
  return /^\+?[0-9]{7,15}$/.test(stored) && stored.length <= 15 && !NANP.test(stored);
}

export const PHONE_RULE = "Must have 7 to 15 digits (7 to 14 after a +)";
