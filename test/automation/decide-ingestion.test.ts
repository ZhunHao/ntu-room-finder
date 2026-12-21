// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  decideIngestion,
  readState,
  singaporeToday,
} from "../../scripts/decide-ingestion.mjs";

const sem2 = { discovered: "2026;2", firstTeachingDay: "2027-01-11" };
const sem1Active = { active: "2026;1", activeLastDay: "2026-12-04" };

describe("ingestion decision", () => {
  it("stages a newly published semester while the current one is still running", () => {
    expect(
      decideIngestion({
        ...sem2,
        ...sem1Active,
        today: "2026-11-20",
        weekday: 5,
      }),
    ).toMatchObject({
      runFull: true,
      activate: false,
      reason: "stage-next-semester",
    });
  });

  it("stages the next semester only once", () => {
    expect(
      decideIngestion({
        ...sem2,
        ...sem1Active,
        staged: ["2026;2"],
        today: "2026-11-23",
        weekday: 1,
      }),
    ).toMatchObject({
      runFull: false,
      activate: false,
      reason: "next-semester-staged",
    });
  });

  it("activates the next semester as soon as the current calendar has ended", () => {
    expect(
      decideIngestion({
        ...sem2,
        ...sem1Active,
        today: "2026-12-21",
        weekday: 1,
      }),
    ).toMatchObject({
      runFull: true,
      activate: true,
      reason: "previous-semester-ended",
    });
  });

  it("activates on the first teaching day even if the old calendar runs on", () => {
    expect(
      decideIngestion({
        ...sem2,
        active: "2026;1",
        activeLastDay: "2027-02-01",
        today: "2027-01-11",
        weekday: 1,
      }),
    ).toMatchObject({
      runFull: true,
      activate: true,
      reason: "teaching-start",
    });
  });

  it("refreshes the live semester on Mondays during term only", () => {
    const live = { ...sem2, active: "2026;2", activeLastDay: "2027-05-07" };
    expect(
      decideIngestion({ ...live, today: "2027-02-15", weekday: 1 }),
    ).toMatchObject({
      runFull: true,
      activate: true,
      reason: "weekly-refresh",
    });
    expect(
      decideIngestion({ ...live, today: "2027-02-16", weekday: 2 }),
    ).toMatchObject({
      runFull: false,
      reason: "unchanged",
    });
    expect(
      decideIngestion({ ...live, today: "2027-06-07", weekday: 1 }),
    ).toMatchObject({
      runFull: false,
      reason: "unchanged",
    });
  });

  it("bootstraps an empty database and ignores Special Term", () => {
    expect(decideIngestion({ ...sem2, today: "2026-12-21" })).toMatchObject({
      runFull: true,
      activate: true,
      reason: "bootstrap",
    });
    expect(
      decideIngestion({
        discovered: "2026;S",
        firstTeachingDay: "2027-05-10",
        today: "2027-05-10",
      }),
    ).toMatchObject({ runFull: false, reason: "special-term" });
  });

  it("honours manual candidate-only and forced runs", () => {
    const live = {
      ...sem2,
      active: "2026;2",
      activeLastDay: "2027-05-07",
      today: "2027-02-16",
    };
    expect(decideIngestion({ ...live, candidateOnly: true })).toMatchObject({
      runFull: true,
      activate: false,
      reason: "manual-candidate",
    });
    expect(decideIngestion({ ...live, forced: true })).toMatchObject({
      runFull: true,
      activate: true,
      reason: "manual",
    });
  });

  it("rejects malformed discovery", () => {
    expect(() =>
      decideIngestion({
        discovered: "2026",
        firstTeachingDay: "x",
        today: "y",
      }),
    ).toThrow();
  });
});

describe("state and clock helpers", () => {
  it("reads the D1 state row", () => {
    expect(
      readState([
        {
          results: [
            {
              active_acadsem: "2026;1",
              active_last_day: "2026-12-04",
              staged_acadsems: "2026;2",
            },
          ],
        },
      ]),
    ).toEqual({
      active: "2026;1",
      activeLastDay: "2026-12-04",
      staged: ["2026;2"],
    });
    expect(() => readState([{ results: [] }])).toThrow();
  });

  it("uses the Singapore calendar date", () => {
    expect(singaporeToday(new Date("2026-12-20T17:30:00Z"))).toEqual({
      today: "2026-12-21",
      weekday: 1,
    });
  });
});
