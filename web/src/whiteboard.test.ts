import { describe, expect, test } from "bun:test";
import { flowRoute, isCustomColor, swatchCols, backKey, bindingAt, bindTarget, codeLabel, diffBoards, edgePoint, embedKind, frontKey, hitTest, inFrame, linePts, playerURL, removeElement, sorted, wrapText, type WBElement, inBox, groupOf, TEMPLATES, templateEls, slides, toExcalidraw, fromExcalidraw, roundCorners, roundDiamondPath, roundRectPath, alignEls, distributeEls, cloneEls, snapBox, normalizeBoard, type Whiteboard } from "./whiteboard";

const box: WBElement = { id: "a", type: "rect", x: 0, y: 0, w: 100, h: 50 };
const oval: WBElement = { id: "b", type: "ellipse", x: 300, y: 0, w: 100, h: 50 };
const arrow: WBElement = { id: "l", type: "arrow", points: [[0, 0], [0, 0]], start: { element: "a" }, end: { element: "b", fx: 0, fy: 0.5 } };
const els = [box, oval, arrow];
const byId = (id: string) => els.find((e) => e.id === id);

describe("whiteboard geometry", () => {
  test("bound ends: towards the centre stop at the outline, fixed anchors stay", () => {
    const pts = linePts(arrow, byId);
    // End: the left middle of the ellipse, pushed 6 out.
    expect(pts[1]).toEqual([294, 25]);
    // Start: from the box centre towards the end, 8 outside the right edge.
    expect(pts[0][0]).toBeCloseTo(108);
    expect(pts[0][1]).toBeCloseTo(25);
    // Ellipses and diamonds use their own outline.
    expect(edgePoint(oval, 350, 200, 0)).toEqual([350, 50]);
  });

  test("hit test, bind targets and anchors", () => {
    expect(hitTest(els, 50, 25, 4, byId)?.id).toBe("a");
    expect(hitTest(els, 200, 25, 4, byId)?.id).toBe("l");
    expect(hitTest(els, 200, 200, 4, byId)).toBeUndefined();
    expect(bindTarget(els, 350, 25, 4)?.id).toBe("b");
    expect(bindTarget(els, 350, 25, 4, "b")).toBeUndefined();
    // Near the outline: a fixed point snapped to that side; inside: the centre.
    expect(bindingAt(box, 98, 20, 6)).toEqual({ element: "a", fx: 1, fy: 0.4 });
    expect(bindingAt(box, 50, 25, 6)).toEqual({ element: "a" });
  });

  test("deleting a shape unbinds arrows at their last position", () => {
    const rest = removeElement(els, "b");
    const a = rest.find((e) => e.id === "l")!;
    expect(a.end).toBeUndefined();
    expect(a.points![1]).toEqual([294, 25]);
    expect(a.start).toEqual({ element: "a" });
  });

  test("order keys: in front, behind, stable sort", () => {
    const k1 = frontKey([], 1_700_000_000_000), k2 = frontKey([{ id: "x", type: "rect", order: k1 }], 1_700_000_000_000);
    expect(k2 > k1).toBe(true);
    expect(backKey([{ id: "x", type: "rect", order: k1 }]) < k1).toBe(true);
    expect(sorted([{ id: "b", type: "rect", order: "2" }, { id: "a", type: "rect", order: "1" }, { id: "c", type: "rect" }]).map((e) => e.id)).toEqual(["c", "a", "b"]);
    expect(frontKey([])).toMatch(/^[0-9a-z]{1,40}$/);
  });

  test("frames: members by box or by frame id", () => {
    const f: WBElement = { id: "f", type: "frame", x: -10, y: -10, w: 130, h: 80 };
    expect(inFrame([f, ...els, { id: "z", type: "rect", x: 900, y: 0, w: 10, h: 10, frame: "f" }], f, byId).map((e) => e.id)).toEqual(["a", "z"]);
  });

  test("embeds: kinds, players, code labels", () => {
    expect(embedKind("https://youtu.be/dQw4w9WgXcQ")).toBe("video");
    expect(embedKind("https://github.com/o/r/pull/4")).toBe("code");
    expect(embedKind("https://example.org")).toBe("link");
    expect(playerURL("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(playerURL("https://vimeo.com/123456")).toBe("https://player.vimeo.com/video/123456?dnt=1");
    expect(playerURL("https://example.org/watch?v=1")).toBe("");
    expect(codeLabel("https://git.example.org/family/infra/pulls/42")).toBe("family/infra #42");
  });

  test("text wrapping and board diffs", () => {
    expect(wrapText("one two three four", 80, 20)).toEqual(["one two", "three", "four"]);
    expect(wrapText("a\nb", 500, 20)).toEqual(["a", "b"]);
    const d = diffBoards({ elements: [box, oval] }, { elements: [{ ...box, text: "x" }, arrow], background: "dots" });
    expect(d.set.map((e) => e.id)).toEqual(["a", "l"]);
    expect(d.del).toEqual(["b"]);
    expect(d.bg).toBe(true);
  });
});

describe("whiteboard selection", () => {
  const els = (): WBElement[] => [
    { id: "a", type: "rect", x: 0, y: 0, w: 100, h: 50 },
    { id: "b", type: "rect", x: 300, y: 40, w: 60, h: 60, groups: ["g1"] },
    { id: "c", type: "rect", x: 140, y: 200, w: 40, h: 20, groups: ["g1"] },
    { id: "l", type: "arrow", points: [[0, 0], [10, 10]], start: { element: "a" }, end: { element: "z" } },
  ];
  const by = (list: WBElement[]) => (id: string) => list.find((e) => e.id === id);

  test("box selection takes whole elements only", () => {
    const l = els();
    expect(inBox(l, { x: -5, y: -5, w: 200, h: 100 }, by(l)).map((e) => e.id)).toEqual(["a"]);
  });
  test("groups select together", () => {
    const l = els();
    expect(groupOf(l, l[1]).map((e) => e.id)).toEqual(["b", "c"]);
    expect(groupOf(l, l[0]).map((e) => e.id)).toEqual(["a"]);
  });
  test("align and distribute", () => {
    const l = els().slice(0, 3);
    alignEls(l, "left", by(l));
    expect(l.map((e) => e.x)).toEqual([0, 0, 0]);
    alignEls(l, "vcenter", by(l));
    expect(l.map((e) => (e.y ?? 0) + (e.h ?? 0) / 2)).toEqual([110, 110, 110]);
    const d: WBElement[] = [{ id: "1", type: "rect", x: 0, y: 0, w: 10, h: 10 }, { id: "2", type: "rect", x: 15, y: 0, w: 10, h: 10 }, { id: "3", type: "rect", x: 100, y: 0, w: 10, h: 10 }];
    distributeEls(d, "x", by(d));
    expect(d.map((e) => e.x)).toEqual([0, 50, 100]);
  });
  test("copies get new ids and keep inner bindings", () => {
    const l = els();
    const c = cloneEls([l[0], l[1], l[2], l[3]], 24);
    expect(c.every((e, i) => e.id !== l[i].id)).toBe(true);
    expect(c[0].x).toBe(24);
    expect(c[3].start?.element).toBe(c[0].id);
    expect(c[3].end).toBeUndefined();
    expect(c[1].groups?.[0]).toBe(c[2].groups?.[0]);
    expect(c[1].groups?.[0]).not.toBe("g1");
  });
  test("snap to grid", () => {
    const e: WBElement = { id: "s", type: "rect", x: 13, y: 7, w: 101, h: 5 };
    snapBox(e);
    expect([e.x, e.y, e.w, e.h]).toEqual([12, 12, 96, 12]);
  });
});

describe("whiteboard templates and Excalidraw", () => {
  test("every template has elements with bound arrows inside", () => {
    for (const k of TEMPLATES) {
      const els = templateEls(k, {});
      expect(els.length).toBeGreaterThan(2);
      const ids = new Set(els.map((e) => e.id));
      for (const e of els) {
        if (e.start) expect(ids.has(e.start.element)).toBe(true);
        if (e.end) expect(ids.has(e.end.element)).toBe(true);
      }
    }
  });
  test("slides are frames in reading order", () => {
    const f = (id: string, x: number, y: number): WBElement => ({ id, type: "frame", x, y, w: 100, h: 100 });
    expect(slides([f("c", 0, 500), f("b", 400, 10), f("a", 0, 0), { id: "r", type: "rect" }]).map((e) => e.id)).toEqual(["a", "b", "c"]);
  });
  test("round trip through .excalidraw keeps shapes, labels, arrows and colours", () => {
    const board = { elements: [
      { id: "a", type: "rect", x: 0, y: 0, w: 100, h: 50, text: "Router", fill: "blue", stroke: "red", order: "a0" },
      { id: "b", type: "ellipse", x: 300, y: 0, w: 100, h: 50, order: "a1" },
      { id: "l", type: "arrow", points: [[0, 0], [0, 0]], start: { element: "a" }, end: { element: "b" }, order: "a2" },
      { id: "t", type: "text", x: 0, y: 200, w: 100, h: 30, text: "Note", order: "a3" },
      { id: "p", type: "pen", points: [[0, 0], [5, 5], [9, 2]], order: "a4" },
    ] as WBElement[] };
    const file = JSON.parse(toExcalidraw(board));
    expect(file.type).toBe("excalidraw");
    expect(file.elements.find((x: any) => x.containerId === "a").text).toBe("Router");
    const back = fromExcalidraw(JSON.stringify(file));
    const rect = back.find((e) => e.type === "rect")!;
    expect([rect.text, rect.fill, rect.stroke]).toEqual(["Router", "blue", "red"]);
    const arrow = back.find((e) => e.type === "arrow")!;
    expect(arrow.start?.element).toBe(rect.id);
    expect(back.filter((e) => e.type === "text").map((e) => e.text)).toEqual(["Note"]);
    expect(back.find((e) => e.type === "pen")?.points?.length).toBe(3);
    expect(() => fromExcalidraw("{}")).toThrow();
  });

  test("rounded corners: outlines match the server and survive .excalidraw", () => {
    // Same outline as core.WBRoundRectPath (whiteboard_shapes_test.go).
    expect(roundRectPath(0, 0, 200, 100)).toBe("M25 0H175A25 25 0 0 1 200 25V75A25 25 0 0 1 175 100H25A25 25 0 0 1 0 75V25A25 25 0 0 1 25 0Z");
    const d = roundDiamondPath(0, 0, 200, 100);
    for (const corner of ["Q100 0 ", "Q200 50 ", "Q100 100 ", "Q0 50 "]) expect(d).toContain(corner);
    const board = { elements: [
      { id: "r", type: "rect", x: 0, y: 0, w: 100, h: 50, corners: "round", order: "a0" },
      { id: "d", type: "diamond", x: 200, y: 0, w: 100, h: 50, round: true, order: "a1" },
      { id: "l", type: "line", points: [[0, 100], [50, 150], [100, 100]], round: true, order: "a2" },
    ] as WBElement[] };
    const file = JSON.parse(toExcalidraw(board));
    expect(file.elements.map((x: any) => x.roundness?.type ?? null)).toEqual([3, null, 2]);
    const back = fromExcalidraw(JSON.stringify(file));
    // round on a shape (older boards) does not round its corners.
    expect(back.map((e) => !!(e.round || e.corners === "round"))).toEqual([true, false, true]);
    expect(roundCorners({ id: "x", type: "rect", round: true } as WBElement)).toBe(false);
  });
});

test("prototypes: diff, normalize and screens hit by their label", () => {
  const a: Whiteboard = { elements: [], prototypes: [{ id: "p", name: "Shop" }] };
  const b: Whiteboard = { elements: [], prototypes: [{ id: "p", name: "Shop 2" }, { id: "q", name: "New" }] };
  const d = diffBoards(a, b);
  expect(d.protos.map((p) => p.id)).toEqual(["p", "q"]);
  expect(diffBoards(b, a).delProtos).toEqual(["q"]);
  expect(normalizeBoard({ elements: [], prototypes: [{ id: "p", name: "x" }] }).prototypes).toEqual([{ id: "p", name: "x" }]);
  const screen = { id: "s", type: "frame" as const, x: 0, y: 0, w: 390, h: 844, screen: { proto: "p" } };
  const frame = { id: "f", type: "frame" as const, x: 500, y: 0, w: 200, h: 200 };
  const byId = (id: string) => [screen, frame].find((e) => e.id === id);
  expect(hitTest([screen, frame], 100, -12, 4, byId)?.id).toBe("s"); // the label above a screen
  expect(hitTest([screen, frame], 100, 12, 4, byId)).toBeUndefined(); // inside: what is on it, not the screen
  expect(hitTest([screen, frame], 600, 12, 4, byId)?.id).toBe("f"); // plain frames by their title strip
});

test("flow arrows run through the gaps, never across a screen", () => {
  const s1 = { x: 0, y: 0, w: 390, h: 844 }, s2 = { x: 510, y: 0, w: 390, h: 844 }, s3 = { x: 1020, y: 0, w: 390, h: 844 };
  const seen = new Map<string, number>();
  const next = (k: string) => { const n = seen.get(k) ?? 0; seen.set(k, n + 1); return n; }, lanes = { above: 0, below: 0 };
  const btn = { x: 16, y: 700, w: 358, h: 48 };
  // Neighbour to the right: through the gap, into its left side.
  const r1 = flowRoute(btn, s1, s2, [s3], next, lanes, "s2").pts;
  expect(r1[0]).toEqual([374, 724]);
  expect(r1[1][0]).toBe(450);
  expect(r1[r1.length - 1][0]).toBe(510);
  // Two screens further: over a lane above the row.
  const r2 = flowRoute(btn, s1, s3, [s2], next, lanes, "s3").pts;
  expect(Math.min(...r2.map((p) => p[1]))).toBeLessThan(0);
  expect(r2[r2.length - 1][0]).toBe(1020);
  // Back to the left past a screen: under the row, into its right side.
  const back = { x: 1036, y: 40, w: 60, h: 20 };
  const r3 = flowRoute(back, s3, s1, [s2], next, lanes, "s1").pts;
  expect(Math.max(...r3.map((p) => p[1]))).toBeGreaterThan(844);
  expect(r3[r3.length - 1][0]).toBe(390);
  // A sheet under its screen: straight down into its top.
  const sheet = { x: 525, y: 944, w: 360, h: 360 };
  const r4 = flowRoute({ x: 526, y: 700, w: 358, h: 48 }, s2, sheet, [], next, lanes, "sheet").pts;
  expect(r4[r4.length - 1][1]).toBe(944);
});

describe("whiteboard colours", () => {
  test("custom colours are #rrggbb", () => {
    expect(isCustomColor("#1a2B3c")).toBe(true);
    expect(isCustomColor("blue")).toBe(false);
    expect(isCustomColor("#abc")).toBe(false);
    expect(isCustomColor("#1a2b3c;x")).toBe(false);
    expect(isCustomColor(undefined)).toBe(false);
  });

  test("swatches fill one row or two full rows", () => {
    expect(swatchCols(9, 9)).toBe(9);
    expect(swatchCols(10, 9)).toBe(5);
    expect(swatchCols(8, 7)).toBe(4);
    expect(swatchCols(8, 8)).toBe(8);
    expect(swatchCols(11, 9)).toBe(6); // odd and too many: no full rows possible
  });

  test("Excalidraw keeps custom colours", () => {
    const ex = toExcalidraw({ elements: [{ id: "a", type: "rect", x: 0, y: 0, w: 10, h: 10, stroke: "#123456", fill: "#abcdef" }] } as Whiteboard);
    const el = (JSON.parse(ex).elements as { strokeColor: string; backgroundColor: string }[])[0];
    expect(el.strokeColor).toBe("#123456");
    expect(el.backgroundColor).toBe("#abcdef");
  });
});
