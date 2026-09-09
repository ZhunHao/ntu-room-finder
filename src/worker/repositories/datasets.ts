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

export async function getActiveDataset(db: D1Database): Promise<ActiveDataset> {
  const rawRow = await db
    .prepare(
      `SELECT
        dataset_versions.dataset_id,
        dataset_versions.acadsem,
        dataset_versions.source_timestamp
      FROM app_state
      JOIN dataset_versions
        ON dataset_versions.dataset_id = app_state.value
       AND dataset_versions.state = 'active'
      WHERE app_state.key = 'active_dataset_id'`,
    )
    .first();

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
