import { describe, expect, test } from "bun:test";
import { diffLines, duration } from "./components/runs";

describe("runs", () => {
  test("duration", () => {
    expect(duration(12)).toBe("12 s");
    expect(duration(185)).toBe("3 min 5 s");
    expect(duration(3840)).toBe("1 h 4 min");
  });
  test("diff lines", () => {
    const l = diffLines("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same");
    expect(l.map((x) => x.kind)).toEqual(["ctx", "ctx", "hunk", "del", "add", "ctx"]);
  });
});
