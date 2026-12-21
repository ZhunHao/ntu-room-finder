import { Hono } from "hono";
import { z } from "zod";

import type { VenueType } from "../../contracts/api";
import type { Bindings } from "../env";
import { ApiError } from "../errors";
import { cacheAvailabilitySchedule } from "../availability-cache";
import {
  findAvailableVenues,
  loadAvailabilitySchedule,
} from "../repositories/venues";
import { loadStatus, parseStrictDate } from "./status";

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/);
const durationSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().positive().multipleOf(10).max(1440));
const buildingSchema = z.string().min(1).max(100);
const venueTypeSchema = z.enum([
  "lecture_theatre",
  "seminar_room",
  "tutorial_room",
]);
const MAX_BUILDING_FILTERS = 20;
const MAX_VENUE_TYPE_FILTERS = 3;

// Building a formatter costs about 17 times as much as using one, and
// formatting has no state, so every request shares this one.
const singaporeClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Singapore",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function resolveSingaporeNow(now: Date): {
  date: string;
  start: string;
  startMinute: number;
} {
  const parts = singaporeClock.formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  const year = value("year");
  const month = value("month");
  const day = value("day");
  const hour = value("hour");
  const minute = value("minute");
  if ([year, month, day, hour, minute].some((part) => part === undefined)) {
    throw new Error("Unable to resolve Singapore time");
  }
  return {
    date: `${year}-${month}-${day}`,
    start: `${hour}:${minute}`,
    startMinute: Number(hour) * 60 + Number(minute),
  };
}

function singleton(
  values: string[],
  code: "INVALID_DATE" | "INVALID_START" | "INVALID_DURATION",
  message: string,
): string | undefined {
  if (values.length > 1) throw new ApiError(400, code, message);
  return values[0];
}

const availableRoute = new Hono<{ Bindings: Bindings }>();

availableRoute.get("/", async (context) => {
  context.header("Cache-Control", "no-store");
  const dateValue = singleton(
    context.req.queries("date") ?? [],
    "INVALID_DATE",
    "date must be provided at most once",
  );
  const startValue = singleton(
    context.req.queries("start") ?? [],
    "INVALID_START",
    "start must be provided at most once",
  );
  const durationValue = singleton(
    context.req.queries("duration") ?? [],
    "INVALID_DURATION",
    "duration must be provided at most once",
  );

  if (dateValue === undefined && startValue !== undefined) {
    throw new ApiError(
      400,
      "INVALID_DATE",
      "date and start must be provided together",
    );
  }
  if (dateValue !== undefined && startValue === undefined) {
    throw new ApiError(
      400,
      "INVALID_START",
      "date and start must be provided together",
    );
  }

  let date: string;
  let start: string;
  let startMinute: number;
  const nowMode = dateValue === undefined;
  if (nowMode) {
    ({ date, start, startMinute } = resolveSingaporeNow(new Date()));
  } else {
    date = parseStrictDate(dateValue);
    const parsedStart = timeSchema.safeParse(startValue);
    if (!parsedStart.success) {
      throw new ApiError(
        400,
        "INVALID_START",
        "start must be a valid HH:MM time",
      );
    }
    start = parsedStart.data;
    const [hours, minutes] = start.split(":").map(Number);
    startMinute = hours! * 60 + minutes!;
    if (startMinute % 10 !== 0) {
      throw new ApiError(
        400,
        "INVALID_START",
        "start must align to 10-minute increments",
      );
    }
  }

  const parsedDuration = durationSchema.safeParse(durationValue ?? "30");
  if (!parsedDuration.success) {
    throw new ApiError(
      400,
      "INVALID_DURATION",
      "duration must be a positive 10-minute increment that does not cross midnight",
    );
  }
  const duration = parsedDuration.data;
  const crossesMidnight = startMinute + duration > 1440;
  if (crossesMidnight && !nowMode) {
    throw new ApiError(
      400,
      "INVALID_DURATION",
      "duration must be a positive 10-minute increment that does not cross midnight",
    );
  }

  const buildings = [...new Set(context.req.queries("building") ?? [])];
  if (!buildings.every((value) => buildingSchema.safeParse(value).success)) {
    throw new ApiError(
      400,
      "INVALID_BUILDING",
      "building filters must be nonempty and at most 100 characters",
    );
  }
  if (buildings.length > MAX_BUILDING_FILTERS) {
    throw new ApiError(
      400,
      "INVALID_BUILDING",
      `at most ${MAX_BUILDING_FILTERS} unique building filters are allowed`,
    );
  }
  const typeValues = [...new Set(context.req.queries("type") ?? [])];
  if (typeValues.length > MAX_VENUE_TYPE_FILTERS) {
    throw new ApiError(
      400,
      "INVALID_TYPE",
      `at most ${MAX_VENUE_TYPE_FILTERS} unique type filters are allowed`,
    );
  }
  const parsedTypes = z.array(venueTypeSchema).safeParse(typeValues);
  if (!parsedTypes.success) {
    throw new ApiError(
      400,
      "INVALID_TYPE",
      "type contains an unsupported venue type",
    );
  }

  const { meta, calendarDay } = await loadStatus(context.env.DB, date);
  if (
    calendarDay.coverageStatus === "unsupported" ||
    calendarDay.teachingWeek === null
  ) {
    return context.json({
      meta,
      date,
      start,
      duration,
      coverageStatus: "unsupported" as const,
      venues: [],
    });
  }

  if (crossesMidnight) {
    return context.json({
      meta,
      date,
      start,
      duration,
      coverageStatus: "supported" as const,
      venues: [],
    });
  }

  const teachingWeek = calendarDay.teachingWeek;
  const { schedule, cache } = await cacheAvailabilitySchedule(
    context.req.url,
    { meta, weekday: calendarDay.weekday, teachingWeek },
    context.executionCtx,
    () =>
      loadAvailabilitySchedule(
        context.env.DB,
        meta.datasetId,
        calendarDay.weekday,
        teachingWeek,
      ),
  );
  const venues = findAvailableVenues(
    schedule,
    startMinute,
    startMinute + duration,
    { buildings, venueTypes: parsedTypes.data as VenueType[] },
  );
  context.header("X-Availability-Cache", cache);
  return context.json({
    meta,
    date,
    start,
    duration,
    coverageStatus: "supported" as const,
    venues,
  });
});

export default availableRoute;
