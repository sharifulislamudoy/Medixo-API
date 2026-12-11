// src/lib/password.ts
// One password policy for sign-up (customer + delivery) and admin password reset.
// Keep the same rules in the frontends' PasswordRules component.
export const PASSWORD_RULES: { id: string; label: string; test: (p: string) => boolean }[] = [
  { id: "length", label: "At least 8 characters", test: (p) => p.length >= 8 },
  { id: "upper", label: "One uppercase letter (A-Z)", test: (p) => /[A-Z]/.test(p) },
  { id: "number", label: "One number (0-9)", test: (p) => /\d/.test(p) },
  { id: "special", label: "One special character (!@#$...)", test: (p) => /[^A-Za-z0-9\s]/.test(p) },
];

/** Returns an error message, or null when the password is acceptable. */
export function passwordError(password: unknown): string | null {
  if (typeof password !== "string" || !password) return "Password is required";
  if (password.length > 72) return "Password must be at most 72 characters";
  if (/\s/.test(password)) return "Password must not contain spaces";
  const missing = PASSWORD_RULES.filter((r) => !r.test(password)).map((r) => r.label);
  return missing.length ? `Password needs: ${missing.join(", ")}` : null;
}
