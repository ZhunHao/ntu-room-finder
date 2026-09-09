import { z } from "zod";
import type {
  AvailableVenue,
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

  const rows = rawRows.map((row) => venueRowSchema.parse(row));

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

  return [...venuesById.values()];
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
