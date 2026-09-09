import { z } from "zod";
import type { CoverageStatus } from "../../contracts/api";

export type CalendarDay = {
  date: string;
  weekday: string;
  teachingWeek: number | null;
  periodType: string;
  coverageStatus: CoverageStatus;
};

const calendarDayRowSchema = z.object({
  date: z.string(),
  weekday: z.enum(["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]),
  teaching_week: z.number().int().nullable(),
  period_type: z.string(),
  coverage_status: z.enum(["supported", "unsupported"]),
});

export async function getCalendarDay(
  db: D1Database,
  datasetId: string,
  date: string,
): Promise<CalendarDay | null> {
  const rawRow = await db
    .prepare(
      `SELECT date, weekday, teaching_week, period_type, coverage_status
       FROM calendar_days
       WHERE dataset_id = ?
         AND date = ?`,
    )
    .bind(datasetId, date)
    .first();

  if (rawRow === null) {
    return null;
  }

  const row = calendarDayRowSchema.parse(rawRow);

  return {
    date: row.date,
    weekday: row.weekday,
    teachingWeek: row.teaching_week,
    periodType: row.period_type,
    coverageStatus: row.coverage_status,
  };
}
