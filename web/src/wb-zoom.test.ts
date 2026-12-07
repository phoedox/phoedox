import { expect, test } from "bun:test";
import { ZOOM_STEP, wheelZoomFactor } from "./wb-zoom";

test("a mouse-wheel notch zooms one step", () => {
  expect(wheelZoomFactor(-100)).toBeCloseTo(ZOOM_STEP);
  expect(wheelZoomFactor(100)).toBeCloseTo(1 / ZOOM_STEP);
  expect(wheelZoomFactor(-3, 1)).toBeCloseTo(ZOOM_STEP); // lines
  expect(wheelZoomFactor(1, 2)).toBeCloseTo(1 / ZOOM_STEP); // pages
});

test("pinch gestures with small deltas stay smooth", () => {
  expect(wheelZoomFactor(-4)).toBeCloseTo(Math.exp(0.04));
  expect(wheelZoomFactor(2)).toBeCloseTo(Math.exp(-0.02));
  expect(wheelZoomFactor(0)).toBe(1);
});
