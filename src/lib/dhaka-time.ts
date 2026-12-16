// src/lib/dhaka-time.ts
// Days and months in Bangladesh time (UTC+6, no daylight saving), whatever time zone the server runs in.
const OFFSET = 6 * 3600 * 1000;

/** "2026-12" for a moment in Dhaka */
export const dhakaMonthKey = (d: Date) => new Date(d.getTime() + OFFSET).toISOString().slice(0, 7);
/** "2026-12-15" for a moment in Dhaka */
export const dhakaDayKey = (d: Date) => new Date(d.getTime() + OFFSET).toISOString().slice(0, 10);

const shiftMonth = (key: string, by: number) => {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};
export const addMonths = shiftMonth;

/** Start (inclusive) and end (exclusive) of a Dhaka calendar month, as real moments */
export function dhakaMonthRange(monthOrDate: string | Date) {
  const key = typeof monthOrDate === "string" ? monthOrDate : dhakaMonthKey(monthOrDate);
  if (!/^\d{4}-\d{2}$/.test(key)) throw new Error("Month must look like 2026-12");
  const [y, m] = key.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1) - OFFSET);
  const end = new Date(Date.UTC(y, m, 1) - OFFSET);
  return { key, prevKey: shiftMonth(key, -1), start, end };
}

/** Start of today in Dhaka, as a real moment */
export function dhakaDayStart(d = new Date()) {
  const k = dhakaDayKey(d);
  const [y, m, day] = k.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day) - OFFSET);
}

/** Every day key of a month, in order */
export function daysOfMonth(key: string) {
  const { start, end } = dhakaMonthRange(key);
  const out: string[] = [];
  for (let t = start.getTime(); t < end.getTime(); t += 24 * 3600 * 1000) out.push(dhakaDayKey(new Date(t)));
  return out;
}
