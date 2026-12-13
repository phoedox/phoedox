import { beforeEach, expect, test } from "bun:test";

const calls: string[] = [];
(globalThis as any).fetch = async (url: string) => {
  calls.push(url);
  const id = url.includes("/draft") ? "draft" : "d1";
  return new Response(JSON.stringify({ id, type: "markdown", role: "editor" }), { status: 200 });
};

const { cachedGet, docPath, forgetPrefetched, pageLink, prefetchPage, TTL } = await import("./prefetch-cache");
const editor = (d: { role?: string }) => d.role === "editor";

beforeEach(() => {
  calls.length = 0;
  forgetPrefetched();
});

test("page links of the current project only", () => {
  const o = "https://x.test";
  expect(pageLink("/p/home/d/01ABC", o, "home")).toEqual({ project: "home", ref: "01ABC" });
  expect(pageLink("https://x.test/p/home/d/net?x=1", o, "home")).toEqual({ project: "home", ref: "net" });
  expect(pageLink("/p/home/d/01ABC/edit", o, "home")).toBeNull();
  expect(pageLink("/p/other/d/01ABC", o, "home")).toBeNull();
  expect(pageLink("https://y.test/p/home/d/01ABC", o, "home")).toBeNull();
  expect(pageLink("/p/home/d/01ABC", o, undefined)).toBeNull();
});

test("a prefetched page and its draft are used once", async () => {
  prefetchPage("home", "net", "", editor);
  prefetchPage("home", "net", "", editor); // already loading
  await new Promise((r) => setTimeout(r, 0));
  expect(calls).toEqual(["/api/v1/projects/home/documents/net", "/api/v1/projects/home/documents/d1/draft"]);
  const doc = await cachedGet<{ id: string }>(docPath("home", "net", ""));
  const draft = await cachedGet<{ id: string }>("/projects/home/documents/d1/draft");
  expect([doc.id, draft.id]).toEqual(["d1", "draft"]);
  expect(calls.length).toBe(2);
  await cachedGet(docPath("home", "net", "")); // the copy was used: load again
  expect(calls.length).toBe(3);
});

test("old copies are not used", async () => {
  const t0 = Date.now() - TTL - 1;
  prefetchPage("home", "net", "de", editor, t0);
  await new Promise((r) => setTimeout(r, 0));
  calls.length = 0;
  await cachedGet(docPath("home", "net", "de"));
  expect(calls).toEqual(["/api/v1/projects/home/documents/net?lang=de"]);
});

test("a missing draft is kept, a server failure is not", async () => {
  const real = (globalThis as any).fetch;
  (globalThis as any).fetch = async (url: string) => {
    calls.push(url);
    if (url.includes("/draft")) return new Response("{}", { status: 404 });
    if (url.includes("/broken")) return new Response("{}", { status: 502 });
    return new Response(JSON.stringify({ id: "d2", type: "markdown", role: "editor" }), { status: 200 });
  };
  try {
    prefetchPage("home", "plain", "", editor);
    prefetchPage("home", "broken", "", editor);
    await new Promise((r) => setTimeout(r, 0));
    calls.length = 0;
    await cachedGet(docPath("home", "plain", ""));
    await expect(cachedGet("/projects/home/documents/d2/draft")).rejects.toHaveProperty("status", 404);
    expect(calls).toEqual([]);
    await expect(cachedGet(docPath("home", "broken", ""))).rejects.toHaveProperty("status", 502);
    expect(calls).toEqual(["/api/v1/projects/home/documents/broken"]);
  } finally {
    (globalThis as any).fetch = real;
  }
});
