import type { ApiMeta, VenueType } from "../contracts/api";
import type { CalendarDay } from "./repositories/calendar";

type AvailabilityCacheKey = {
  meta: ApiMeta;
  calendarDay: CalendarDay;
  date: string;
  start: string;
  duration: number;
  buildings: string[];
  venueTypes: VenueType[];
};

function cacheFailure(operation: string) {
  console.warn(
    JSON.stringify({ message: "Availability cache unavailable", operation }),
  );
}

function clientResponse(response: Response, status: "HIT" | "MISS" | "BYPASS") {
  const result = new Response(response.body, response);
  // Browsers must resolve Now and check the active dataset on every request.
  result.headers.set("Cache-Control", "no-store");
  result.headers.set("X-Availability-Cache", status);
  return result;
}

/** Cache only successful results after the route has freshly validated status. */
export async function cacheAvailability(
  requestUrl: string,
  query: AvailabilityCacheKey,
  execution: Pick<ExecutionContext, "waitUntil">,
  load: () => Promise<Response>,
): Promise<Response> {
  let cache: Cache | undefined;
  let key: Request | undefined;
  try {
    const canonical = JSON.stringify({
      ...query,
      buildings: [...new Set(query.buildings)].sort(),
      venueTypes: [...new Set(query.venueTypes)].sort(),
    });
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(canonical),
    );
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    key = new Request(new URL(`/__availability-cache/v1/${hash}`, requestUrl));
    // A dedicated, versioned namespace cannot collide with cached static assets.
    cache = await caches.open("availability-v1");
    const cached = await cache.match(key);
    if (cached?.status === 200) return clientResponse(cached, "HIT");
  } catch {
    cacheFailure("read");
    cache = undefined;
  }

  const response = await load();
  if (cache && key && response.status === 200) {
    const destination = cache;
    const request = key;
    const stored = response.clone();
    stored.headers.set("Cache-Control", "public, max-age=300");
    execution.waitUntil(
      (async () => {
        try {
          await destination.put(request, stored);
        } catch {
          cacheFailure("write");
        }
      })(),
    );
  }
  return clientResponse(response, cache ? "MISS" : "BYPASS");
}
