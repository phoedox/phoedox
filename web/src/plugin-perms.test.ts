import { expect, test } from "bun:test";
import { permKind } from "./plugin-perms";

test("permKind groups permissions by what they allow", () => {
  expect(permKind("graph:read")).toBe("read");
  expect(permKind("docs:read:markdown")).toBe("read");
  expect(permKind("graph:write:room")).toBe("write");
  expect(permKind("graph:link")).toBe("write");
  expect(permKind("notify:send")).toBe("write");
  expect(permKind("net:fetch:api.example.com")).toBe("net");
  expect(permKind("net:fetch:config")).toBe("net");
  expect(permKind("secrets:token")).toBe("net");
  expect(permKind("ai:use")).toBe("net");
});
