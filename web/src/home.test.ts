import { expect, test } from "bun:test";
import { continueTiles, matchProjects, pageOf, relativeTime, sortProjects } from "./home";

test("relative time", () => {
  const now = Date.parse("2026-11-14T12:00:00Z");
  expect(relativeTime("2026-11-14T10:00:00Z", now, "en")).toBe("2 hours ago");
  expect(relativeTime("2026-11-13T12:00:00Z", now, "de")).toBe("gestern");
  expect(relativeTime("2026-11-14T11:59:50Z", now, "en")).toBe("this minute");
});

test("project search", () => {
  const ps = [{ name: "Phoedox", slug: "phoedox", description: "Entwicklung und Betrieb" }, { name: "Somaro", slug: "somaro", description: "" }];
  expect(matchProjects(ps, "").length).toBe(2);
  expect(matchProjects(ps, "betrieb pho").map((p) => p.slug)).toEqual(["phoedox"]);
  expect(matchProjects(ps, "xyz")).toEqual([]);
});

test("continue tiles", () => {
  const recent = [1, 2, 3, 4].map((i) => ({ kind: "recent" as const, href: `/r${i}`, title: `R${i}`, sub: "", icon: "FileText" }));
  const text = { due: (n: number) => `${n} due`, dueSub: "My tasks", sugg: (n: number) => `${n} suggestions` };
  const tiles = continueTiles(2, [{ project: "a", name: "A", count: 3 }], recent, text);
  expect(tiles.map((x) => x.kind)).toEqual(["due", "suggestions", "recent", "recent"]);
  expect(tiles[1].href).toBe("/p/a/suggestions");
  expect(continueTiles(0, [], [], text)).toEqual([]);
});

test("project sort", () => {
  const ps = [{ id: "a", name: "zeta", at: "2026-12-01T00:00:00Z" }, { id: "b", name: "Alpha", at: null }, { id: "c", name: "beta", at: "2026-12-20T00:00:00Z" }, { id: "d", name: "Delta", at: null }];
  expect(sortProjects(ps, "name", (p) => p.at).map((p) => p.id)).toEqual(["b", "c", "d", "a"]);
  expect(sortProjects(ps, "activity", (p) => p.at).map((p) => p.id)).toEqual(["c", "a", "b", "d"]);
  expect(ps[0].id).toBe("a");
  const nums = ["Test 10", "Test 2", "Test 1"].map((name) => ({ id: name, name }));
  expect(sortProjects(nums, "name", () => null).map((p) => p.name)).toEqual(["Test 1", "Test 2", "Test 10"]);
});

test("page of a list", () => {
  const list = Array.from({ length: 53 }, (_, i) => i);
  expect(pageOf(list, 0, 25)).toMatchObject({ page: 0, pages: 3, from: 1, to: 25 });
  expect(pageOf(list, 2, 25)).toMatchObject({ items: [50, 51, 52], from: 51, to: 53 });
  expect(pageOf(list, 9, 25).page).toBe(2);
  expect(pageOf([], 0, 25)).toMatchObject({ pages: 1, from: 0, to: 0 });
});
