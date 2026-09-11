import { expect, it } from "vitest";
import { localFinderPath } from "../../src/react-app/components/ResultCard";
import { validFinderQuery } from "../../src/react-app/components/PlannerForm";
it.each([
  "https://evil.test",
  "//evil.test",
  "/\\evil.test",
  "/?x=%5Cevil",
  "/%2f%2fevil",
  "/rooms",
  "/%",
  "/?x=%0a",
])("rejects unsafe or non-finder return path %s", (path) =>
  expect(localFinderPath(path)).toBe("/"),
);
it("preserves an exact local finder URL", () =>
  expect(localFinderPath("/?mode=plan&building=The+Arc")).toBe(
    "/?mode=plan&building=The+Arc",
  ));
it.each([
  ["2026-02-30", "12:00", 30],
  ["2026-09-12", "12:05", 30],
  ["2026-09-12", "23:50", 20],
  ["2026-09-12", "12:00", 0],
  ["2026-09-12", "12:00", 15],
])("rejects invalid planned intervals", (date, start, duration) =>
  expect(
    validFinderQuery({
      mode: "plan",
      date: date as string,
      start: start as string,
      duration: duration as number,
      buildings: [],
      types: [],
    }),
  ).toBe(false),
);
