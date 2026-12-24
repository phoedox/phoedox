import { describe, expect, test } from "bun:test";
import { shortVariantTitles } from "./variant-titles";

const v = (label: string, title: string) => ({ id: label, label, title });

describe("shortVariantTitles", () => {
  test("drops the shared words and the label", () => {
    const m = shortVariantTitles([v("A", "Plugins page A: three tabs"), v("B", "Plugins page B: store with sidebar"), v("C", "Plugins page C – list and details")]);
    expect([...m.values()]).toEqual(["Three tabs", "Store with sidebar", "List and details"]);
  });
  test("drops shared words before a dash", () => {
    const m = shortVariantTitles([v("A", "Start screen – Minimal"), v("B", "Start screen – Cards")]);
    expect([...m.values()]).toEqual(["Minimal", "Cards"]);
  });
  test("keeps distinct titles", () => {
    const m = shortVariantTitles([v("A", "Dark hero"), v("B", "Light cards")]);
    expect([...m.values()]).toEqual(["Dark hero", "Light cards"]);
  });
  test("never empties a title", () => {
    const m = shortVariantTitles([v("A", "Home A"), v("B", "Home B")]);
    expect([...m.values()]).toEqual(["Home A", "Home B"]);
  });
  test("strips a leading label alone", () => {
    const m = shortVariantTitles([v("A", "A: cards"), v("B", "Variant B – table")]);
    expect([...m.values()]).toEqual(["Cards", "Table"]);
  });
  test("a single variant keeps its words, minus the label", () => {
    expect(shortVariantTitles([v("A", "Onboarding")]).get("A")).toBe("Onboarding");
  });
  test("copies with the same title stay readable", () => {
    const m = shortVariantTitles([v("A", "Landing page"), v("B", "Landing page (copy)")]);
    expect([...m.values()]).toEqual(["Landing page", "Landing page (copy)"]);
  });
});
