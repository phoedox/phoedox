/**
 * Sort orders people chose in lists (decisions, entries, plugins, feedback),
 * remembered per browser so they stay when someone opens another page and
 * comes back. Only a convenience: without storage the default order is used.
 */
const KEY = "phx.sort";

function all(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** The remembered sort of a list, if it is one of the allowed values. */
export function sortPref<T extends string>(list: string, allowed?: readonly T[]): T | undefined {
  const v = all()[list];
  if (typeof v !== "string" || !v) return undefined;
  return !allowed || allowed.includes(v as T) ? (v as T) : undefined;
}

/** Remembers the sort of a list ("" forgets it). */
export function saveSortPref(list: string, value: string) {
  try {
    const a = all();
    if (value) a[list] = value;
    else delete a[list];
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    /* private mode or full storage: only for this visit */
  }
}
