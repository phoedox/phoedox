import type { ThemeData } from "./theme-runtime";

/** One value the AI changed. */
export interface AIChange {
  kind: "color" | "font" | "radius" | "density" | "logo";
  key: string;
  mode?: "light" | "dark";
  old: string | number | undefined;
  new: string | number | undefined;
}

/** The values that differ between two themes. */
export function themeChanges(a: ThemeData, b: ThemeData): AIChange[] {
  const out: AIChange[] = [];
  for (const mode of ["light", "dark"] as const) {
    const keys = new Set([...Object.keys(a[mode]), ...Object.keys(b[mode])]);
    for (const k of keys) if ((a[mode][k] ?? "") !== (b[mode][k] ?? "")) out.push({ kind: "color", key: k, mode, old: a[mode][k], new: b[mode][k] });
  }
  for (const k of ["body", "display", "mono"] as const) if ((a[k]?.family ?? "") !== (b[k]?.family ?? "")) out.push({ kind: "font", key: k, old: a[k]?.family, new: b[k]?.family });
  if ((a.radius || 0) !== (b.radius || 0)) out.push({ kind: "radius", key: "radius", old: a.radius, new: b.radius });
  if ((a.density || "") !== (b.density || "")) out.push({ kind: "density", key: "density", old: a.density, new: b.density });
  if ((a.logo ?? "") !== (b.logo ?? "")) out.push({ kind: "logo", key: "logo", old: a.logo, new: b.logo });
  return out;
}

/** Sets one value of a theme (undefined removes a colour). */
export function applyChange(d: ThemeData, c: AIChange, v: string | number | undefined) {
  if (c.kind === "color" && c.mode) {
    if (v === undefined || v === "") delete d[c.mode][c.key];
    else d[c.mode][c.key] = String(v);
  } else if (c.kind === "font") d[c.key as "body"] = v ? { family: String(v) } : { family: "" };
  else if (c.kind === "radius") d.radius = Number(v ?? 0);
  else if (c.kind === "density") d.density = (v ?? "") as ThemeData["density"];
  else d.logo = v ? String(v) : undefined;
}

