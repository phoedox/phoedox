import { describe, expect, test } from "bun:test";
import { detectCollections, diffContent, joinContent, splitContent } from "./live-json";

describe("live JSON documents", () => {
  const plan = { width: 10, rooms: [{ id: "r1", name: "A" }, { id: "r2", name: "B" }], tags: ["x"], walls: [] as unknown[] };

  test("collections are arrays of objects with an id", () => {
    expect(detectCollections(plan)).toEqual(["rooms"]);
  });

  test("split and join keep the content and the order", () => {
    const { items, meta } = splitContent(plan, ["rooms", "walls"]);
    expect(items.size).toBe(2);
    expect(meta).toEqual({ width: 10, tags: ["x"] });
    expect(joinContent(meta, [...items.values()].reverse(), ["rooms", "walls"])).toEqual(plan);
  });

  test("a change touches only the changed item", () => {
    const next = { ...plan, rooms: [{ id: "r1", name: "A" }, { id: "r2", name: "Bad" }, { id: "r3", name: "C" }] };
    const d = diffContent(plan, next, ["rooms"]);
    expect(d.set.map(([k]) => k.split("\u0001")[1])).toEqual(["r2", "r3"]);
    expect(d.del).toEqual([]);
    expect(d.meta).toBeUndefined();
    const gone = diffContent(next, { ...next, width: 12, rooms: next.rooms.slice(1) }, ["rooms"]);
    expect(gone.del.map((k) => k.split("\u0001")[1])).toEqual(["r1"]);
    expect(gone.meta).toEqual({ width: 12, tags: ["x"], walls: [] });
  });
});
