import type { CoverageStatus } from "../../contracts/api";

export type CalendarDay = {
  date: string;
  weekday: string;
  teachingWeek: number | null;
  periodType: string;
  coverageStatus: CoverageStatus;
};

type CalendarDayRow = {
  date: string;
  weekday: string;
  teaching_week: number | null;
  period_type: string;
  coverage_status: CoverageStatus;
};

export async function getCalendarDay(
  db: D1Database,
  datasetId: string,
  date: string,
): Promise<CalendarDay | null> {
  const row = await db
    .prepare(
      `SELECT date, weekday, teaching_week, period_type, coverage_status
       FROM calendar_days
       WHERE dataset_id = ?
         AND date = ?`,
    )
    .bind(datasetId, date)
    .first<CalendarDayRow>();

  if (row === null) {
    return null;
  }

  return {
    date: row.date,
    weekday: row.weekday,
    teachingWeek: row.teaching_week,
    periodType: row.period_type,
    coverageStatus: row.coverage_status,
  };
}
