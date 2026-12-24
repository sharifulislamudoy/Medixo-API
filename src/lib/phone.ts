// Bangladeshi mobile numbers, however they are typed, become one form: 01XXXXXXXXX (11 digits).
//   "+880 1711-234567", "8801711234567", "00880 1711 234 567", "01711 234567", "1711234567" → "01711234567"
// Spaces, dashes, dots and brackets are ignored. Anything that is not a BD mobile number → null.
export function normalizeBdPhone(input: unknown): string | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  // Bangla digits (০-৯) too
  let d = String(input).replace(/[০-৯]/g, (c) => String(c.charCodeAt(0) - 0x09e6)).replace(/\D/g, "");
  if (d.startsWith("00880")) d = d.slice(5);
  else if (d.startsWith("880")) d = d.slice(3);
  if (d.length === 10 && d.startsWith("1")) d = "0" + d;
  return /^01[3-9]\d{8}$/.test(d) ? d : null;
}

export const PHONE_ERROR = "Enter a valid Bangladeshi mobile number, e.g. 01712345678 or +8801712345678.";

/** For searches: a phone-like search ("+880 1711…", "01711 23") is matched in the 01… form */
export function phoneSearch(q: string): string | null {
  const digits = q.replace(/[০-৯]/g, (c) => String(c.charCodeAt(0) - 0x09e6)).replace(/\D/g, "");
  if (digits.length < 4 || /[a-z]/i.test(q)) return null;
  const full = normalizeBdPhone(q);
  if (full) return full;
  // a part of a number: drop a typed country code
  return digits.replace(/^00880|^880/, "0");
}
