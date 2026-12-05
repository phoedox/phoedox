import { beforeEach, expect, test } from "bun:test";
import { saveSortPref, sortPref } from "./sortpref";

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
});

test("remembers and forgets the sort of a list", () => {
  expect(sortPref("decisions")).toBeUndefined();
  saveSortPref("decisions", "-date");
  saveSortPref("plugins", "rating");
  expect(sortPref("decisions")).toBe("-date");
  expect(sortPref("plugins", ["name", "rating", "new"] as const)).toBe("rating");
  expect(sortPref("plugins", ["name"] as const)).toBeUndefined();
  saveSortPref("decisions", "");
  expect(sortPref("decisions")).toBeUndefined();
  expect(sortPref("plugins")).toBe("rating");
});

test("broken or missing storage falls back to the default", () => {
  mem.set("phx.sort", "not json");
  expect(sortPref("decisions")).toBeUndefined();
  (globalThis as any).localStorage = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  expect(sortPref("decisions")).toBeUndefined();
  saveSortPref("decisions", "title");
});
