import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import app from "../../src/worker/app";

const datasetIds = new Set<string>();

type DatasetState = "active" | "candidate";
type VenueType = "lecture_theatre" | "seminar_room" | "tutorial_room";

function recordPreparedQueries(database: D1Database): {
  database: D1Database;
  queries: string[];
} {
  const queries: string[] = [];
  const proxy = new Proxy(database, {
    get(target, property) {
      if (property === "prepare") {
        return (query: string) => {
          queries.push(query);
          return target.prepare(query);
        };
      }

      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { database: proxy, queries };
}

async function seedDataset(
  datasetId: string,
  state: DatasetState = "active",
): Promise<void> {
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
      `venues-sha-${datasetId}`,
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

async function seedVenue(
  datasetId: string,
  {
    venueId,
    title,
    timetableCode,
    identifier = null,
    buildingName = "North Spine",
    floorName = "1",
    venueType = "tutorial_room",
  }: {
    venueId: string;
    title: string;
    timetableCode?: string | null;
    identifier?: string | null;
    buildingName?: string | null;
    floorName?: string | null;
    venueType?: VenueType;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO venues (
      dataset_id, venue_id, title, identifier, building_name, floor_name,
      lat, lng, venue_type, source_type_names, review_status
    ) VALUES (?, ?, ?, ?, ?, ?, 1.34, 103.68, ?, '[]', 'reviewed')`,
  )
    .bind(
      datasetId,
      venueId,
      title,
      identifier,
      buildingName,
      floorName,
      venueType,
    )
    .run();
  if (timetableCode !== undefined && timetableCode !== null) {
    await seedAlias(datasetId, venueId, timetableCode);
  }
}

async function seedAlias(
  datasetId: string,
  venueId: string,
  timetableCode: string,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO venue_aliases (
      dataset_id, timetable_code, venue_id, match_method, confirmation_note
    ) VALUES (?, ?, ?, 'exact', 'venue endpoint fixture')`,
  )
    .bind(datasetId, timetableCode, venueId)
    .run();
}

async function seedClassAndBlock(
  datasetId: string,
  {
    venueId,
    day,
    startMinute,
    endMinute,
    weekMask,
    courseCode,
    classIndex = "10101",
    classType = "TUT",
    classGroup = "A",
    timetableCode = "TR+22",
    originalRemark = "Teaching Wk5",
  }: {
    venueId: string;
    day: "MON" | "TUE" | "WED" | "THU" | "FRI" | "SAT";
    startMinute: number;
    endMinute: number;
    weekMask: number;
    courseCode: string;
    classIndex?: string;
    classType?: string;
    classGroup?: string;
    timetableCode?: string;
    originalRemark?: string;
  },
): Promise<{ occupancyFingerprint: string; classFingerprint: string }> {
  const occupancyFingerprint = [
    venueId,
    day,
    startMinute,
    endMinute,
    weekMask,
  ].join("|");
  const classFingerprint = [
    courseCode,
    classIndex,
    classType,
    classGroup,
    day,
    startMinute,
    endMinute,
    timetableCode,
    weekMask,
  ].join("|");
  await env.DB.prepare(
    `INSERT INTO class_meetings (
      dataset_id, fingerprint, course_code, class_index, class_type,
      class_group, day, start_minute, end_minute, week_mask,
      timetable_code, original_remark
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      datasetId,
      classFingerprint,
      courseCode,
      classIndex,
      classType,
      classGroup,
      day,
      startMinute,
      endMinute,
      weekMask,
      timetableCode,
      originalRemark,
    )
    .run();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO occupancy_blocks (
      dataset_id, fingerprint, venue_id, day, start_minute, end_minute, week_mask
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      datasetId,
      occupancyFingerprint,
      venueId,
      day,
      startMinute,
      endMinute,
      weekMask,
    )
    .run();
  await env.DB.prepare(
    `INSERT INTO occupancy_sources (
      dataset_id, occupancy_fingerprint, class_fingerprint
    ) VALUES (?, ?, ?)`,
  )
    .bind(datasetId, occupancyFingerprint, classFingerprint)
    .run();
  return { occupancyFingerprint, classFingerprint };
}

afterEach(async () => {
  await env.DB.prepare("PRAGMA ignore_check_constraints = OFF").run();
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

describe("GET /api/buildings", () => {
  it("counts distinct mapped venues from only the active dataset", async () => {
    const activeId = "buildings-active";
    const candidateId = "buildings-candidate";
    await seedDataset(activeId);
    await seedDataset(candidateId, "candidate");
    await seedVenue(activeId, {
      venueId: "poi_1",
      title: "TR 1",
      timetableCode: "TR+1",
      buildingName: "North Spine",
    });
    await seedAlias(activeId, "poi_1", "TR+01");
    await seedVenue(activeId, {
      venueId: "poi_2",
      title: "TR 2",
      timetableCode: "TR+2",
      buildingName: "North Spine",
    });
    await seedVenue(activeId, {
      venueId: "unmapped",
      title: "Unmapped",
      timetableCode: null,
      buildingName: "North Spine",
    });
    await seedVenue(activeId, {
      venueId: "no-building",
      title: "No Building",
      timetableCode: "NONE",
      buildingName: null,
    });
    await seedVenue(candidateId, {
      venueId: "poi_1",
      title: "Candidate collision",
      timetableCode: "CANDIDATE",
      buildingName: "Candidate Building",
    });

    const response = await SELF.fetch("http://local.test/api/buildings");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      meta: {
        datasetId: activeId,
        acadsem: "2026;1",
        sourceTimestamp: "2026-09-08T10:00:00Z",
        basis: "class_timetable",
      },
      buildings: [{ name: "North Spine", venueCount: 2 }],
    });
  });

  it("does not list a building whose name is blank", async () => {
    const datasetId = "buildings-blank";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "named",
      title: "Named",
      timetableCode: "NAMED",
    });
    await seedVenue(datasetId, {
      venueId: "blank",
      title: "Blank",
      timetableCode: "BLANK",
      buildingName: "",
    });

    const response = await SELF.fetch("http://local.test/api/buildings");

    const body = await response.json<{ buildings: unknown[] }>();
    expect(body.buildings).toEqual([{ name: "North Spine", venueCount: 1 }]);
  });

  it("returns the standard 503 envelope when no active dataset exists", async () => {
    const response = await SELF.fetch("http://local.test/api/buildings");

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "DATASET_UNAVAILABLE",
        message: "No active room dataset is available",
      },
    });
  });
});

describe("GET /api/venues", () => {
  it("searches a decoded timetable code and title while hiding unmapped and candidate rows", async () => {
    const activeId = "directory-search-active";
    const candidateId = "directory-search-candidate";
    await seedDataset(activeId);
    await seedDataset(candidateId, "candidate");
    await seedVenue(activeId, {
      venueId: "code-match",
      title: "Ordinary Room",
      timetableCode: "TR+22",
    });
    await seedVenue(activeId, {
      venueId: "title-match",
      title: "TR+22 Collaboration Space",
      timetableCode: "COLLAB",
    });
    await seedVenue(activeId, {
      venueId: "unmapped",
      title: "TR+22 Hidden",
      timetableCode: null,
    });
    await seedVenue(candidateId, {
      venueId: "candidate",
      title: "TR+22 Candidate",
      timetableCode: "TR+22-C",
    });

    const response = await SELF.fetch("http://local.test/api/venues?q=tr%2B22");
    const body = await response.json<{
      pagination: { page: number; pageSize: number; total: number };
      venues: Array<{ venueId: string }>;
    }>();

    expect(response.status).toBe(200);
    expect(body.pagination).toEqual({ page: 1, pageSize: 50, total: 2 });
    expect(body.venues.map((venue) => venue.venueId)).toEqual([
      "code-match",
      "title-match",
    ]);
  });

  it.each([
    ["%", "literal-percent"],
    ["_", "literal-underscore"],
    ["\\", "literal-backslash"],
  ])("treats search character %s as a literal", async (query, expectedId) => {
    const datasetId = `directory-literal-${expectedId}`;
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: expectedId,
      title: `Room ${query} marker`,
      timetableCode: `CODE-${expectedId}`,
    });
    await seedVenue(datasetId, {
      venueId: "ordinary",
      title: "Room without the marker",
      timetableCode: "ORDINARY",
    });

    const response = await SELF.fetch(
      `http://local.test/api/venues?q=${encodeURIComponent(query)}`,
    );
    const body = await response.json<{ venues: Array<{ venueId: string }> }>();

    expect(response.status).toBe(200);
    expect(body.venues.map((venue) => venue.venueId)).toEqual([expectedId]);
  });

  it.each([
    ["ARC-101", "identifier-match"],
    ["Innovation Centre", "building-match"],
  ])("searches venue metadata for %s", async (query, expectedId) => {
    const datasetId = `directory-metadata-${expectedId}`;
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: expectedId,
      title: "Searchable Room",
      timetableCode: "SEARCHABLE",
      identifier: expectedId === "identifier-match" ? "ARC-101" : null,
      buildingName:
        expectedId === "building-match" ? "Innovation Centre" : "Elsewhere",
    });

    const response = await SELF.fetch(
      `http://local.test/api/venues?q=${encodeURIComponent(query)}`,
    );
    const body = await response.json<{ venues: Array<{ venueId: string }> }>();

    expect(body.venues.map((venue) => venue.venueId)).toEqual([expectedId]);
  });

  it("filters, paginates, clamps page size, and returns sorted unique aliases", async () => {
    const datasetId = "directory-filter-page";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "zulu",
      title: "Zulu",
      timetableCode: "Z-2",
      buildingName: "Target",
      venueType: "tutorial_room",
    });
    await seedAlias(datasetId, "zulu", "Z-1");
    await seedVenue(datasetId, {
      venueId: "alpha-b",
      title: "Alpha",
      timetableCode: "A-2",
      buildingName: "Target",
      venueType: "tutorial_room",
    });
    await seedAlias(datasetId, "alpha-b", "A-1");
    await seedVenue(datasetId, {
      venueId: "alpha-a",
      title: "Alpha",
      timetableCode: "A-0",
      buildingName: "Target",
      venueType: "tutorial_room",
    });
    await seedVenue(datasetId, {
      venueId: "wrong-type",
      title: "Excluded",
      timetableCode: "X",
      buildingName: "Target",
      venueType: "seminar_room",
    });
    await seedVenue(datasetId, {
      venueId: "wrong-building",
      title: "Excluded",
      timetableCode: "Y",
      buildingName: "Elsewhere",
      venueType: "tutorial_room",
    });

    const response = await SELF.fetch(
      "http://local.test/api/venues?building=Target&type=tutorial_room&page=2&pageSize=2",
    );
    const body = await response.json<{
      pagination: { page: number; pageSize: number; total: number };
      venues: Array<{ venueId: string; timetableCodes: string[] }>;
    }>();

    expect(body.pagination).toEqual({ page: 2, pageSize: 2, total: 3 });
    expect(body.venues).toEqual([
      expect.objectContaining({
        venueId: "zulu",
        timetableCodes: ["Z-1", "Z-2"],
      }),
    ]);

    const capped = await SELF.fetch(
      "http://local.test/api/venues?pageSize=999",
    );
    await expect(capped.json()).resolves.toMatchObject({
      pagination: { page: 1, pageSize: 100, total: 5 },
    });
  });

  it("reports a blank building or floor name as unknown", async () => {
    const datasetId = "directory-blank-names";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "blank",
      title: "Blank",
      timetableCode: "BLANK",
      buildingName: "",
      floorName: "",
    });

    const response = await SELF.fetch("http://local.test/api/venues");

    const body = await response.json<{ venues: unknown[] }>();
    expect(body.venues).toMatchObject([
      { venueId: "blank", buildingName: null, floorName: null },
    ]);
  });

  it("returns an empty directory for an unknown exact building", async () => {
    const datasetId = "directory-unknown-building";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "mapped",
      title: "Mapped",
      timetableCode: "MAPPED",
    });

    const response = await SELF.fetch(
      "http://local.test/api/venues?building=Unknown",
    );
    await expect(response.json()).resolves.toMatchObject({
      pagination: { total: 0 },
      venues: [],
    });
  });

  it.each([
    ["q=a&q=b", "INVALID_QUERY"],
    ["q=", "INVALID_QUERY"],
    ["building=A&building=B", "INVALID_BUILDING"],
    ["building=", "INVALID_BUILDING"],
    ["type=tutorial_room&type=seminar_room", "INVALID_TYPE"],
    ["type=lab", "INVALID_TYPE"],
    ["page=0", "INVALID_PAGE"],
    ["page=1.5", "INVALID_PAGE"],
    ["page=1e2", "INVALID_PAGE"],
    ["page=1&page=2", "INVALID_PAGE"],
    ["page=9007199254740991", "INVALID_PAGE"],
    ["pageSize=0", "INVALID_PAGE_SIZE"],
    ["pageSize=2.5", "INVALID_PAGE_SIZE"],
    ["pageSize=1&pageSize=2", "INVALID_PAGE_SIZE"],
  ])("rejects invalid singular directory query %s", async (query, code) => {
    const response = await SELF.fetch(`http://local.test/api/venues?${query}`);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: { code, message: expect.any(String) },
    });
  });
});

describe("GET /api/venues/:id", () => {
  it("reports a blank building or floor name as unknown", async () => {
    const datasetId = "detail-blank-names";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "blank",
      title: "Blank",
      timetableCode: "BLANK",
      buildingName: "",
      floorName: "",
    });

    const response = await SELF.fetch(
      "http://local.test/api/venues/blank?week=5",
    );

    const body = await response.json<{ venue: unknown }>();
    expect(body.venue).toMatchObject({ buildingName: null, floorName: null });
  });

  it("returns an ordered six-day week with exact blocks and linked course references", async () => {
    const activeId = "detail-active";
    const candidateId = "detail-candidate";
    await seedDataset(activeId);
    await seedDataset(candidateId, "candidate");
    await seedVenue(activeId, {
      venueId: "poi_1",
      title: "Tutorial Room 22",
      timetableCode: "TR+22",
    });
    await seedAlias(activeId, "poi_1", "TR+022");
    await seedVenue(candidateId, {
      venueId: "poi_1",
      title: "Candidate collision",
      timetableCode: "CANDIDATE",
    });
    const mondayBlock = await seedClassAndBlock(activeId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 610,
      endMinute: 675,
      weekMask: 16,
      courseCode: "CZ2002",
      classIndex: "2",
    });
    await seedClassAndBlock(activeId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 610,
      endMinute: 675,
      weekMask: 16,
      courseCode: "AA1001",
      classIndex: "1",
      originalRemark: "Weeks 1-13",
    });
    await seedClassAndBlock(activeId, {
      venueId: "poi_1",
      day: "TUE",
      startMinute: 720,
      endMinute: 780,
      weekMask: 8,
      courseCode: "HIDDEN",
    });

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );
    const body = await response.json<{
      meta: { datasetId: string };
      week: number;
      venue: { venueId: string; timetableCodes: string[] };
      schedule: Array<{
        day: string;
        blocks: Array<{
          occupancyFingerprint: string;
          startMinute: number;
          endMinute: number;
          courseRefs: Array<{ courseCode: string; originalRemark: string }>;
        }>;
      }>;
    }>();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      meta: { datasetId: activeId },
      week: 5,
      venue: {
        venueId: "poi_1",
        timetableCodes: ["TR+022", "TR+22"],
      },
    });
    expect(body.schedule.map((day) => day.day)).toEqual([
      "MON",
      "TUE",
      "WED",
      "THU",
      "FRI",
      "SAT",
    ]);
    expect(body.schedule[0]?.blocks).toEqual([
      {
        occupancyFingerprint: mondayBlock.occupancyFingerprint,
        startMinute: 610,
        endMinute: 675,
        courseRefs: [
          {
            courseCode: "AA1001",
            classIndex: "1",
            classType: "TUT",
            classGroup: "A",
            timetableCode: "TR+22",
            originalRemark: "Weeks 1-13",
            startMinute: 610,
            endMinute: 675,
          },
          {
            courseCode: "CZ2002",
            classIndex: "2",
            classType: "TUT",
            classGroup: "A",
            timetableCode: "TR+22",
            originalRemark: "Teaching Wk5",
            startMinute: 610,
            endMinute: 675,
          },
        ],
      },
    ]);
    expect(body.schedule.slice(1).every((day) => day.blocks.length === 0)).toBe(
      true,
    );
  });

  it.each(["", "0", "14", "1.5", "1e1", "5&week=6"])(
    "rejects missing or invalid week %s",
    async (query) => {
      const suffix = query === "" ? "" : `?week=${query}`;
      const response = await SELF.fetch(
        `http://local.test/api/venues/anything${suffix}`,
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: {
          code: "INVALID_WEEK",
          message:
            "week must be provided exactly once as an integer from 1 to 13",
        },
      });
    },
  );

  it.each([
    ["absent", "absent"],
    ["unmapped", "unmapped"],
    ["candidate-only", "candidate-only"],
  ])(
    "returns the same 404 envelope for %s venues",
    async (_caseName, venueId) => {
      const activeId = `detail-not-found-active-${venueId}`;
      const candidateId = `detail-not-found-candidate-${venueId}`;
      await seedDataset(activeId);
      if (venueId === "unmapped") {
        await seedVenue(activeId, {
          venueId,
          title: "Unmapped",
          timetableCode: null,
        });
      }
      if (venueId === "candidate-only") {
        await seedDataset(candidateId, "candidate");
        await seedVenue(candidateId, {
          venueId,
          title: "Candidate only",
          timetableCode: "CANDIDATE",
        });
      }

      const response = await SELF.fetch(
        `http://local.test/api/venues/${venueId}?week=5`,
      );

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({
        error: { code: "VENUE_NOT_FOUND", message: "Venue not found" },
      });
    },
  );

  it("fails closed when active schedule source data is corrupt", async () => {
    const datasetId = "detail-corrupt-class";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Mapped",
      timetableCode: "MAPPED",
    });
    const seeded = await seedClassAndBlock(datasetId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 16,
      courseCode: "VALID",
    });
    await env.DB.prepare(
      `UPDATE class_meetings SET course_code = X'00'
       WHERE dataset_id = ? AND fingerprint = ?`,
    )
      .bind(datasetId, seeded.classFingerprint)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it("fails closed when an active occupancy row is corrupt", async () => {
    const datasetId = "detail-corrupt-occupancy";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Mapped",
      timetableCode: "MAPPED",
    });
    const seeded = await seedClassAndBlock(datasetId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 16,
      courseCode: "VALID",
    });
    await env.DB.prepare("PRAGMA ignore_check_constraints = ON").run();
    await env.DB.prepare(
      `UPDATE occupancy_blocks SET day = 'SUN'
       WHERE dataset_id = ? AND fingerprint = ?`,
    )
      .bind(datasetId, seeded.occupancyFingerprint)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it.each([
    ["text", "not-a-mask"],
    ["zero", 0],
    ["above the supported range", 8192],
  ])(
    "fails closed when an active occupancy week mask is %s and lacks the requested bit",
    async (_caseName, invalidWeekMask) => {
      const datasetId = `detail-corrupt-hidden-mask-${String(invalidWeekMask)}`;
      await seedDataset(datasetId);
      await seedVenue(datasetId, {
        venueId: "poi_1",
        title: "Mapped",
        timetableCode: "MAPPED",
      });
      const seeded = await seedClassAndBlock(datasetId, {
        venueId: "poi_1",
        day: "MON",
        startMinute: 600,
        endMinute: 660,
        weekMask: 16,
        courseCode: "VALID",
      });
      await env.DB.prepare("PRAGMA ignore_check_constraints = ON").run();
      await env.DB.prepare(
        `UPDATE occupancy_blocks SET week_mask = ?
         WHERE dataset_id = ? AND fingerprint = ?`,
      )
        .bind(invalidWeekMask, datasetId, seeded.occupancyFingerprint)
        .run();

      const response = await SELF.fetch(
        "http://local.test/api/venues/poi_1?week=5",
      );

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toEqual({
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected error occurred",
        },
      });
    },
  );

  it("fails closed when a class timetable code maps to another active venue", async () => {
    const datasetId = "detail-wrong-venue-provenance";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Requested",
      timetableCode: "REQUESTED",
    });
    await seedVenue(datasetId, {
      venueId: "poi_2",
      title: "Different venue",
      timetableCode: "WRONG",
    });
    await seedClassAndBlock(datasetId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 16,
      courseCode: "INVALID",
      timetableCode: "WRONG",
    });

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it("fails closed when a class timetable code maps only in a candidate dataset", async () => {
    const activeId = "detail-candidate-alias-active";
    const candidateId = "detail-candidate-alias-candidate";
    await seedDataset(activeId);
    await seedDataset(candidateId, "candidate");
    await seedVenue(activeId, {
      venueId: "poi_1",
      title: "Requested",
      timetableCode: "REQUESTED",
    });
    await seedVenue(candidateId, {
      venueId: "candidate",
      title: "Candidate mapping",
      timetableCode: "CANDIDATE-ONLY",
    });
    await seedClassAndBlock(activeId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 8,
      courseCode: "INVALID",
      timetableCode: "CANDIDATE-ONLY",
    });

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it("fails closed when a class timetable code is unmapped", async () => {
    const datasetId = "detail-unmapped-class-code";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Requested",
      timetableCode: "REQUESTED",
    });
    await seedClassAndBlock(datasetId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 16,
      courseCode: "INVALID",
      timetableCode: "UNMAPPED",
    });

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it.each([
    ["venue_type", "invalid_type"],
    ["lat", new Uint8Array([0])],
  ])(
    "fails closed when an active venue has corrupt %s",
    async (column, value) => {
      const datasetId = `detail-corrupt-venue-${column}`;
      await seedDataset(datasetId);
      await seedVenue(datasetId, {
        venueId: "poi_1",
        title: "Mapped",
        timetableCode: "MAPPED",
      });
      const statement =
        column === "venue_type"
          ? "UPDATE venues SET venue_type = ? WHERE dataset_id = ? AND venue_id = 'poi_1'"
          : "UPDATE venues SET lat = ? WHERE dataset_id = ? AND venue_id = 'poi_1'";
      await env.DB.prepare(statement).bind(value, datasetId).run();

      const response = await SELF.fetch(
        "http://local.test/api/venues/poi_1?week=5",
      );

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toEqual({
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected error occurred",
        },
      });
    },
  );

  it("fails closed when a linked class has a reversed interval", async () => {
    const datasetId = "detail-corrupt-class-interval";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Mapped",
      timetableCode: "MAPPED",
    });
    const seeded = await seedClassAndBlock(datasetId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 16,
      courseCode: "INVALID",
    });
    await env.DB.prepare(
      `UPDATE class_meetings SET start_minute = 700, end_minute = 600
       WHERE dataset_id = ? AND fingerprint = ?`,
    )
      .bind(datasetId, seeded.classFingerprint)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it("fails closed when an active occupancy block has no source", async () => {
    const datasetId = "detail-source-less-block";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Mapped",
      timetableCode: "MAPPED",
    });
    await env.DB.prepare(
      `INSERT INTO occupancy_blocks (
        dataset_id, fingerprint, venue_id, day, start_minute, end_minute, week_mask
      ) VALUES (?, 'orphan', 'poi_1', 'MON', 600, 660, 16)`,
    )
      .bind(datasetId)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it("fails closed when a source week mask disagrees with its block", async () => {
    const datasetId = "detail-source-mask-mismatch";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Mapped",
      timetableCode: "MAPPED",
    });
    const seeded = await seedClassAndBlock(datasetId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 16,
      courseCode: "INVALID",
    });
    await env.DB.prepare(
      `UPDATE class_meetings SET week_mask = 8
       WHERE dataset_id = ? AND fingerprint = ?`,
    )
      .bind(datasetId, seeded.classFingerprint)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it("fails closed when class metadata no longer matches its fingerprint", async () => {
    const datasetId = "detail-stale-class-fingerprint";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Mapped",
      timetableCode: "MAPPED",
    });
    const seeded = await seedClassAndBlock(datasetId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 16,
      courseCode: "VALID",
      timetableCode: "MAPPED",
    });
    await env.DB.prepare(
      `UPDATE class_meetings SET course_code = 'TAMPERED'
       WHERE dataset_id = ? AND fingerprint = ?`,
    )
      .bind(datasetId, seeded.classFingerprint)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it("fails closed when synchronized masks no longer match stored fingerprints", async () => {
    const datasetId = "detail-stale-mask-fingerprints";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Mapped",
      timetableCode: "MAPPED",
    });
    const seeded = await seedClassAndBlock(datasetId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 16,
      courseCode: "VALID",
      timetableCode: "MAPPED",
    });
    await env.DB.prepare(
      `UPDATE occupancy_blocks SET week_mask = 8
       WHERE dataset_id = ? AND fingerprint = ?`,
    )
      .bind(datasetId, seeded.occupancyFingerprint)
      .run();
    await env.DB.prepare(
      `UPDATE class_meetings SET week_mask = 8
       WHERE dataset_id = ? AND fingerprint = ?`,
    )
      .bind(datasetId, seeded.classFingerprint)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });

  it("fails closed when synchronized days no longer match stored fingerprints", async () => {
    const datasetId = "detail-stale-day-fingerprints";
    await seedDataset(datasetId);
    await seedVenue(datasetId, {
      venueId: "poi_1",
      title: "Mapped",
      timetableCode: "MAPPED",
    });
    const seeded = await seedClassAndBlock(datasetId, {
      venueId: "poi_1",
      day: "MON",
      startMinute: 600,
      endMinute: 660,
      weekMask: 16,
      courseCode: "VALID",
      timetableCode: "MAPPED",
    });
    await env.DB.prepare(
      `UPDATE occupancy_blocks SET day = 'TUE'
       WHERE dataset_id = ? AND fingerprint = ?`,
    )
      .bind(datasetId, seeded.occupancyFingerprint)
      .run();
    await env.DB.prepare(
      `UPDATE class_meetings SET day = 'TUE'
       WHERE dataset_id = ? AND fingerprint = ?`,
    )
      .bind(datasetId, seeded.classFingerprint)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/venues/poi_1?week=5",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
  });
});

describe("venue endpoint query counts", () => {
  it.each([
    ["buildings", "http://local.test/api/buildings", 1],
    ["directory", "http://local.test/api/venues", 2],
    ["detail", "http://local.test/api/venues/poi_1?week=5", 2],
  ])(
    "uses a constant number of data queries for %s",
    async (endpoint, url, expectedDataQueries) => {
      const datasetId = `query-count-${endpoint}`;
      await seedDataset(datasetId);
      await seedVenue(datasetId, {
        venueId: "poi_1",
        title: "Mapped",
        timetableCode: "MAPPED",
      });
      await seedClassAndBlock(datasetId, {
        venueId: "poi_1",
        day: "MON",
        startMinute: 600,
        endMinute: 660,
        weekMask: 16,
        courseCode: "VALID",
        timetableCode: "MAPPED",
      });
      const recorded = recordPreparedQueries(env.DB);

      const response = await app.request(url, {}, { DB: recorded.database });

      expect(response.status).toBe(200);
      const metadataQueries = recorded.queries.filter((query) =>
        query.includes("FROM app_state"),
      );
      const dataQueries = recorded.queries.filter(
        (query) => !query.includes("FROM app_state"),
      );
      expect(metadataQueries).toHaveLength(1);
      expect(dataQueries).toHaveLength(expectedDataQueries);
      expect(recorded.queries).toHaveLength(expectedDataQueries + 1);
    },
  );
});
