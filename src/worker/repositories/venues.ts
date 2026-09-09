import type { VenueSummary, VenueType } from "../../contracts/api";

type VenueRow = {
  venue_id: string;
  timetable_code: string | null;
  title: string;
  building_name: string | null;
  floor_name: string | null;
  lat: number;
  lng: number;
  venue_type: VenueType;
};

export async function listVenues(
  db: D1Database,
  datasetId: string,
): Promise<VenueSummary[]> {
  const { results } = await db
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
      LEFT JOIN venue_aliases
        ON venue_aliases.dataset_id = venues.dataset_id
       AND venue_aliases.venue_id = venues.venue_id
      WHERE venues.dataset_id = ?
      ORDER BY venues.venue_id, venue_aliases.timetable_code`,
    )
    .bind(datasetId)
    .all<VenueRow>();

  const venuesById = new Map<string, VenueSummary>();

  for (const row of results) {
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

    if (row.timetable_code !== null) {
      venue.timetableCodes.push(row.timetable_code);
    }
  }

  return [...venuesById.values()];
}
