import { ApiError } from "../errors";

export type ActiveDataset = {
  datasetId: string;
  acadsem: string;
  sourceTimestamp: string;
};

type ActiveDatasetRow = {
  dataset_id: string;
  acadsem: string;
  source_timestamp: string;
};

export async function getActiveDataset(db: D1Database): Promise<ActiveDataset> {
  const row = await db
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
    .first<ActiveDatasetRow>();

  if (row === null) {
    throw new ApiError(
      503,
      "DATASET_UNAVAILABLE",
      "No active room dataset is available",
    );
  }

  return {
    datasetId: row.dataset_id,
    acadsem: row.acadsem,
    sourceTimestamp: row.source_timestamp,
  };
}
