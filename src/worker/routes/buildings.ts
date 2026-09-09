import { Hono } from "hono";
import { z } from "zod";

import type { ApiMeta, BuildingsResponse } from "../../contracts/api";
import type { Bindings } from "../env";
import { ApiError } from "../errors";
import { getActiveDataset } from "../repositories/datasets";
import { listBuildings } from "../repositories/venues";

const activeDatasetSchema = z.object({
  datasetId: z.string().min(1),
  acadsem: z.string().regex(/^\d{4};[12]$/),
  sourceTimestamp: z.string().datetime({ offset: true }),
});

export async function loadVenueMeta(db: D1Database): Promise<ApiMeta> {
  try {
    const dataset = activeDatasetSchema.parse(await getActiveDataset(db));
    return {
      datasetId: dataset.datasetId,
      acadsem: dataset.acadsem,
      sourceTimestamp: dataset.sourceTimestamp,
      basis: "class_timetable",
    };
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
}

const buildingsRoute = new Hono<{ Bindings: Bindings }>();

buildingsRoute.get("/", async (context) => {
  const meta = await loadVenueMeta(context.env.DB);
  const buildings = await listBuildings(context.env.DB, meta.datasetId);
  const response: BuildingsResponse = { meta, buildings };
  return context.json(response);
});

export default buildingsRoute;
