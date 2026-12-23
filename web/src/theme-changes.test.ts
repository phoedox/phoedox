import { expect, test } from "bun:test";
import { applyChange, themeChanges } from "./theme-changes";
import type { ThemeData } from "./theme-runtime";

const base = (): ThemeData => ({ light: { bg: "#ffffff" }, dark: { bg: "#111111", accent: "#ff6600" }, body: { family: "Inter" }, display: { family: "" }, mono: { family: "" }, radius: 0, density: "" });

test("lists each changed value and undoes them one by one", () => {
  const a = base();
  const b: ThemeData = { ...base(), dark: { bg: "#00ff00", accent: "#ff6600", fg: "#eeeeee" }, radius: -1, display: { family: "Bricolage Grotesque" } };
  const ch = themeChanges(a, b);
  expect(ch.map((c) => `${c.kind}:${c.mode ?? ""}:${c.key}`).sort()).toEqual(["color:dark:bg", "color:dark:fg", "font::display", "radius::radius"]);
  const bg = ch.find((c) => c.key === "bg")!;
  applyChange(b, bg, bg.old);
  expect(b.dark.bg).toBe("#111111");
  const fg = ch.find((c) => c.key === "fg")!;
  applyChange(b, fg, fg.old);
  expect("fg" in b.dark).toBe(false);
  for (const c of ch) applyChange(b, c, c.old);
  expect(themeChanges(a, b)).toEqual([]);
});
