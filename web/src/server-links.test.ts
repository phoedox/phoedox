import { expect, test } from "bun:test";
import { isServerPath, markServerLink } from "./server-links";

test("server paths leave the web app", () => {
  for (const p of ["/api/v1/files/01ABC/logo.webp", "/api/v1/projects/x/export", "/mcp", "/status/tok", "/e/home/router", "/pub/site/index.html"]) expect(isServerPath(p)).toBe(true);
  for (const p of ["/p/demo/d/start", "/settings", "/feedback/x", "/apis", "/events"]) expect(isServerPath(p)).toBe(false);
});

const link = (pathname: string, attrs: Record<string, string> = {}, origin = "https://app.example") => ({
  tagName: "A", origin, pathname, target: attrs.target ?? "", attrs,
  hasAttribute(n: string) { return n in this.attrs; },
  getAttribute(n: string) { return this.attrs[n] ?? null; },
  setAttribute(n: string, v: string) { this.attrs[n] = v; if (n === "target") this.target = v; },
});

test("links to files are marked external, app links are not", () => {
  const f = link("/api/v1/files/01ABC/logo.webp");
  expect(markServerLink([{} as EventTarget, f as unknown as EventTarget], "https://app.example")).toBe(true);
  expect(f.attrs.rel).toBe("external");
  const page = link("/p/demo/d/start");
  expect(markServerLink([page as unknown as EventTarget], "https://app.example")).toBe(false);
  expect(page.attrs.rel).toBeUndefined();
  const other = link("/api/v1/x", {}, "https://elsewhere.example");
  expect(markServerLink([other as unknown as EventTarget], "https://app.example")).toBe(false);
  const dl = link("/api/v1/x", { download: "" });
  expect(markServerLink([dl as unknown as EventTarget], "https://app.example")).toBe(false);
});
