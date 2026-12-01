import { describe, expect, test } from "bun:test";
import { pictureName } from "./snapshot";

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
