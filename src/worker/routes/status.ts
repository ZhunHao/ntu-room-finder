import { Hono } from "hono";
import { z } from "zod";

import type { ApiMeta } from "../../contracts/api";
import type { Bindings } from "../env";
import { ApiError } from "../errors";
import { getCalendarDay, type CalendarDay } from "../repositories/calendar";
import { getActiveDataset } from "../repositories/datasets";

const strictDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    const parsed = new Date(Date.UTC(year!, month! - 1, day));
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() + 1 === month &&
      parsed.getUTCDate() === day
    );
  });

const routeDatasetSchema = z.object({
  datasetId: z.string().min(1),
  acadsem: z.string().regex(/^\d{4};[12]$/),
  sourceTimestamp: z.string().datetime({ offset: true }),
});
const SUPPORTED_WEEKDAYS = new Set(["MON", "TUE", "WED", "THU", "FRI", "SAT"]);

export function parseStrictDate(value: string | undefined): string {
  const result = strictDateSchema.safeParse(value);
  if (!result.success) {
    throw new ApiError(
      400,
      "INVALID_DATE",
      "date must be a valid YYYY-MM-DD date",
    );
  }
  return result.data;
}

function dateBelongsToAcadsem(acadsem: string, date: string): boolean {
  const match = /^(\d{4});([12])$/.exec(acadsem);
  if (match === null) return false;
  const baseYear = Number(match[1]);
  const requestedYear = Number(date.slice(0, 4));
  const requestedMonth = Number(date.slice(5, 7));
  return match[2] === "1"
    ? requestedYear === baseYear && requestedMonth >= 7 && requestedMonth <= 12
    : requestedYear === baseYear + 1 &&
        requestedMonth >= 1 &&
        requestedMonth <= 6;
}

export async function loadStatus(
  db: D1Database,
  date: string,
): Promise<{ meta: ApiMeta; calendarDay: CalendarDay }> {
  let rawDataset;
  try {
    rawDataset = await getActiveDataset(db);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof z.ZodError) {
      throw new ApiError(
        503,
        "DATASET_UNAVAILABLE",
        "The active room dataset metadata is invalid",
      );
    }
    throw error;
  }

  const parsedDataset = routeDatasetSchema.safeParse(rawDataset);
  if (!parsedDataset.success) {
    throw new ApiError(
      503,
      "DATASET_UNAVAILABLE",
      "The active room dataset metadata is invalid",
    );
  }
  const dataset = parsedDataset.data;
  if (!dateBelongsToAcadsem(dataset.acadsem, date)) {
    throw new ApiError(
      503,
      "DATASET_UNAVAILABLE",
      "The active room dataset does not cover the requested semester",
    );
  }

  let calendarDay;
  try {
    calendarDay = await getCalendarDay(db, dataset.datasetId, date);
  } catch (error) {
    if (
      error instanceof z.ZodError &&
      error.issues.every(
        (issue) =>
          issue.path[0] === "weekday" || issue.path[0] === "teaching_week",
      )
    ) {
      throw new ApiError(
        503,
        "CALENDAR_UNAVAILABLE",
        "Calendar coverage is unavailable for the requested date",
      );
    }
    throw error;
  }
  if (calendarDay === null) {
    throw new ApiError(
      503,
      "CALENDAR_UNAVAILABLE",
      "Calendar coverage is unavailable for the requested date",
    );
  }

  if (
    calendarDay.coverageStatus === "supported" &&
    (!SUPPORTED_WEEKDAYS.has(calendarDay.weekday) ||
      calendarDay.teachingWeek === null ||
      calendarDay.teachingWeek < 1 ||
      calendarDay.teachingWeek > 13)
  ) {
    throw new ApiError(
      503,
      "CALENDAR_UNAVAILABLE",
      "Calendar coverage is unavailable for the requested date",
    );
  }

  return {
    meta: {
      datasetId: dataset.datasetId,
      acadsem: dataset.acadsem,
      sourceTimestamp: dataset.sourceTimestamp,
      basis: "class_timetable",
    },
    calendarDay,
  };
}

const statusRoute = new Hono<{ Bindings: Bindings }>();

statusRoute.get("/", async (context) => {
  const dateValues = context.req.queries("date") ?? [];
  if (dateValues.length !== 1) {
    throw new ApiError(
      400,
      "INVALID_DATE",
      "date must be provided exactly once",
    );
  }
  const date = parseStrictDate(dateValues[0]);
  const { meta, calendarDay } = await loadStatus(context.env.DB, date);
  return context.json({ meta, ...calendarDay });
});

export default statusRoute;
