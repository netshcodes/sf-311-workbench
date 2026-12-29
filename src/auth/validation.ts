const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WHITESPACE_PATTERN = /\s/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  if (trimmed.length < 3 || trimmed.length > 254) return false;
  if (WHITESPACE_PATTERN.test(trimmed)) return false;
  if (!EMAIL_PATTERN.test(trimmed)) return false;
  const atIndex = trimmed.indexOf("@");
  const localPart = trimmed.slice(0, atIndex);
  if (localPart.length > 64) return false;
  return true;
}
