import { expect, test } from "bun:test";
import { blockDef } from "./blocks";
import { findRoom, parsePlanBlock, planDevices, planSVG } from "./blocks/floorplanblock";
import { normalizePlan } from "./floorplan";

test("floor plan sources", () => {
  expect(parsePlanBlock("plan: erdgeschoss\nroom: Küche\ndevices: nein").model).toEqual({ plan: "erdgeschoss", room: "Küche", title: "", devices: false });
  expect(parsePlanBlock("erdgeschoss").model?.plan).toBe("erdgeschoss");
  expect(parsePlanBlock("room: Küche").problems[0].key).toBe("floorplan.err_plan");
  const plan = normalizePlan({
    width: 10000, height: 8000,
    rooms: [{ id: "k", name: "Küche", points: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]] }, { id: "b", name: "Bad", entity: "bad", points: [[4000, 0], [8000, 0], [8000, 4000], [4000, 4000]] }],
    devices: [{ id: "d1", entity: "herd", x: 1000, y: 1000 }, { id: "d2", entity: "waschmaschine", x: 5000, y: 1000 }],
    walls: [{ id: "w", a: [0, 0], b: [8000, 0], thickness: 120 }], openings: [{ id: "o", wall: "w", kind: "window", offset: 2000, width: 1200 }],
  });
  const kitchen = findRoom(plan, "küche")!;
  expect(kitchen.id).toBe("k");
  expect(findRoom(plan, "@bad")!.id).toBe("b");
  expect(planDevices(plan, kitchen).map((d) => d.entity)).toEqual(["herd"]);
  const svg = planSVG(plan, { room: kitchen, project: "haus", interactive: true, label: "Küche" });
  expect(svg).toContain('href="/p/haus/e/herd"');
  expect(svg).not.toContain("waschmaschine");
  // tree and rack moved into the plugins com.phoedox.tree and com.phoedox.rack (ADR-0087).
  expect(blockDef("tree")).toBeUndefined();
  expect(blockDef("rack")).toBeUndefined();
  for (const k of ["floorplan"]) {
    const d = blockDef(k)!;
    const { model } = d.parse(d.example);
    expect(model).toBeTruthy();
    expect(d.svg(model, { width: 400, locale: "de" })).toStartWith("<svg");
  }
});
