import type {
  AvailableVenuesResponse,
  BuildingsResponse,
  StatusResponse,
  VenueDetailResponse,
  VenueDirectoryResponse,
  VenueType,
} from "../../contracts/api";
import { serializeFinderQuery, type FinderQuery } from "../state/finderQuery";

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function request<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (
      signal?.aborted ||
      (error instanceof DOMException && error.name === "AbortError")
    )
      throw error;
    throw new ApiClientError(
      response.status,
      response.ok ? "INVALID_RESPONSE" : "HTTP_ERROR",
      response.ok
        ? "The server returned an invalid response"
        : "Unable to load room data",
    );
  }
  if (!response.ok) {
    const error =
      typeof body === "object" && body !== null && "error" in body
        ? body.error
        : null;
    const code =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : "HTTP_ERROR";
    const message =
      typeof error === "object" &&
      error !== null &&
      "message" in error &&
      typeof error.message === "string"
        ? error.message
        : "Unable to load room data";
    throw new ApiClientError(response.status, code, message);
  }
  return body as T;
}

export function getStatus(
  date: string,
  signal?: AbortSignal,
): Promise<StatusResponse> {
  return request(`/api/status?${new URLSearchParams({ date })}`, signal);
}
export function getAvailableVenues(
  query: FinderQuery,
  signal?: AbortSignal,
): Promise<AvailableVenuesResponse> {
  const params = serializeFinderQuery(query);
  params.delete("mode");
  return request(`/api/venues/available?${params}`, signal);
}
export function getBuildings(signal?: AbortSignal): Promise<BuildingsResponse> {
  return request("/api/buildings", signal);
}
export type VenueDirectoryQuery = {
  q?: string;
  building?: string;
  type?: VenueType;
  page?: number;
  pageSize?: number;
};
export function getVenues(
  query: VenueDirectoryQuery = {},
  signal?: AbortSignal,
): Promise<VenueDirectoryResponse> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) params.set(key, String(value));
  return request(`/api/venues${params.size ? `?${params}` : ""}`, signal);
}
export function getVenue(
  venueId: string,
  week: number,
  signal?: AbortSignal,
): Promise<VenueDetailResponse> {
  return request(
    `/api/venues/${encodeURIComponent(venueId)}?${new URLSearchParams({ week: String(week) })}`,
    signal,
  );
}
