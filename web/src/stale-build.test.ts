import { expect, test } from "bun:test";
import { isStaleBuild } from "./stale-build";

test("recognizes lazy loads of build files that no longer exist", () => {
  expect(isStaleBuild(new TypeError("Failed to fetch dynamically imported module: https://x/assets/mermaid.core-BuHcFF_O.js"))).toBe(true);
  expect(isStaleBuild(new TypeError("error loading dynamically imported module: https://x/assets/a.js"))).toBe(true); // Firefox
  expect(isStaleBuild(new TypeError("Importing a module script failed."))).toBe(true); // Safari
  expect(isStaleBuild(new Error("Parse error on line 3"))).toBe(false);
  expect(isStaleBuild(undefined)).toBe(false);
});
