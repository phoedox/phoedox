import { expect, test } from "bun:test";
import { blockDef } from "./blocks";

test("graph blocks moved into plugins", () => {
  // floorplan, tree and rack are drawn by com.phoedox.floorplan, .tree and .rack (ADR-0087).
  for (const k of ["floorplan", "tree", "rack"]) expect(blockDef(k)).toBeUndefined();
});
