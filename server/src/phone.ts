// One stored form for every phone number, so "917-555-0123", "(917) 555 0123",
// "9175550123" and "+1 917 555 0123" are the same number and the same row.
//
// Rules (the database CHECK on STUDENT_PHONE accepts only the result):
//   - Remove spaces, dashes, dots and brackets. Keep a leading "+".
//   - No "+" and 10 digits: a North American number, stored as +1 and the 10 digits.
//   - No "+", 11 digits that start with 1: the same, with the country code typed.
//   - Other numbers without "+" keep their digits only (we cannot know the country).
// Returns null if the input is not a phone number we accept.
export function normalizePhone(input: string): string | null {
  const value = input.trim();
  if (!/^\+?[0-9(][0-9 ().-]*[0-9]$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  let stored: string;
  if (value.startsWith("+")) stored = `+${digits}`;
  else if (digits.length === 10) stored = `+1${digits}`;
  else if (digits.length === 11 && digits.startsWith("1")) stored = `+${digits}`;
  else stored = digits;
  // Same rule as the CHECK constraint: optional +, 7 to 15 digits, at most 15 characters.
  return /^\+?[0-9]{7,15}$/.test(stored) && stored.length <= 15 ? stored : null;
}
