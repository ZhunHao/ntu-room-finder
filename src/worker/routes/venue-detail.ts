import { Hono } from "hono";

import type {
  VenueDetailResponse,
  VenueScheduleDay,
} from "../../contracts/api";
import type { Bindings } from "../env";
import { ApiError } from "../errors";
import { getMappedVenue, listVenueSchedule } from "../repositories/venues";
import { loadVenueMeta } from "./buildings";

const weekdays = ["MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;

function parseTeachingWeek(values: string[]): number {
  if (values.length !== 1 || !/^(?:[1-9]|1[0-3])$/.test(values[0] ?? "")) {
    throw new ApiError(
      400,
      "INVALID_WEEK",
      "week must be provided exactly once as an integer from 1 to 13",
    );
  }
  return Number(values[0]);
}

const venueDetailRoute = new Hono<{ Bindings: Bindings }>();

venueDetailRoute.get("/:id", async (context) => {
  const week = parseTeachingWeek(context.req.queries("week") ?? []);
  const meta = await loadVenueMeta(context.env.DB);
  const venue = await getMappedVenue(
    context.env.DB,
    meta.datasetId,
    context.req.param("id"),
  );
  if (venue === null) {
    throw new ApiError(404, "VENUE_NOT_FOUND", "Venue not found");
  }

  const records = await listVenueSchedule(
    context.env.DB,
    meta.datasetId,
    venue.venueId,
    week,
  );
  const schedule: VenueScheduleDay[] = weekdays.map((day) => ({
    day,
    blocks: records
      .filter((record) => record.day === day)
      .map((record) => record.block),
  }));
  const response: VenueDetailResponse = { meta, week, venue, schedule };
  return context.json(response);
});

export default venueDetailRoute;
