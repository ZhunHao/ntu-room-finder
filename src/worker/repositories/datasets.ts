import { z } from "zod";
import { ApiError } from "../errors";

export type ActiveDataset = {
  datasetId: string;
  acadsem: string;
  sourceTimestamp: string;
};

const activeDatasetRowSchema = z.object({
  dataset_id: z.string(),
  acadsem: z.string(),
  source_timestamp: z.string(),
});

const ACTIVE_DATASET = `SELECT
        dataset_versions.dataset_id,
        dataset_versions.acadsem,
        dataset_versions.source_timestamp`;
const ACTIVE_DATASET_SOURCE = `FROM app_state
      JOIN dataset_versions
        ON dataset_versions.dataset_id = app_state.value
       AND dataset_versions.state = 'active'`;
const ACTIVE_DATASET_KEY = "WHERE app_state.key = 'active_dataset_id'";

function toActiveDataset(
  rawRow: Record<string, unknown> | null,
): ActiveDataset {
  if (rawRow === null) {
    throw new ApiError(
      503,
      "DATASET_UNAVAILABLE",
      "No active room dataset is available",
    );
  }

  const row = activeDatasetRowSchema.parse(rawRow);

  return {
    datasetId: row.dataset_id,
    acadsem: row.acadsem,
    sourceTimestamp: row.source_timestamp,
  };
}

export async function getActiveDataset(db: D1Database): Promise<ActiveDataset> {
  return toActiveDataset(
    await db
      .prepare(
        `${ACTIVE_DATASET} ${ACTIVE_DATASET_SOURCE} ${ACTIVE_DATASET_KEY}`,
      )
      .first(),
  );
}

/** Reads the active dataset and its raw calendar row for a date in one round trip. */
export async function getActiveDatasetWithCalendarRow(
  db: D1Database,
  date: string,
): Promise<{
  dataset: ActiveDataset;
  calendarRow: Record<string, unknown> | null;
}> {
  const rawRow = await db
    .prepare(
      `${ACTIVE_DATASET},
        calendar_days.date AS calendar_date,
        calendar_days.weekday,
        calendar_days.teaching_week,
        calendar_days.period_type,
        calendar_days.coverage_status
      ${ACTIVE_DATASET_SOURCE}
      LEFT JOIN calendar_days
        ON calendar_days.dataset_id = dataset_versions.dataset_id
       AND calendar_days.date = ?
      ${ACTIVE_DATASET_KEY}`,
    )
    .bind(date)
    .first();
  const dataset = toActiveDataset(rawRow);
  // The joined date is never NULL for a matching row: it equals the bound date.
  if (rawRow!.calendar_date === null) return { dataset, calendarRow: null };
  const { weekday, teaching_week, period_type, coverage_status } = rawRow!;
  return {
    dataset,
    calendarRow: {
      date: rawRow!.calendar_date,
      weekday,
      teaching_week,
      period_type,
      coverage_status,
    },
  };
}
