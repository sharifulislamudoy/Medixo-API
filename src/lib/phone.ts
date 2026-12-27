// Every phone number is saved in one form: +880 and exactly 10 digits (+8801712345678).
// It may be typed or sent in other ways; these all become "+8801712345678":
//   "+880 1712-345678", "8801712345678", "00880 1712 345 678", "01712 345678", "1712345678", "+88001712345678"
// Spaces, dashes, dots and brackets are ignored. Not exactly 10 digits after +880 → null.
export const digitsOf = (v: string) => v.replace(/[০-৯]/g, (c) => String(c.charCodeAt(0) - 0x09e6)).replace(/\D/g, "");

export function normalizeBdPhone(input: unknown): string | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const text = String(input).trim();
  let d = digitsOf(text);
  if (d.startsWith("00880")) d = d.slice(5);
  // without a "+", 880 is the country code only when more than the 10 digits were typed
  else if (d.startsWith("880") && (text.startsWith("+") || d.length > 10)) d = d.slice(3);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[1-9]\d{9}$/.test(d) ? `+880${d}` : null;
}

export const PHONE_ERROR = "Enter a valid phone number: +880 and then exactly 10 digits, e.g. +8801712345678.";

/** The number as it may stand in the database: +880…, or an older form (01… or the bare 10 digits) */
export function phoneForms(input: string): string[] {
  const full = normalizeBdPhone(input);
  return full ? [full, `0${full.slice(4)}`, full.slice(4)] : [input.trim()];
}

/**
 * For searches: a phone-like search ("+880 1711…", "01711 23") as "01711…".
 * "+8801711…" contains "01711…", so this finds a number saved in either form.
 */
export function phoneSearch(q: string): string | null {
  const digits = digitsOf(q);
  if (digits.length < 4 || /[a-z]/i.test(q)) return null;
  const full = normalizeBdPhone(q);
  if (full) return `0${full.slice(4)}`;
  // a part of a number: drop a typed country code
  return digits.replace(/^00880|^880/, "0").replace(/^00/, "0");
}
