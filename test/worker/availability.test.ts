import { env } from "cloudflare:workers";
import {
  SELF,
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import app from "../../src/worker/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findAvailableVenues,
  loadAvailabilitySchedule,
} from "../../src/worker/repositories/venues";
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
  buildingName: string | null = "North Spine",
  venueType:
    "tutorial_room" | "seminar_room" | "lecture_theatre" = "tutorial_room",
  timetableCode = "TR+1",
  floorName: string | null = "1",
) {
  await env.DB.prepare(
    `INSERT INTO venues (
      dataset_id, venue_id, title, building_name, floor_name, lat, lng,
      venue_type, source_type_names, review_status
    ) VALUES (?, ?, ?, ?, ?, 1.34, 103.68, ?, '[]', 'reviewed')`,
  )
    .bind(datasetId, venueId, title, buildingName, floorName, venueType)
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
  vi.restoreAllMocks();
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

  it("orders ties as the browser does: by UTF-16 code units, unknown building last", async () => {
    const datasetId = "availability-text-order";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08", "supported");
    await seedVenue(
      datasetId,
      "lee",
      "Lee Kong Chian LT",
      "South Spine",
      "lecture_theatre",
      "LKC",
    );
    await seedVenue(
      datasetId,
      "lt22",
      "LT22",
      "South Spine",
      "lecture_theatre",
      "LT22",
    );
    await seedVenue(datasetId, "annex", "Annex", null, "lecture_theatre", "AX");

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-08&start=12:20",
    );
    const body = await response.json<{ venues: Array<{ venueId: string }> }>();
    // "T" (U+0054) sorts before "e" (U+0065).
    expect(body.venues.map((venue) => venue.venueId)).toEqual([
      "lt22",
      "lee",
      "annex",
    ]);
  });

  it("reports a blank building or floor name as unknown", async () => {
    const datasetId = "availability-blank-names";
    await seedDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08", "supported");
    await seedVenue(
      datasetId,
      "blank",
      "LT2A",
      "",
      "lecture_theatre",
      "LT2A",
      "",
    );

    const response = await SELF.fetch(
      "http://local.test/api/venues/available?date=2026-09-08&start=12:20",
    );
    const body = await response.json<{ venues: unknown[] }>();
    expect(body.venues).toMatchObject([
      { venueId: "blank", buildingName: null, floorName: null },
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

// Load the repository's actual schedule from D1 and retain its read accounting.
async function measureAvailability(datasetId: string) {
  let rowsRead = 0;
  const database = {
    prepare: (query: string) => env.DB.prepare(query),
    async batch(statements: D1PreparedStatement[]) {
      const results = await env.DB.batch(statements);
      for (const result of results) rowsRead += result.meta.rows_read;
      return results;
    },
  } as unknown as D1Database;
  const schedule = await loadAvailabilitySchedule(
    database,
    datasetId,
    "TUE",
    2,
  );
  const venues = findAvailableVenues(schedule, 740, 770, {
    buildings: [],
    venueTypes: [],
  });
  return { venues, rowsRead };
}

it("does not scan valid occupancy on other weekdays during availability searches", async () => {
  const datasetId = "availability-read-budget";
  await seedDataset(datasetId);
  await seedVenue(datasetId);
  await seedBlock(datasetId, "poi_1", "next", 800, 830);
  const before = await measureAvailability(datasetId);
  for (let batch = 0; batch < 6; batch++) {
    await env.DB.batch(
      Array.from({ length: 100 }, (_, index) =>
        env.DB.prepare(
          `INSERT INTO occupancy_blocks (
        dataset_id, fingerprint, venue_id, day, start_minute, end_minute, week_mask
      ) VALUES (?, ?, 'poi_1', 'MON', ?, ?, 8191)`,
        ).bind(datasetId, `other-${batch}-${index}`, index, index + 30),
      ),
    );
  }
  const after = await measureAvailability(datasetId);
  expect(after.venues).toEqual(before.venues);
  expect(after.rowsRead - before.rowsRead).toBeLessThan(100);
});

async function cachedAvailabilityRequest(search: string) {
  const queries: string[] = [];
  const database = new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (sql: string) => {
          queries.push(sql);
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const execution = createExecutionContext();
  const response = await app.fetch(
    new Request(`https://local.test/api/venues/available${search}`),
    { DB: database },
    execution,
  );
  await waitOnExecutionContext(execution);
  return { response, queries };
}

const cacheSearch = "?date=2026-09-08&start=12:20";

async function seedCacheDataset(id: string) {
  await seedDataset(id);
  await seedCalendarDay(id, "2026-09-08", "supported");
  await seedVenue(id);
  await seedBlock(id, "poi_1", "next", 800, 830);
}

describe("availability response cache", () => {
  it("skips the occupancy query on repeated normalized searches but refreshes status", async () => {
    await seedCacheDataset("availability-cache-normalized");
    const first = await cachedAvailabilityRequest(
      cacheSearch +
        "&building=Unused&building=North%20Spine&type=tutorial_room&type=seminar_room",
    );
    const second = await cachedAvailabilityRequest(
      cacheSearch +
        "&duration=30&building=North%20Spine&building=Unused&building=Unused&type=seminar_room&type=tutorial_room",
    );
    expect(first.response.status).toBe(200);
    expect(second.response.status).toBe(200);
    expect(await second.response.json()).toEqual(await first.response.json());
    expect(first.queries).toHaveLength(3);
    expect(second.queries).toHaveLength(1);
    expect(
      second.queries.every((sql) => !sql.includes("occupancy_blocks")),
    ).toBe(true);
    expect(second.response.headers.get("X-Availability-Cache")).toBe("HIT");
    expect(second.response.headers.get("Cache-Control")).toBe("no-store");
  });

  it.each([
    "?date=2026-09-08&start=12:30",
    "?date=2026-09-08&start=13:00",
    "?date=2026-09-08&start=12:20&duration=40",
    "?date=2026-09-08&start=12:20&duration=90",
    "?date=2026-09-08&start=12:20&building=Elsewhere",
    "?date=2026-09-08&start=12:20&type=seminar_room",
    "?date=2026-09-15&start=12:20",
  ])(
    "answers a different search on the same teaching day from the cached schedule: %s",
    async (search) => {
      const id = `availability-cache-key-${encodeURIComponent(search)}`;
      await seedCacheDataset(id);
      await seedCalendarDay(id, "2026-09-15", "supported");
      const cache = await caches.open("availability-v1");
      const put = vi.spyOn(cache, "put");
      vi.spyOn(caches, "open").mockResolvedValue(cache);
      const fresh = await cachedAvailabilityRequest(search);
      expect(fresh.response.headers.get("X-Availability-Cache")).toBe("MISS");
      await cache.delete(put.mock.calls[0]![0]);
      await cachedAvailabilityRequest(cacheSearch);
      const result = await cachedAvailabilityRequest(search);
      expect(result.response.status).toBe(200);
      expect(result.queries).toHaveLength(1);
      expect(result.response.headers.get("X-Availability-Cache")).toBe("HIT");
      expect(await result.response.json()).toEqual(await fresh.response.json());
      vi.restoreAllMocks();
    },
  );

  it("uses the newly activated dataset immediately", async () => {
    await seedCacheDataset("availability-cache-old");
    await cachedAvailabilityRequest(cacheSearch);
    await seedCacheDataset("availability-cache-new");
    await seedBlock("availability-cache-new", "poi_1", "conflict", 730, 800);
    const result = await cachedAvailabilityRequest(cacheSearch);
    expect(result.queries).toHaveLength(3);
    await expect(result.response.json()).resolves.toMatchObject({
      meta: { datasetId: "availability-cache-new" },
      venues: [],
    });
  });

  it("does not hide unavailable datasets or unsupported calendar coverage behind a cached result", async () => {
    const id = "availability-cache-status";
    await seedCacheDataset(id);
    await cachedAvailabilityRequest(cacheSearch);
    await env.DB.prepare(
      "UPDATE calendar_days SET coverage_status = 'unsupported', teaching_week = NULL WHERE dataset_id = ?",
    )
      .bind(id)
      .run();
    const unsupported = await cachedAvailabilityRequest(cacheSearch);
    await expect(unsupported.response.json()).resolves.toMatchObject({
      coverageStatus: "unsupported",
      venues: [],
    });
    await env.DB.prepare(
      "UPDATE app_state SET value = NULL WHERE key = 'active_dataset_id'",
    ).run();
    const missing = await cachedAvailabilityRequest(cacheSearch);
    expect(missing.response.status).toBe(503);
  });

  it("resolves Now to a fresh minute and reuses the day's schedule", async () => {
    await seedCacheDataset("availability-cache-now");
    await seedBlock("availability-cache-now", "poi_1", "soon", 750, 760);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-08T04:20:00Z"));
    const first = await cachedAvailabilityRequest("");
    expect(first.queries).toHaveLength(3);
    await expect(first.response.json()).resolves.toMatchObject({
      start: "12:20",
      venues: [],
    });
    vi.setSystemTime(new Date("2026-09-08T04:41:00Z"));
    const next = await cachedAvailabilityRequest("");
    expect(next.queries).toHaveLength(1);
    expect(next.response.headers.get("X-Availability-Cache")).toBe("HIT");
    await expect(next.response.json()).resolves.toMatchObject({
      start: "12:41",
      venues: [
        { venueId: "poi_1", nextBookingMinute: 800, remainingMinutes: 39 },
      ],
    });
  });
});

it.each(["open", "match", "put"])(
  "falls back safely when cache %s fails",
  async (operation) => {
    await seedCacheDataset(`availability-cache-failure-${operation}`);
    if (operation === "open") {
      vi.spyOn(caches, "open").mockRejectedValue(
        new Error("cache unavailable"),
      );
    } else {
      const cache = await caches.open("availability-v1");
      vi.spyOn(
        cache,
        operation === "match" ? "match" : "put",
      ).mockRejectedValue(new Error("cache unavailable"));
      vi.spyOn(caches, "open").mockResolvedValue(cache);
    }
    const result = await cachedAvailabilityRequest(cacheSearch);
    expect(result.response.status).toBe(200);
    expect(result.queries).toHaveLength(3);
    await expect(result.response.json()).resolves.toMatchObject({
      venues: [{ venueId: "poi_1" }],
    });
    vi.restoreAllMocks();
    const retry = await cachedAvailabilityRequest(cacheSearch);
    expect(retry.response.status).toBe(200);
    expect(retry.queries).toHaveLength(3);
  },
);

it("caches successful empty results but never query errors", async () => {
  const id = "availability-cache-errors";
  await seedCacheDataset(id);
  await env.DB.prepare(
    "UPDATE venues SET venue_type = 'broken' WHERE dataset_id = ?",
  )
    .bind(id)
    .run();
  const failed = await cachedAvailabilityRequest(cacheSearch);
  expect(failed.response.status).toBe(500);
  expect(failed.response.headers.get("Cache-Control")).toBe("no-store");
  await env.DB.prepare(
    "UPDATE venues SET venue_type = 'tutorial_room' WHERE dataset_id = ?",
  )
    .bind(id)
    .run();
  await seedBlock(id, "poi_1", "conflict", 730, 800);
  const first = await cachedAvailabilityRequest(cacheSearch);
  expect(first.response.status).toBe(200);
  expect(first.queries).toHaveLength(3);
  const second = await cachedAvailabilityRequest(cacheSearch);
  expect(second.queries).toHaveLength(1);
  await expect(second.response.json()).resolves.toMatchObject({ venues: [] });
});

it("misses when calendar teaching week changes within a dataset", async () => {
  const id = "availability-cache-week-change";
  await seedCacheDataset(id);
  await cachedAvailabilityRequest(cacheSearch);
  await seedBlock(id, "poi_1", "week-three-conflict", 730, 800, 4);
  await env.DB.prepare(
    "UPDATE calendar_days SET teaching_week = 3 WHERE dataset_id = ?",
  )
    .bind(id)
    .run();
  const next = await cachedAvailabilityRequest(cacheSearch);
  expect(next.queries).toHaveLength(3);
  await expect(next.response.json()).resolves.toMatchObject({ venues: [] });
});

it("stores results for five minutes and recomputes after cache eviction", async () => {
  await seedCacheDataset("availability-cache-retention");
  const cache = await caches.open("availability-v1");
  const put = vi.spyOn(cache, "put");
  vi.spyOn(caches, "open").mockResolvedValue(cache);
  const first = await cachedAvailabilityRequest(cacheSearch);
  expect(first.response.status).toBe(200);
  expect(put).toHaveBeenCalledTimes(1);
  const key = put.mock.calls[0]![0];
  const stored = await cache.match(key);
  expect(stored?.headers.get("Cache-Control")).toBe("public, max-age=300");
  expect(first.response.headers.get("Cache-Control")).toBe("no-store");
  await cache.delete(key);
  const next = await cachedAvailabilityRequest(cacheSearch);
  expect(next.response.status).toBe(200);
  expect(next.queries).toHaveLength(3);
  expect(await next.response.json()).toEqual(await first.response.json());
});
