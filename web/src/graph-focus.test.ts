import { describe, expect, test } from "bun:test";
import { degrees, mergeEdges, neighbourGroups, neighbourhood, placeLabels, ringLayout } from "./graph-focus";
import { layout } from "./graph-layout";

const edges = [
  { from: "anna", rel: "lived_in", to: "town" },
  { from: "anna", rel: "died_in", to: "town" },
  { from: "anna", rel: "buried_in", to: "town" },
  { from: "ben", rel: "died_in", to: "town" },
  { from: "carl", rel: "died_in", to: "town" },
  { from: "town", rel: "part_of", to: "county" },
  { from: "anna", rel: "lived_in", to: "town" }, // duplicate
  { from: "ben", rel: "child_of", to: "anna" },
  { from: "x", rel: "related_to", to: "x" }, // self loop
];

describe("graph focus", () => {
  test("relations of one pair become one line", () => {
    const pairs = mergeEdges(edges);
    expect(pairs.length).toBe(5);
    const at = pairs.find((p) => p.a === "anna" && p.b === "town")!;
    expect(at.rels.map((r) => r.rel)).toEqual(["lived_in", "died_in", "buried_in"]);
    expect(degrees(pairs).get("town")).toBe(4);
  });

  test("neighbours are grouped by their relations, from the selected entry's side", () => {
    const g = neighbourGroups("town", mergeEdges(edges));
    expect(g.map((x) => [x.out, x.in, x.ids.sort()])).toEqual([
      [[], ["died_in"], ["ben", "carl"]],
      [[], ["buried_in", "died_in", "lived_in"], ["anna"]],
      [["part_of"], [], ["county"]],
    ]);
  });

  test("the ring keeps neighbours apart and groups together", () => {
    const groups = neighbourGroups("town", mergeEdges(edges));
    const ring = ringLayout({ x: 0, y: 0 }, groups);
    expect(ring.pos.size).toBe(4);
    expect(ring.heads.length).toBe(3);
    const P = [...ring.pos.values()];
    for (const p of P) expect(Math.round(Math.hypot(p.x, p.y))).toBe(Math.round(ring.r));
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) expect(Math.hypot(P[i].x - P[j].x, P[i].y - P[j].y)).toBeGreaterThan(30);
    // Many neighbours make a larger ring.
    const many = ringLayout({ x: 0, y: 0 }, [{ out: [], in: ["died_in"], ids: Array.from({ length: 80 }, (_, i) => `p${i}`) }]);
    expect(many.r).toBeGreaterThan(400);
  });

  test("neighbourhood follows steps", () => {
    const pairs = mergeEdges(edges);
    expect([...neighbourhood("county", pairs, 1).keys()].sort()).toEqual(["county", "town"]);
    expect([...neighbourhood("county", pairs, 2).keys()].sort()).toEqual(["anna", "ben", "carl", "county", "town"]);
    expect(neighbourhood("anna", pairs, 1).get("ben")).toBe(1);
  });

  test("labels never overlap; earlier ones win", () => {
    const keep = placeLabels([
      { id: "a", x: 0, y: 0, w: 50, h: 10 },
      { id: "b", x: 40, y: 5, w: 50, h: 10 },
      { id: "c", x: 100, y: 0, w: 50, h: 10 },
      { id: "d", x: 0, y: 11, w: 30, h: 10 },
    ], 20);
    expect([...keep].sort()).toEqual(["a", "c", "d"]);
  });

  test("layout keeps fixed entries in place", () => {
    const fixed = new Map([["c", { x: 0, y: 0 }], ["n", { x: 150, y: 0 }]]);
    const pos = layout(["c", "n", "m"], [["c", "n"], ["n", "m"]], { fixed, gravity: 0, init: new Map([["m", { x: 240, y: 0 }]]) });
    expect(pos.get("c")).toEqual({ x: 0, y: 0 });
    expect(pos.get("n")).toEqual({ x: 150, y: 0 });
    expect(pos.get("m")!.x).toBeGreaterThan(150);
  });
});
