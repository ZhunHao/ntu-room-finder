import { z } from "zod";
import type {
  AvailableVenue,
  BuildingSummary,
  CourseReference,
  VenueScheduleBlock,
  VenueSummary,
  VenueType,
} from "../../contracts/api";

const venueRowSchema = z.object({
  venue_id: z.string(),
  timetable_code: z.string(),
  title: z.string(),
  building_name: z.string().nullable(),
  floor_name: z.string().nullable(),
  lat: z.number().finite(),
  lng: z.number().finite(),
  venue_type: z.enum(["lecture_theatre", "seminar_room", "tutorial_room"]),
});

function aggregateVenueRows(
  rows: Array<z.infer<typeof venueRowSchema>>,
): VenueSummary[] {
  const venuesById = new Map<string, VenueSummary>();

  for (const row of rows) {
    let venue = venuesById.get(row.venue_id);

    if (venue === undefined) {
      venue = {
        venueId: row.venue_id,
        timetableCodes: [],
        title: row.title,
        buildingName: row.building_name,
        floorName: row.floor_name,
        lat: row.lat,
        lng: row.lng,
        venueType: row.venue_type,
      };
      venuesById.set(row.venue_id, venue);
    }

    if (!venue.timetableCodes.includes(row.timetable_code)) {
      venue.timetableCodes.push(row.timetable_code);
    }
  }

  const venues = [...venuesById.values()];
  for (const venue of venues) venue.timetableCodes.sort();
  return venues;
}

export async function listVenues(
  db: D1Database,
  datasetId: string,
): Promise<VenueSummary[]> {
  const { results: rawRows } = await db
    .prepare(
      `SELECT
        venues.venue_id,
        venue_aliases.timetable_code,
        venues.title,
        venues.building_name,
        venues.floor_name,
        venues.lat,
        venues.lng,
        venues.venue_type
      FROM venue_aliases
      JOIN venues
        ON venues.dataset_id = venue_aliases.dataset_id
       AND venues.venue_id = venue_aliases.venue_id
      WHERE venue_aliases.dataset_id = ?
      ORDER BY venues.venue_id, venue_aliases.timetable_code`,
    )
    .bind(datasetId)
    .all();

  return aggregateVenueRows(rawRows.map((row) => venueRowSchema.parse(row)));
}

const buildingRowSchema = z.object({
  name: z.string(),
  venue_count: z.number().int().nonnegative(),
});

export async function listBuildings(
  db: D1Database,
  datasetId: string,
): Promise<BuildingSummary[]> {
  const { results: rawRows } = await db
    .prepare(
      `SELECT
        venues.building_name AS name,
        COUNT(*) AS venue_count
      FROM venues
      WHERE venues.dataset_id = ?
        AND venues.building_name IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM venue_aliases
          WHERE venue_aliases.dataset_id = venues.dataset_id
            AND venue_aliases.venue_id = venues.venue_id
        )
      GROUP BY venues.building_name
      ORDER BY venues.building_name COLLATE NOCASE, venues.building_name`,
    )
    .bind(datasetId)
    .all();

  return rawRows.map((rawRow) => {
    const row = buildingRowSchema.parse(rawRow);
    return { name: row.name, venueCount: row.venue_count };
  });
}

export type VenueDirectoryFilters = {
  query?: string;
  building?: string;
  venueType?: VenueType;
  page: number;
  pageSize: number;
};

export type VenueDirectoryResult = {
  venues: VenueSummary[];
  total: number;
};

const countRowSchema = z.object({ total: z.number().int().nonnegative() });

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function buildDirectoryConditions(filters: VenueDirectoryFilters): {
  sql: string;
  bindings: Array<string | number>;
} {
  const conditions = [
    "venues.dataset_id = ?",
    `EXISTS (
      SELECT 1
      FROM venue_aliases AS mapped_aliases
      WHERE mapped_aliases.dataset_id = venues.dataset_id
        AND mapped_aliases.venue_id = venues.venue_id
    )`,
  ];
  const bindings: Array<string | number> = [];

  if (filters.query !== undefined) {
    const pattern = `%${escapeLike(filters.query)}%`;
    conditions.push(
      `(venues.title LIKE ? ESCAPE '\\' COLLATE NOCASE
        OR COALESCE(venues.identifier, '') LIKE ? ESCAPE '\\' COLLATE NOCASE
        OR COALESCE(venues.building_name, '') LIKE ? ESCAPE '\\' COLLATE NOCASE
        OR EXISTS (
          SELECT 1
          FROM venue_aliases AS search_aliases
          WHERE search_aliases.dataset_id = venues.dataset_id
            AND search_aliases.venue_id = venues.venue_id
            AND search_aliases.timetable_code LIKE ? ESCAPE '\\' COLLATE NOCASE
        ))`,
    );
    bindings.push(pattern, pattern, pattern, pattern);
  }
  if (filters.building !== undefined) {
    conditions.push("venues.building_name = ?");
    bindings.push(filters.building);
  }
  if (filters.venueType !== undefined) {
    conditions.push("venues.venue_type = ?");
    bindings.push(filters.venueType);
  }

  return { sql: conditions.join("\n        AND "), bindings };
}

export async function listVenueDirectory(
  db: D1Database,
  datasetId: string,
  filters: VenueDirectoryFilters,
): Promise<VenueDirectoryResult> {
  const { sql: conditions, bindings } = buildDirectoryConditions(filters);
  const countRaw = await db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM venues
       WHERE ${conditions}`,
    )
    .bind(datasetId, ...bindings)
    .first();
  const { total } = countRowSchema.parse(countRaw);

  const offset = (filters.page - 1) * filters.pageSize;
  const { results: rawRows } = await db
    .prepare(
      `WITH venue_page AS (
        SELECT
          venues.dataset_id,
          venues.venue_id,
          venues.title,
          venues.building_name,
          venues.floor_name,
          venues.lat,
          venues.lng,
          venues.venue_type
        FROM venues
        WHERE ${conditions}
        ORDER BY
          venues.title COLLATE NOCASE,
          venues.title,
          COALESCE(venues.building_name, '') COLLATE NOCASE,
          COALESCE(venues.building_name, ''),
          venues.venue_id
        LIMIT ? OFFSET ?
      )
      SELECT
        venue_page.venue_id,
        venue_aliases.timetable_code,
        venue_page.title,
        venue_page.building_name,
        venue_page.floor_name,
        venue_page.lat,
        venue_page.lng,
        venue_page.venue_type
      FROM venue_page
      JOIN venue_aliases
        ON venue_aliases.dataset_id = venue_page.dataset_id
       AND venue_aliases.venue_id = venue_page.venue_id
      ORDER BY
        venue_page.title COLLATE NOCASE,
        venue_page.title,
        COALESCE(venue_page.building_name, '') COLLATE NOCASE,
        COALESCE(venue_page.building_name, ''),
        venue_page.venue_id,
        venue_aliases.timetable_code`,
    )
    .bind(datasetId, ...bindings, filters.pageSize, offset)
    .all();

  return {
    total,
    venues: aggregateVenueRows(
      rawRows.map((rawRow) => venueRowSchema.parse(rawRow)),
    ),
  };
}

export async function getMappedVenue(
  db: D1Database,
  datasetId: string,
  venueId: string,
): Promise<VenueSummary | null> {
  const { results: rawRows } = await db
    .prepare(
      `SELECT
        venues.venue_id,
        venue_aliases.timetable_code,
        venues.title,
        venues.building_name,
        venues.floor_name,
        venues.lat,
        venues.lng,
        venues.venue_type
      FROM venues
      JOIN venue_aliases
        ON venue_aliases.dataset_id = venues.dataset_id
       AND venue_aliases.venue_id = venues.venue_id
      WHERE venues.dataset_id = ?
        AND venues.venue_id = ?`,
    )
    .bind(datasetId, venueId)
    .all();

  const venues = aggregateVenueRows(
    rawRows.map((rawRow) => venueRowSchema.parse(rawRow)),
  );
  return venues[0] ?? null;
}

const scheduleRowSchema = z.union([
  z.object({
    occupancy_fingerprint: z.string(),
    block_venue_id: z.string(),
    day: z.enum(["MON", "TUE", "WED", "THU", "FRI", "SAT"]),
    block_start_minute: z.number().int().min(0).max(1439),
    block_end_minute: z.number().int().min(1).max(1440),
    block_week_mask: z.number().int().min(1).max(8191),
    source_class_fingerprint: z.string(),
    class_fingerprint: z.string(),
    course_code: z.string(),
    class_index: z.string(),
    class_type: z.string(),
    class_group: z.string(),
    class_day: z.enum(["MON", "TUE", "WED", "THU", "FRI", "SAT"]),
    timetable_code: z.string(),
    original_remark: z.string(),
    class_start_minute: z.number().int().min(0).max(1439),
    class_end_minute: z.number().int().min(1).max(1440),
    class_week_mask: z.number().int().min(1).max(8191),
    source_venue_id: z.string().nullable(),
  }),
  z.object({
    occupancy_fingerprint: z.string(),
    block_venue_id: z.string(),
    day: z.enum(["MON", "TUE", "WED", "THU", "FRI", "SAT"]),
    block_start_minute: z.number().int().min(0).max(1439),
    block_end_minute: z.number().int().min(1).max(1440),
    block_week_mask: z.number().int().min(1).max(8191),
    source_class_fingerprint: z.null(),
    class_fingerprint: z.null(),
    course_code: z.null(),
    class_index: z.null(),
    class_type: z.null(),
    class_group: z.null(),
    class_day: z.null(),
    timetable_code: z.null(),
    original_remark: z.null(),
    class_start_minute: z.null(),
    class_end_minute: z.null(),
    class_week_mask: z.null(),
    source_venue_id: z.null(),
  }),
]);

export type VenueScheduleRecord = {
  day: "MON" | "TUE" | "WED" | "THU" | "FRI" | "SAT";
  block: VenueScheduleBlock;
};

export async function listVenueSchedule(
  db: D1Database,
  datasetId: string,
  venueId: string,
  teachingWeek: number,
): Promise<VenueScheduleRecord[]> {
  const weekBit = 2 ** (teachingWeek - 1);
  const { results: rawRows } = await db
    .prepare(
      `SELECT
        occupancy_blocks.fingerprint AS occupancy_fingerprint,
        occupancy_blocks.venue_id AS block_venue_id,
        occupancy_blocks.day,
        occupancy_blocks.start_minute AS block_start_minute,
        occupancy_blocks.end_minute AS block_end_minute,
        occupancy_blocks.week_mask AS block_week_mask,
        occupancy_sources.class_fingerprint AS source_class_fingerprint,
        class_meetings.fingerprint AS class_fingerprint,
        class_meetings.course_code,
        class_meetings.class_index,
        class_meetings.class_type,
        class_meetings.class_group,
        class_meetings.day AS class_day,
        class_meetings.timetable_code,
        class_meetings.original_remark,
        class_meetings.start_minute AS class_start_minute,
        class_meetings.end_minute AS class_end_minute,
        class_meetings.week_mask AS class_week_mask,
        source_alias.venue_id AS source_venue_id
      FROM occupancy_blocks
      LEFT JOIN occupancy_sources
        ON occupancy_sources.dataset_id = occupancy_blocks.dataset_id
       AND occupancy_sources.occupancy_fingerprint = occupancy_blocks.fingerprint
      LEFT JOIN class_meetings
        ON class_meetings.dataset_id = occupancy_sources.dataset_id
       AND class_meetings.fingerprint = occupancy_sources.class_fingerprint
      LEFT JOIN venue_aliases AS source_alias
        ON source_alias.dataset_id = class_meetings.dataset_id
       AND source_alias.timetable_code = class_meetings.timetable_code
      WHERE occupancy_blocks.dataset_id = ?
        AND occupancy_blocks.venue_id = ?
      ORDER BY
        CASE occupancy_blocks.day
          WHEN 'MON' THEN 1 WHEN 'TUE' THEN 2 WHEN 'WED' THEN 3
          WHEN 'THU' THEN 4 WHEN 'FRI' THEN 5 WHEN 'SAT' THEN 6
        END,
        occupancy_blocks.start_minute,
        occupancy_blocks.end_minute,
        occupancy_blocks.fingerprint,
        class_meetings.course_code,
        class_meetings.class_index,
        class_meetings.class_type,
        class_meetings.class_group,
        class_meetings.fingerprint`,
    )
    .bind(datasetId, venueId)
    .all();

  const rows = rawRows.map((rawRow) => scheduleRowSchema.parse(rawRow));
  const validatedRows = rows.map((row) => {
    if (row.block_start_minute >= row.block_end_minute) {
      throw new Error("Invalid occupancy block interval");
    }
    if (row.class_fingerprint === null) {
      throw new Error("Occupancy block has no valid source");
    }
    const expectedOccupancyFingerprint = [
      row.block_venue_id,
      row.day,
      row.block_start_minute,
      row.block_end_minute,
      row.block_week_mask,
    ].join("|");
    const expectedClassFingerprint = [
      row.course_code,
      row.class_index,
      row.class_type,
      row.class_group,
      row.class_day,
      row.class_start_minute,
      row.class_end_minute,
      row.timetable_code,
      row.class_week_mask,
    ].join("|");
    if (
      row.block_venue_id !== venueId ||
      row.occupancy_fingerprint !== expectedOccupancyFingerprint ||
      row.source_class_fingerprint !== row.class_fingerprint ||
      row.class_fingerprint !== expectedClassFingerprint ||
      row.source_venue_id !== venueId ||
      row.class_start_minute >= row.class_end_minute ||
      row.class_day !== row.day ||
      row.class_start_minute !== row.block_start_minute ||
      row.class_end_minute !== row.block_end_minute ||
      row.class_week_mask !== row.block_week_mask
    ) {
      throw new Error("Invalid occupancy source integrity");
    }
    return row;
  });

  const blocks = new Map<string, VenueScheduleRecord>();
  const courseRefKeys = new Map<string, Set<string>>();
  for (const row of validatedRows) {
    if ((row.block_week_mask & weekBit) === 0) continue;

    let record = blocks.get(row.occupancy_fingerprint);
    if (record === undefined) {
      record = {
        day: row.day,
        block: {
          occupancyFingerprint: row.occupancy_fingerprint,
          startMinute: row.block_start_minute,
          endMinute: row.block_end_minute,
          courseRefs: [],
        },
      };
      blocks.set(row.occupancy_fingerprint, record);
      courseRefKeys.set(row.occupancy_fingerprint, new Set());
    }
    const courseRef: CourseReference = {
      courseCode: row.course_code,
      classIndex: row.class_index,
      classType: row.class_type,
      classGroup: row.class_group,
      timetableCode: row.timetable_code,
      originalRemark: row.original_remark,
      startMinute: row.class_start_minute,
      endMinute: row.class_end_minute,
    };
    const courseRefKey = JSON.stringify(courseRef);
    const seenKeys = courseRefKeys.get(row.occupancy_fingerprint)!;
    if (!seenKeys.has(courseRefKey)) {
      seenKeys.add(courseRefKey);
      record.block.courseRefs.push(courseRef);
    }
  }

  return [...blocks.values()];
}

export type AvailabilityFilters = {
  buildings: string[];
  venueTypes: VenueType[];
};

const availableVenueRowSchema = venueRowSchema.extend({
  next_booking_minute: z.number().int().nullable(),
});

export async function listAvailableVenues(
  db: D1Database,
  datasetId: string,
  weekday: string,
  teachingWeek: number,
  requestedStart: number,
  requestedEnd: number,
  filters: AvailabilityFilters,
): Promise<AvailableVenue[]> {
  const conditions = ["venue_aliases.dataset_id = request.dataset_id"];
  const filterBindings: Array<string | number> = [];

  if (filters.buildings.length > 0) {
    conditions.push(
      `venues.building_name IN (${filters.buildings.map(() => "?").join(", ")})`,
    );
    filterBindings.push(...filters.buildings);
  }

  if (filters.venueTypes.length > 0) {
    conditions.push(
      `venues.venue_type IN (${filters.venueTypes.map(() => "?").join(", ")})`,
    );
    filterBindings.push(...filters.venueTypes);
  }

  conditions.push(
    `NOT EXISTS (
      SELECT 1
      FROM occupancy_blocks AS invalid
      WHERE invalid.dataset_id = venues.dataset_id
        AND invalid.venue_id = venues.venue_id
        AND (
          typeof(invalid.day) != 'text'
          OR invalid.day NOT IN ('MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT')
          OR typeof(invalid.start_minute) != 'integer'
          OR invalid.start_minute < 0
          OR invalid.start_minute > 1439
          OR typeof(invalid.end_minute) != 'integer'
          OR invalid.end_minute < 1
          OR invalid.end_minute > 1440
          OR invalid.start_minute >= invalid.end_minute
          OR typeof(invalid.week_mask) != 'integer'
          OR invalid.week_mask < 1
          OR invalid.week_mask > 8191
        )
    )`,
  );

  conditions.push(
    `NOT EXISTS (
      SELECT 1
      FROM occupancy_blocks AS conflicts
      WHERE conflicts.dataset_id = venues.dataset_id
        AND conflicts.venue_id = venues.venue_id
        AND conflicts.day = request.weekday
        AND conflicts.start_minute < request.requested_end
        AND conflicts.end_minute > request.requested_start
        AND (conflicts.week_mask & request.week_bit) != 0
    )`,
  );

  const weekBit = 2 ** (teachingWeek - 1);
  const { results: rawRows } = await db
    .prepare(
      `WITH request(
        dataset_id, weekday, requested_start, requested_end, week_bit
      ) AS (VALUES (?, ?, ?, ?, ?))
      SELECT
        venues.venue_id,
        venue_aliases.timetable_code,
        venues.title,
        venues.building_name,
        venues.floor_name,
        venues.lat,
        venues.lng,
        venues.venue_type,
        (
          SELECT MIN(later.start_minute)
          FROM occupancy_blocks AS later
          WHERE later.dataset_id = venues.dataset_id
            AND later.venue_id = venues.venue_id
            AND later.day = request.weekday
            AND later.start_minute >= request.requested_end
            AND (later.week_mask & request.week_bit) != 0
        ) AS next_booking_minute
      FROM request
      JOIN venue_aliases
        ON venue_aliases.dataset_id = request.dataset_id
      JOIN venues
        ON venues.dataset_id = venue_aliases.dataset_id
       AND venues.venue_id = venue_aliases.venue_id
      WHERE ${conditions.join("\n        AND ")}
      ORDER BY venues.venue_id, venue_aliases.timetable_code`,
    )
    .bind(
      datasetId,
      weekday,
      requestedStart,
      requestedEnd,
      weekBit,
      ...filterBindings,
    )
    .all();

  const rows = rawRows.map((row) => availableVenueRowSchema.parse(row));
  const venuesById = new Map<string, AvailableVenue>();

  for (const row of rows) {
    let venue = venuesById.get(row.venue_id);
    if (venue === undefined) {
      venue = {
        venueId: row.venue_id,
        timetableCodes: [],
        title: row.title,
        buildingName: row.building_name,
        floorName: row.floor_name,
        lat: row.lat,
        lng: row.lng,
        venueType: row.venue_type,
        nextBookingMinute: row.next_booking_minute,
        remainingMinutes:
          row.next_booking_minute === null
            ? null
            : row.next_booking_minute - requestedStart,
      };
      venuesById.set(row.venue_id, venue);
    }

    if (!venue.timetableCodes.includes(row.timetable_code)) {
      venue.timetableCodes.push(row.timetable_code);
    }
  }

  return [...venuesById.values()].sort((left, right) => {
    if (left.remainingMinutes === null && right.remainingMinutes !== null)
      return -1;
    if (left.remainingMinutes !== null && right.remainingMinutes === null)
      return 1;
    if (left.remainingMinutes !== null && right.remainingMinutes !== null) {
      const gapOrder = right.remainingMinutes - left.remainingMinutes;
      if (gapOrder !== 0) return gapOrder;
    }
    return (
      (left.buildingName ?? "").localeCompare(right.buildingName ?? "") ||
      left.title.localeCompare(right.title) ||
      left.venueId.localeCompare(right.venueId)
    );
  });
}
