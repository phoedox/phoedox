import { describe, expect, test } from "bun:test";
import { canvasScale, isControl, pictureName } from "./snapshot";

const el = (localName: string, kind?: string) => ({ localName, dataset: kind ? { kind } : {} }) as unknown as Element;

describe("pictureName", () => {
  test("page slug and block kind", () => {
    expect(pictureName("plan-and-decide", el("phx-plugin-block", "gantt"), "png")).toBe("plan-and-decide-gantt.png");
    expect(pictureName("Bilder", el("phx-mermaid"), "svg")).toBe("bilder-mermaid.svg");
    expect(pictureName("x", el("phx-query-block"), "webp")).toBe("x-query.webp");
  });
  test("jpeg uses .jpg and empty names fall back", () => {
    expect(pictureName("", el("table"), "jpeg")).toBe("table.jpg");
    expect(pictureName("", el("---"), "png")).toBe("block.png");
  });
});

describe("isControl", () => {
  const node = (localName: string, cls: string[] = [], attrs: Record<string, string> = {}) =>
    ({ localName, classList: { contains: (c: string) => cls.includes(c) }, getAttribute: (a: string) => attrs[a] ?? null }) as unknown as Element;
  test("action buttons, toolbars and marked parts are left out", () => {
    expect(isControl(node("button", ["ghost"]))).toBe(true);
    expect(isControl(node("div", [], { role: "toolbar" }))).toBe(true);
    expect(isControl(node("div", [], { "data-export": "skip" }))).toBe(true);
    expect(isControl(node("span", ["phx-no-export"]))).toBe(true);
  });
  test("content stays, also buttons that are the content", () => {
    expect(isControl(node("button", ["opt"]))).toBe(false);
    expect(isControl(node("div", ["foot"]))).toBe(false);
  });
});

describe("canvasScale", () => {
  test("keeps the asked ratio for normal blocks", () => {
    expect(canvasScale(800, 400, 2)).toBe(2);
    expect(canvasScale(800, 400, 9)).toBe(4);
    expect(canvasScale(800, 400, 0.5)).toBe(1);
  });
  test("lowers it so the canvas stays drawable", () => {
    const s = canvasScale(1700, 9000, 3);
    expect(1700 * s * 9000 * s).toBeLessThanOrEqual(16_777_216 + 1);
    expect(9000 * s).toBeLessThanOrEqual(16384);
    expect(canvasScale(40000, 100, 2) * 40000).toBeLessThanOrEqual(16384);
  });
});
