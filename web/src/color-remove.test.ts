import { expect, test } from "bun:test";
import { chipCodes, withoutColorChip } from "./color-remove";

const md = "# Colours\n\nWe drink #cafe, the grey is #bdbdbd.\n\n| A | B |\n|---|---|\n| #cafe | `#fff` |\n\nAgain #cafe and rgb(1, 2, 3).";

test("finds the chips of a page", () => {
  expect(chipCodes(md, "Colours")).toEqual(["#cafe", "#bdbdbd", "#cafe", "#fff", "#cafe", "rgb(1, 2, 3)"]);
});

test("removes exactly the chosen chip", () => {
  const second = withoutColorChip(md, "Colours", 2)!;
  expect(second).toContain("| \\#cafe | `#fff` |");
  expect(chipCodes(second, "Colours")).toEqual(["#cafe", "#bdbdbd", "#fff", "#cafe", "rgb(1, 2, 3)"]);
  const code = withoutColorChip(md, "Colours", 3)!;
  expect(code).toContain("`#fff `");
  expect(chipCodes(code, "Colours")).toEqual(["#cafe", "#bdbdbd", "#cafe", "#cafe", "rgb(1, 2, 3)"]);
  const fn = withoutColorChip(md, "Colours", 5)!;
  expect(fn).toContain("rgb\\(1, 2, 3)");
  expect(chipCodes(fn, "Colours").length).toBe(5);
  expect(withoutColorChip(md, "Colours", 9)).toBeUndefined();
});

test("an escaped code renders as plain text", () => {
  const out = withoutColorChip(md, "Colours", 0)!;
  expect(out.startsWith("# Colours\n\nWe drink \\#cafe,")).toBe(true);
  expect(chipCodes(out, "Colours")).toEqual(["#bdbdbd", "#cafe", "#fff", "#cafe", "rgb(1, 2, 3)"]);
});
