import { describe, expect, it } from "vitest";
import {
  parseFinderQuery,
  serializeFinderQuery,
} from "../../src/react-app/state/finderQuery";

describe("finder query", () => {
  it("defaults to now", () => {
    expect(parseFinderQuery(new URLSearchParams())).toEqual({
      mode: "now",
      duration: 30,
      buildings: [],
      types: [],
    });
  });
  it("round trips planning and repeated filters", () => {
    const query = {
      mode: "plan" as const,
      date: "2026-09-08",
      start: "14:30",
      duration: 60,
      buildings: ["The Arc"],
      types: ["tutorial_room"],
    };
    expect(parseFinderQuery(serializeFinderQuery(query))).toEqual(query);
    expect(
      serializeFinderQuery({
        ...query,
        buildings: ["The Arc", "North Spine"],
      }).getAll("building"),
    ).toEqual(["The Arc", "North Spine"]);
  });
  it("uses now for incomplete plans", () => {
    expect(
      parseFinderQuery(new URLSearchParams("mode=plan&date=2026-09-08")).mode,
    ).toBe("now");
  });
  it("preserves invalid values for API rejection instead of broadening results", () => {
    const query = parseFinderQuery(
      new URLSearchParams(
        "mode=plan&date=bad&start=bad&duration=bad&type=unknown&building=",
      ),
    );
    expect(query).toMatchObject({
      mode: "plan",
      date: "bad",
      start: "bad",
      types: ["unknown"],
      buildings: [""],
    });
    expect(Number.isNaN(query.duration)).toBe(true);
    expect(serializeFinderQuery(query).get("duration")).toBe("NaN");
  });
});

it("does not accept ambiguous singleton parameters", () => {
  for (const search of [
    "duration=30&duration=60",
    "mode=now&mode=plan",
    "mode=plan&date=2026-09-08&date=2026-09-09&start=14:30",
  ]) {
    expect(
      Number.isNaN(parseFinderQuery(new URLSearchParams(search)).duration),
    ).toBe(true);
  }
});
