// Helpers for member lists (ADR-0111), kept free of DOM code for tests.

/** Access presets in days; "" = permanent, "date" = pick a date (ADR-0111). */
export const ACCESS_PRESETS = ["", "7", "30", "90", "date"] as const;
export type Access = (typeof ACCESS_PRESETS)[number];

const MAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** A plausible e-mail address (the server checks that the account exists). */
export const isEmail = (s: string) => MAIL.test(s);

/** Splits pasted or typed text into addresses. A pasted list like
 *  "Anna Muster <anna@example.org>, ben@example.org" keeps only the addresses;
 *  a single word stays, so the person sees why it is not one. */
export function splitEmails(text: string): string[] {
  const parts = text.split(/[\s,;]+/).map((s) => s.replace(/^[<("']+|[>)"'.]+$/g, "").trim()).filter(Boolean);
  return parts.length > 1 && parts.some((p) => p.includes("@")) ? parts.filter((p) => p.includes("@")) : parts;
}

/** The local day n days after today, as YYYY-MM-DD. */
export function dayAfter(n: number, today = new Date()): string {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + n, 12);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The day an access preset ends, as YYYY-MM-DD; "" for permanent. */
export function accessUntil(access: Access, picked: string, today = new Date()): string {
  if (!access) return "";
  if (access === "date") return picked;
  return dayAfter(Number(access), today);
}
