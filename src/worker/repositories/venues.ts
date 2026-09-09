import { z } from "zod";
import type { VenueSummary } from "../../contracts/api";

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
