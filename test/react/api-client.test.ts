import { afterEach, expect, it, vi } from "vitest";
import {
  ApiClientError,
  getAvailableVenues,
  getBuildings,
  getStatus,
  getVenue,
  getVenues,
} from "../../src/react-app/api/client";
afterEach(() => vi.unstubAllGlobals());
it("sends only wire parameters and forwards cancellation", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ venues: [] })));
  vi.stubGlobal("fetch", fetcher);
  const signal = new AbortController().signal;
  await getAvailableVenues(
    {
      mode: "now",
      duration: 30,
      buildings: ["The Arc", "North Spine"],
      types: ["tutorial_room"],
    },
    signal,
  );
  const [url, options] = fetcher.mock.calls[0];
  const params = new URL(url, "https://example.test").searchParams;
  expect(params.has("mode")).toBe(false);
  expect(params.has("date")).toBe(false);
  expect(params.getAll("building")).toEqual(["The Arc", "North Spine"]);
  expect(options.signal).toBe(signal);
});
it("uses the status, directory and detail route contracts", async () => {
  const fetcher = vi
    .fn()
    .mockImplementation(() => Promise.resolve(new Response("{}")));
  vi.stubGlobal("fetch", fetcher);
  await getStatus("2026-09-08");
  await getBuildings();
  await getVenues({
    q: "Arc",
    page: 2,
    pageSize: 10,
    building: "The Arc",
    type: "tutorial_room",
  });
  await getVenue("room/1", 3);
  expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
    "/api/status?date=2026-09-08",
    "/api/buildings",
    "/api/venues?q=Arc&page=2&pageSize=10&building=The+Arc&type=tutorial_room",
    "/api/venues/room%2F1?week=3",
  ]);
});
it("exposes HTTP status and public error code", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: "CALENDAR_UNAVAILABLE", message: "No coverage" },
        }),
        { status: 503 },
      ),
    ),
  );
  await expect(getStatus("2026-09-08")).rejects.toMatchObject({
    status: 503,
    code: "CALENDAR_UNAVAILABLE",
    message: "No coverage",
  });
});
it("handles non-JSON HTTP failures", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response("Bad gateway", { status: 502 })),
  );
  await expect(getBuildings()).rejects.toBeInstanceOf(ApiClientError);
});
it("rejects invalid success JSON instead of reporting empty results", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>")));
  await expect(getBuildings()).rejects.toMatchObject({
    code: "INVALID_RESPONSE",
  });
});

it("preserves cancellation during body reading", async () => {
  const aborted = new DOMException("Aborted", "AbortError");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.reject(aborted),
    }),
  );
  await expect(getBuildings()).rejects.toBe(aborted);
});

it("sends planned date, start and duration without client-only mode", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  await getAvailableVenues({
    mode: "plan",
    date: "2026-09-12",
    start: "23:30",
    duration: 30,
    buildings: [],
    types: [],
  });
  expect(fetcher.mock.calls[0][0]).toBe(
    "/api/venues/available?duration=30&date=2026-09-12&start=23%3A30",
  );
});
