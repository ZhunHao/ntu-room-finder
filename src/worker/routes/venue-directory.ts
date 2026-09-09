import { Hono } from "hono";
import { z } from "zod";

import type { VenueDirectoryResponse, VenueType } from "../../contracts/api";
import type { Bindings } from "../env";
import { ApiError } from "../errors";
import { listVenueDirectory } from "../repositories/venues";
import { loadVenueMeta } from "./buildings";

const textFilterSchema = z.string().min(1).max(100);
const positiveIntegerSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().positive().safe());
const venueTypeSchema = z.enum([
  "lecture_theatre",
  "seminar_room",
  "tutorial_room",
]);

function singleton(
  values: string[],
  code:
    | "INVALID_QUERY"
    | "INVALID_BUILDING"
    | "INVALID_TYPE"
    | "INVALID_PAGE"
    | "INVALID_PAGE_SIZE",
  name: string,
): string | undefined {
  if (values.length > 1) {
    throw new ApiError(400, code, `${name} must be provided at most once`);
  }
  return values[0];
}

function parsePositiveInteger(
  value: string | undefined,
  fallback: number,
  code: "INVALID_PAGE" | "INVALID_PAGE_SIZE",
  name: string,
): number {
  const parsed = positiveIntegerSchema.safeParse(value ?? String(fallback));
  if (!parsed.success) {
    throw new ApiError(400, code, `${name} must be a positive integer`);
  }
  return parsed.data;
}

const venueDirectoryRoute = new Hono<{ Bindings: Bindings }>();

venueDirectoryRoute.get("/", async (context) => {
  const query = singleton(context.req.queries("q") ?? [], "INVALID_QUERY", "q");
  if (query !== undefined && !textFilterSchema.safeParse(query).success) {
    throw new ApiError(
      400,
      "INVALID_QUERY",
      "q must be nonempty and at most 100 characters",
    );
  }

  const building = singleton(
    context.req.queries("building") ?? [],
    "INVALID_BUILDING",
    "building",
  );
  if (building !== undefined && !textFilterSchema.safeParse(building).success) {
    throw new ApiError(
      400,
      "INVALID_BUILDING",
      "building must be nonempty and at most 100 characters",
    );
  }

  const typeValue = singleton(
    context.req.queries("type") ?? [],
    "INVALID_TYPE",
    "type",
  );
  const parsedType = venueTypeSchema.safeParse(typeValue);
  if (typeValue !== undefined && !parsedType.success) {
    throw new ApiError(400, "INVALID_TYPE", "type is not supported");
  }

  const page = parsePositiveInteger(
    singleton(context.req.queries("page") ?? [], "INVALID_PAGE", "page"),
    1,
    "INVALID_PAGE",
    "page",
  );
  const requestedPageSize = parsePositiveInteger(
    singleton(
      context.req.queries("pageSize") ?? [],
      "INVALID_PAGE_SIZE",
      "pageSize",
    ),
    50,
    "INVALID_PAGE_SIZE",
    "pageSize",
  );
  const pageSize = Math.min(requestedPageSize, 100);
  if (page - 1 > Math.floor(Number.MAX_SAFE_INTEGER / pageSize)) {
    throw new ApiError(
      400,
      "INVALID_PAGE",
      "page is too large for the requested pageSize",
    );
  }

  const meta = await loadVenueMeta(context.env.DB);
  const { venues, total } = await listVenueDirectory(
    context.env.DB,
    meta.datasetId,
    {
      query,
      building,
      venueType: parsedType.success
        ? (parsedType.data as VenueType)
        : undefined,
      page,
      pageSize,
    },
  );
  const response: VenueDirectoryResponse = {
    meta,
    pagination: { page, pageSize, total },
    venues,
  };
  return context.json(response);
});

export default venueDirectoryRoute;
