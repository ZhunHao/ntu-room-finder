import type { ApiMeta } from "../contracts/api";
import type { AvailabilitySchedule } from "./repositories/venues";

export type AvailabilityCacheStatus = "HIT" | "MISS" | "BYPASS";

function cacheFailure(operation: string) {
  console.warn(
    JSON.stringify({ message: "Availability cache unavailable", operation }),
  );
}

/**
 * Caches the occupancy of one dataset, weekday and teaching week for five
 * minutes. The route must already have freshly validated status, and only
 * schedules that no search can fail on are stored.
 */
export async function cacheAvailabilitySchedule(
  requestUrl: string,
  key: { meta: ApiMeta; weekday: string; teachingWeek: number },
  execution: Pick<ExecutionContext, "waitUntil">,
  load: () => Promise<AvailabilitySchedule>,
): Promise<{ schedule: AvailabilitySchedule; cache: AvailabilityCacheStatus }> {
  let cache: Cache | undefined;
  let request: Request | undefined;
  try {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(key)),
    );
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    request = new Request(
      new URL(`/__availability-cache/v2/${hash}`, requestUrl),
    );
    // A dedicated, versioned namespace cannot collide with cached static assets.
    cache = await caches.open("availability-v1");
    const cached = await cache.match(request);
    if (cached?.status === 200) {
      return { schedule: await cached.json(), cache: "HIT" };
    }
  } catch {
    cacheFailure("read");
    cache = undefined;
  }

  const schedule = await load();
  if (cache && request && schedule.valid) {
    const destination = cache;
    const stored = Response.json(schedule, {
      headers: { "Cache-Control": "public, max-age=300" },
    });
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
  return { schedule, cache: cache ? "MISS" : "BYPASS" };
}
