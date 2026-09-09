import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveSingaporeNow } from "../../src/worker/routes/venues-available";

const datasetIds = new Set<string>();

async function seedDataset(
  datasetId: string,
  state: "active" | "candidate" = "active",
) {
  datasetIds.add(datasetId);
  await env.DB.prepare(
    `INSERT INTO dataset_versions (
      dataset_id, acadsem, state, source_timestamp, content_sha256,
      manifest_json, created_at, activated_at
    ) VALUES (?, '2026;1', ?, '2026-09-08T10:00:00Z', ?, '{}',
      '2026-09-08T10:00:00Z', ?)`,
  )
    .bind(
      datasetId,
      state,
      `availability-sha-${datasetId}`,
      state === "active" ? "2026-09-08T10:00:00Z" : null,
    )
    .run();
  if (state === "active") {
    await env.DB.prepare(
      "UPDATE app_state SET value = ? WHERE key = 'active_dataset_id'",
    )
      .bind(datasetId)
      .run();
  }
}

async function seedCalendarDay(
  datasetId: string,
  date: string,
  coverageStatus: "supported" | "unsupported",
) {
  await env.DB.prepare(
    `INSERT INTO calendar_days (
      dataset_id, date, weekday, teaching_week, period_type, coverage_status
    ) VALUES (?, ?, 'TUE', ?, ?, ?)`,
  )
    .bind(
      datasetId,
      date,
      coverageStatus === "supported" ? 2 : null,
      coverageStatus === "supported" ? "teaching" : "holiday",
      coverageStatus,
    )
    .run();
}

async function seedVenue(
  datasetId: string,
  venueId = "poi_1",
  title = "Tutorial Room 1",
  buildingName = "North Spine",
  venueType:
    "tutorial_room" | "seminar_room" | "lecture_theatre" = "tutorial_room",
  timetableCode = "TR+1",
) {
  await env.DB.prepare(
    `INSERT INTO venues (
      dataset_id, venue_id, title, building_name, floor_name, lat, lng,
      venue_type, source_type_names, review_status
    ) VALUES (?, ?, ?, ?, '1', 1.34, 103.68, ?, '[]', 'reviewed')`,
  )
    .bind(datasetId, venueId, title, buildingName, venueType)
    .run();
  await env.DB.prepare(
    `INSERT INTO venue_aliases (
      dataset_id, timetable_code, venue_id, match_method, confirmation_note
    ) VALUES (?, ?, ?, 'exact', 'fixture')`,
  )
    .bind(datasetId, timetableCode, venueId)
    .run();
}

async function seedAlias(datasetId: string, venueId: string, code: string) {
  await env.DB.prepare(
    `INSERT INTO venue_aliases (
      dataset_id, timetable_code, venue_id, match_method, confirmation_note
    ) VALUES (?, ?, ?, 'exact', 'fixture')`,
  )
    .bind(datasetId, code, venueId)
    .run();
}

async function seedBlock(
  datasetId: string,
  venueId: string,
  fingerprint: string,
  start: number,
  end: number,
  weekMask = 2,
) {
  await env.DB.prepare(
    `INSERT INTO occupancy_blocks (
      dataset_id, fingerprint, venue_id, day, start_minute, end_minute, week_mask
    ) VALUES (?, ?, ?, 'TUE', ?, ?, ?)`,
  )
    .bind(datasetId, fingerprint, venueId, start, end, weekMask)
    .run();
}

async function seedCorruptBlock(
  datasetId: string,
  fingerprint: string,
  day: string,
  start: string | number,
  end: string | number,
  weekMask: string | number,
) {
  await env.DB.prepare("PRAGMA ignore_check_constraints = ON").run();
  try {
    await env.DB.prepare(
      `INSERT INTO occupancy_blocks (
        dataset_id, fingerprint, venue_id, day, start_minute, end_minute, week_mask
      ) VALUES (?, ?, 'poi_1', ?, ?, ?, ?)`,
    )
      .bind(datasetId, fingerprint, day, start, end, weekMask)
      .run();
  } finally {
    await env.DB.prepare("PRAGMA ignore_check_constraints = OFF").run();
  }
}

afterEach(async () => {
  vi.useRealTimers();
  await env.DB.prepare(
    "UPDATE app_state SET value = NULL WHERE key = 'active_dataset_id'",
  ).run();
  for (const datasetId of datasetIds) {
    await env.DB.prepare("DELETE FROM dataset_versions WHERE dataset_id = ?")
      .bind(datasetId)
      .run();
  }
  datasetIds.clear();
});

describe("GET /api/venues/available", () => {
  it("resolves Now mode to the exact Asia/Singapore minute without rounding", () => {
    expect(resolveSingaporeNow(new Date("2026-09-08T04:23:59.900Z"))).toEqual({
      date: "2026-09-08",
      start: "12:23",
      startMinute: 743,
    });
  });

  it.each([
    ["2026-09-08T15:30:00.000Z", "", "23:30", 30, ["poi_1"]],
    ["2026-09-08T15:31:00.000Z", "", "23:31", 30, []],
    ["2026-09-08T15:51:00.000Z", "?duration=10", "23:51", 10, []],
  ])(
    "handles the Now interval at Singapore time %s without a false 400",
    async (
      instant,
      query,
      expectedStart,
      expectedDuration,
      expectedVenueIds,
    ) => {
      const datasetId = `availability-late-now-${instant.slice(14, 16)}`;
      await seedDataset(datasetId);
      await seedCalendarDay(datasetId, "2026-09-08", "supported");
      await seedVenue(datasetId);
      vi.useFakeTimers();
      vi.setSystemTime(new Date(instant));

      const response = await SELF.fetch(
        `http://local.test/api/venues/available${query}`,
      );

      expect(response.status).toBe(200);
      const body = await response.json<{
        meta: { datasetId: string };
        date: string;
        start: string;
        duration: number;
        coverageStatus: string;
        venues: Array<{ venueId: string }>;
      }>();
      expect(body).toMatchObject({
        meta: { datasetId },
        date: "2026-09-08",
        start: expectedStart,
        duration: expectedDuration,
        coverageStatus: "supported",
      });
      expect(body.venues.map((venue) => venue.venueId)).toEqual(
        expectedVenueIds,
      );
    },
  );

  it("treats a class ending at the requested start as non-overlapping", async () => {
    const datasetId = "availability-boundary";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08", "supported");
    await seedVenue(datasetId);
    await env.DB.prepare(
      `INSERT INTO occupancy_blocks (
        dataset_id, fingerprint, venue_id, day, start_minute, end_minute, week_mask
      ) VALUES (?, 'earlier-class', 'poi_1', 'TUE', 700, 740, 2)`,
    )
      .bind(datasetId)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-08&start=12:20&duration=30",
    );

    expect(response.status).toBe(200);
    const body = await response.json<{
      coverageStatus: string;
      venues: Array<{ venueId: string }>;
    }>();
    expect(body.coverageStatus).toBe("supported");
    expect(body.venues.map((venue) => venue.venueId)).toContain("poi_1");
  });

  it("returns no venues for an explicitly unsupported date", async () => {
    const datasetId = "availability-unsupported";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-20", "unsupported");
    await seedVenue(datasetId);

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-20&start=12:20",
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      coverageStatus: "unsupported",
      venues: [],
    });
  });

  it("returns calendar unavailable instead of availability for supported Sunday", async () => {
    const datasetId = "availability-invalid-supported-sunday";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-20", "supported");
    await env.DB.prepare(
      `UPDATE calendar_days SET weekday = 'SUN'
       WHERE dataset_id = ? AND date = '2026-09-20'`,
    )
      .bind(datasetId)
      .run();
    await seedVenue(datasetId);

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-20&start=12:20",
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "CALENDAR_UNAVAILABLE",
        message: "Calendar coverage is unavailable for the requested date",
      },
    });
  });

  it.each([
    ["date=2026-09-08", "INVALID_START"],
    ["start=12:20", "INVALID_DATE"],
    ["date=2026-09-08&start=12:21", "INVALID_START"],
    ["date=2026-09-08&start=24:00", "INVALID_START"],
    ["date=2026-02-30&start=12:20", "INVALID_DATE"],
    ["date=2026-09-08&start=23:50&duration=20", "INVALID_DURATION"],
    ["date=2026-09-08&start=12:20&duration=0", "INVALID_DURATION"],
    ["date=2026-09-08&start=12:20&duration=15", "INVALID_DURATION"],
    ["date=2026-09-08&start=12:20&duration=1e2", "INVALID_DURATION"],
    ["date=2026-09-08&start=12:20&duration=10&duration=20", "INVALID_DURATION"],
    ["date=2026-09-08&date=2026-09-09&start=12:20", "INVALID_DATE"],
    ["date=2026-09-08&start=12:20&start=12:30", "INVALID_START"],
    ["date=2026-09-08&start=12:20&type=lab", "INVALID_TYPE"],
    ["date=2026-09-08&start=12:20&building=", "INVALID_BUILDING"],
  ])("rejects invalid query %s", async (query, code) => {
    const response = await SELF.fetch(
      `http://local.test/api/venues/available?${query}`,
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code } });
  });

  it.each([
    [730, 750, "overlap-at-request-start"],
    [760, 790, "overlap-at-request-end"],
  ])(
    "excludes an active block %s-%s overlapping the request",
    async (start, end, id) => {
      const datasetId = `availability-${id}`;
      await seedDataset(datasetId);
      await seedCalendarDay(datasetId, "2026-09-08", "supported");
      await seedVenue(datasetId);
      await seedBlock(datasetId, "poi_1", id, start, end);

      const response = await SELF.fetch(
        "http://local.test/api/venues/available?date=2026-09-08&start=12:20&duration=30",
      );
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ venues: [] });
    },
  );

  it("ignores occupancy blocks whose week mask is inactive", async () => {
    const datasetId = "availability-inactive-week";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08", "supported");
    await seedVenue(datasetId);
    await seedBlock(datasetId, "poi_1", "inactive-week", 730, 790, 1);

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-08&start=12:20",
    );
    const body = await response.json<{ venues: Array<{ venueId: string }> }>();
    expect(body.venues.map((venue) => venue.venueId)).toEqual(["poi_1"]);
  });

  it.each([
    ["noncanonical day", "SUN", 730, 790, 2],
    ["text start", "TUE", "not-a-minute", 100, 2],
    ["negative start", "TUE", -1, 100, 2],
    ["text end", "TUE", 1400, "not-a-minute", 2],
    ["end after midnight", "TUE", 1400, 1441, 2],
    ["reversed minutes", "TUE", 800, 700, 2],
    ["zero week mask", "TUE", 730, 790, 0],
    ["text week mask", "TUE", 730, 790, "not-a-mask"],
  ])(
    "excludes a venue with corrupt occupancy %s",
    async (caseName, day, start, end, weekMask) => {
      const datasetId = `availability-corrupt-${caseName.replaceAll(" ", "-")}`;
      await seedDataset(datasetId);
      await seedCalendarDay(datasetId, "2026-09-08", "supported");
      await seedVenue(datasetId);
      await seedCorruptBlock(
        datasetId,
        "corrupt-block",
        day,
        start,
        end,
        weekMask,
      );

      const response = await SELF.fetch(
        "http://local.test/api/venues/available?date=2026-09-08&start=12:20",
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ venues: [] });
    },
  );

  it("aggregates aliases and reports the first later active booking", async () => {
    const datasetId = "availability-next-booking";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08", "supported");
    await seedVenue(datasetId);
    await seedAlias(datasetId, "poi_1", "TR+Z");
    await seedAlias(datasetId, "poi_1", "TR+A");
    await seedBlock(datasetId, "poi_1", "next-inactive", 780, 800, 1);
    await seedBlock(datasetId, "poi_1", "next-active", 800, 820, 2);

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-08&start=12:20&duration=30",
    );
    const body = await response.json<{
      venues: Array<{
        timetableCodes: string[];
        nextBookingMinute: number | null;
        remainingMinutes: number | null;
      }>;
    }>();
    expect(body.venues).toHaveLength(1);
    expect(body.venues[0]).toMatchObject({
      timetableCodes: ["TR+1", "TR+A", "TR+Z"],
      nextBookingMinute: 800,
      remainingMinutes: 60,
    });
  });

  it("ranks an unbooked room before finite gaps, then deterministically", async () => {
    const datasetId = "availability-order";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08", "supported");
    await seedVenue(
      datasetId,
      "finite",
      "Finite",
      "Z Building",
      "tutorial_room",
      "F",
    );
    await seedVenue(
      datasetId,
      "never-b",
      "Never B",
      "B Building",
      "tutorial_room",
      "NB",
    );
    await seedVenue(
      datasetId,
      "never-a",
      "Never A",
      "A Building",
      "tutorial_room",
      "NA",
    );
    await seedBlock(datasetId, "finite", "finite-next", 900, 930);

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-08&start=12:20",
    );
    const body = await response.json<{ venues: Array<{ venueId: string }> }>();
    expect(body.venues.map((venue) => venue.venueId)).toEqual([
      "never-a",
      "never-b",
      "finite",
    ]);
  });

  it("filters by repeated buildings and venue types", async () => {
    const datasetId = "availability-filters";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08", "supported");
    await seedVenue(
      datasetId,
      "north-tr",
      "North TR",
      "North",
      "tutorial_room",
      "NTR",
    );
    await seedVenue(
      datasetId,
      "south-sr",
      "South SR",
      "South",
      "seminar_room",
      "SSR",
    );
    await seedVenue(
      datasetId,
      "west-lt",
      "West LT",
      "West",
      "lecture_theatre",
      "WLT",
    );

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-08&start=12:20&building=North&building=South&type=seminar_room&type=tutorial_room",
    );
    const body = await response.json<{ venues: Array<{ venueId: string }> }>();
    expect(body.venues.map((venue) => venue.venueId).sort()).toEqual([
      "north-tr",
      "south-sr",
    ]);
  });

  it("rejects more than 20 unique building filters", async () => {
    const buildings = Array.from(
      { length: 21 },
      (_, index) => `building=B${index}`,
    ).join("&");

    const response = await SELF.fetch(
      `http://local.test/api/venues/available?date=2026-09-08&start=12:20&${buildings}`,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INVALID_BUILDING",
        message: "at most 20 unique building filters are allowed",
      },
    });
  });

  it("deduplicates repeated building and type filters before querying", async () => {
    const datasetId = "availability-filter-deduplication";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08", "supported");
    await seedVenue(
      datasetId,
      "north-tr",
      "North TR",
      "North",
      "tutorial_room",
      "NTR",
    );
    const repeatedBuildings = Array.from(
      { length: 25 },
      () => "building=North",
    ).join("&");
    const repeatedTypes = Array.from(
      { length: 25 },
      () => "type=tutorial_room",
    ).join("&");

    const response = await SELF.fetch(
      `http://local.test/api/venues/available?date=2026-09-08&start=12:20&${repeatedBuildings}&${repeatedTypes}`,
    );

    expect(response.status).toBe(200);
    const body = await response.json<{ venues: Array<{ venueId: string }> }>();
    expect(body.venues.map((venue) => venue.venueId)).toEqual(["north-tr"]);
  });

  it("never leaks colliding candidate content", async () => {
    const candidateId = "availability-candidate";
    const activeId = "availability-active";
    await seedDataset(candidateId, "candidate");
    await seedCalendarDay(candidateId, "2026-09-08", "supported");
    await seedVenue(
      candidateId,
      "shared",
      "Candidate",
      "Candidate Building",
      "tutorial_room",
      "C",
    );
    await seedDataset(activeId);
    await seedCalendarDay(activeId, "2026-09-08", "supported");
    await seedVenue(
      activeId,
      "shared",
      "Active",
      "Active Building",
      "tutorial_room",
      "A",
    );
    await seedBlock(candidateId, "shared", "candidate-conflict", 730, 790, 2);

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-08&start=12:20",
    );
    const body = await response.json<{ venues: Array<{ title: string }> }>();
    expect(body.venues.map((venue) => venue.title)).toEqual(["Active"]);
  });
});
