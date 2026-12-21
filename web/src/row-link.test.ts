import { expect, test } from "bun:test";
import { opensRow } from "./row-link";

const el = (tagName: string) => ({ tagName }) as unknown as EventTarget;
const plain = { button: 0, defaultPrevented: false };

test("a plain click on a row cell opens the row", () => {
  expect(opensRow(plain, [el("TD"), el("TR"), el("TBODY")], "")).toBe(true);
});

test("clicks on links, buttons and fields are left to them", () => {
  for (const t of ["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "LABEL"]) expect(opensRow(plain, [el("SPAN"), el(t), el("TD")], "")).toBe(false);
});

test("other buttons, handled clicks and text selection do not open the row", () => {
  expect(opensRow({ button: 1, defaultPrevented: false }, [el("TD")], "")).toBe(false);
  expect(opensRow({ button: 0, defaultPrevented: true }, [el("TD")], "")).toBe(false);
  expect(opensRow(plain, [el("TD")], "ADR-0005")).toBe(false);
});
