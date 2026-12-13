import { expect, test } from "bun:test";
import { colorAt, colorCode, colorStart } from "./color-code";
import { markdownHTML } from "./md";

test("whole colour codes", () => {
  for (const c of ["#bdbdbd", "#FFF", "#ffff", "#11223344", "rgb(12, 34, 56)", "rgba(0 0 0 / 50%)", "hsl(210deg 40% 50%)", "oklch(70% 0.1 250)"]) expect(colorCode(c)).toBe(c);
  for (const c of [" #abc", "#abc ", "#bdbdb", "#ggg", "bdbdbd", "rgb(1,2,3);color:red", "url(x)", "rgb(1,2,3)x", "#fff;"]) expect(colorCode(c)).toBe("");
});

test("colour codes in running text", () => {
  expect(colorAt("#bdbdbd is grey")).toBe("#bdbdbd");
  expect(colorAt("#fff.")).toBe("#fff");
  expect(colorAt("rgb(1, 2, 3) and more")).toBe("rgb(1, 2, 3)");
  expect(colorAt("#123 is a ticket")).toBe(""); // short and only digits: a number
  expect(colorAt("#123456")).toBe("#123456");
  expect(colorAt("#bdbdbdx")).toBe("");
  expect(colorStart("see #fff")).toBe(4);
  expect(colorStart("page#fff")).toBeUndefined();
  expect(colorStart("a&#123;")).toBeUndefined();
});

test("pages show colour codes in text, tables and inline code", () => {
  const html = markdownHTML("Grey #bdbdbd and `rgb(1 2 3)`.\n\n| Name | Colour |\n|---|---|\n| Accent | #F26A1B |\n\nTicket #123, [link](https://x.test/#abcdef), `#fff;`, https://x.test/a#abc", "p");
  expect(html).toContain('<span class="color-code"><span class="color-swatch" style="background:#bdbdbd" aria-hidden="true"></span>#bdbdbd</span>');
  expect(html).toContain('<code class="color-code"><span class="color-swatch" style="background:rgb(1 2 3)" aria-hidden="true"></span>rgb(1 2 3)</code>');
  expect(html).toContain('<td><span class="color-code"><span class="color-swatch" style="background:#F26A1B" aria-hidden="true"></span>#F26A1B</span></td>');
  expect(html).toContain("Ticket #123,");
  expect(html).toContain('href="https://x.test/#abcdef"');
  expect(html).toContain("<code>#fff;</code>");
  expect(html.match(/color-swatch/g)?.length).toBe(3);
});
