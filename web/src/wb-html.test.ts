import { expect, test } from "bun:test";
import { screenPictureName, screenRuns } from "./wb-html";

// internal/core/screen_pictures_test.go pins the same names.
test("picture names match the server", async () => {
  expect(await screenPictureName("screen-Home", "<p>Hi</p>", 390.5, 844, true)).toBe("screen-2ff2268a-f1937f08727c1567-dark.png");
  const scripted = "<div id=a></div><script>a.textContent='Hi'</script>";
  expect(screenRuns(scripted)).toBe(true);
  expect(screenRuns("<p>Hi</p>")).toBe(false);
  expect(await screenPictureName("screen-Home", scripted, 390.5, 844, false)).toBe("screen-2ff2268a-8aabe148f0db404e-light.png");
});
