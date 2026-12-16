import { describe, expect, test } from "bun:test";
import { accessUntil, dayAfter, isEmail, splitEmails } from "./members";

describe("splitEmails", () => {
  test("commas, semicolons, spaces and new lines", () => {
    expect(splitEmails("a@x.org, b@y.org;c@z.org\nd@w.org")).toEqual(["a@x.org", "b@y.org", "c@z.org", "d@w.org"]);
  });
  test("pasted address lists keep only the addresses", () => {
    expect(splitEmails("Anna Muster <anna@example.org>, Ben <ben@example.org>")).toEqual(["anna@example.org", "ben@example.org"]);
  });
  test("a single word stays so it can be marked", () => {
    expect(splitEmails("anna")).toEqual(["anna"]);
    expect(splitEmails("  ")).toEqual([]);
  });
});

test("isEmail", () => {
  expect(isEmail("a@x.org")).toBe(true);
  expect(isEmail("ben@example")).toBe(false);
  expect(isEmail("anna")).toBe(false);
});

describe("access", () => {
  const today = new Date(2026, 11, 30, 9);
  test("presets count days from today, across the year", () => {
    expect(dayAfter(1, today)).toBe("2026-12-31");
    expect(accessUntil("7", "", today)).toBe("2027-01-06");
    expect(accessUntil("30", "", today)).toBe("2027-01-29");
  });
  test("permanent and picked dates", () => {
    expect(accessUntil("", "2027-02-01", today)).toBe("");
    expect(accessUntil("date", "2027-02-01", today)).toBe("2027-02-01");
  });
});
