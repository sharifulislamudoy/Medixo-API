// Supplier (vendor) details: contact + how we pay them (bank transfer or mobile banking).
// One checker for "add vendor" and "edit vendor", so both accept exactly the same data.
export const MOBILE_BANKING = ["bKash", "Nagad", "Rocket", "Upay"] as const;

export class VendorInputError extends Error {}

function text(v: unknown, max: number, label: string) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new VendorInputError(`${label}: text expected.`);
  const t = v.trim();
  if (t.length > max) throw new VendorInputError(`${label}: at most ${max} characters.`);
  return t || null;
}

/** Validates and cleans the fields. `partial` = only fields that were sent are returned (edit). */
export function vendorData(b: Record<string, unknown>, { partial = false } = {}) {
  const has = (k: string) => !partial || k in b;
  const out: Record<string, string | null> = {};
  if (has("name")) {
    const name = text(b.name, 200, "Name");
    if (!name) throw new VendorInputError("Supplier name is required.");
    out.name = name;
  }
  if (has("shopName")) out.shopName = text(b.shopName, 200, "Shop / company");
  if (has("phone")) {
    const p = text(b.phone, 20, "Phone");
    if (p && !/^\+?[0-9 -]{6,20}$/.test(p)) throw new VendorInputError("Phone: digits only.");
    out.phone = p;
  }
  if (has("email")) {
    const e = text(b.email, 200, "Email")?.toLowerCase() ?? null;
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new VendorInputError("Email is not valid.");
    out.email = e;
  }
  if (has("address")) out.address = text(b.address, 500, "Address");
  if (has("bankName")) out.bankName = text(b.bankName, 200, "Bank");
  if (has("bankBranch")) out.bankBranch = text(b.bankBranch, 200, "Branch");
  if (has("accountName")) out.accountName = text(b.accountName, 200, "Account name");
  if (has("accountNumber")) {
    const a = text(b.accountNumber, 40, "Account number")?.replace(/\s+/g, "") ?? null;
    if (a && !/^[0-9-]{6,40}$/.test(a)) throw new VendorInputError("Account number: digits (and -) only.");
    out.accountNumber = a;
  }
  if (has("routingNumber")) {
    const r = text(b.routingNumber, 20, "Routing number")?.replace(/\s+/g, "") ?? null;
    if (r && !/^\d{9}$/.test(r)) throw new VendorInputError("Routing number has 9 digits.");
    out.routingNumber = r;
  }
  if (has("mobileBankingType")) {
    const t = text(b.mobileBankingType, 20, "Mobile banking");
    if (t && !(MOBILE_BANKING as readonly string[]).includes(t)) throw new VendorInputError("Mobile banking: bKash, Nagad, Rocket or Upay.");
    out.mobileBankingType = t;
  }
  if (has("mobileBankingNumber")) {
    const n = text(b.mobileBankingNumber, 20, "Mobile banking number")?.replace(/[\s-]+/g, "") ?? null;
    if (n && !/^(?:\+?88)?01[3-9]\d{8}$/.test(n)) throw new VendorInputError("Mobile banking number: 11 digits, starts with 01.");
    out.mobileBankingNumber = n;
  }
  if (has("notes")) out.notes = text(b.notes, 1000, "Notes");
  // a bank account needs a bank; mobile banking needs both type and number
  const bank = partial ? null : out;
  if (bank && bank.accountNumber && !bank.bankName) throw new VendorInputError("Add the bank name for this account number.");
  if (!partial && !!out.mobileBankingType !== !!out.mobileBankingNumber) throw new VendorInputError("Mobile banking needs both the type and the number.");
  return out;
}

export const vendorProfileSelect = {
  id: true,
  name: true,
  shopName: true,
  phone: true,
  email: true,
  bidEmail: true,
  address: true,
  bankName: true,
  bankBranch: true,
  accountName: true,
  accountNumber: true,
  routingNumber: true,
  mobileBankingType: true,
  mobileBankingNumber: true,
  notes: true,
} as const;
