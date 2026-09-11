import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import App from "../../src/react-app/App";
import type { AvailableVenue } from "../../src/contracts/api";
import * as api from "../../src/react-app/api/client";
import { useApproximateLocation } from "../../src/react-app/hooks/useApproximateLocation";
import {
  haversineMetres,
  sortVenues,
} from "../../src/react-app/state/sortVenues";

vi.mock("../../src/react-app/api/client", async (original) => ({
  ...(await original<typeof api>()),
  getAvailableVenues: vi.fn(),
  getBuildings: vi.fn(),
  getStatus: vi.fn(),
}));

const meta = {
  datasetId: "x",
  acadsem: "2026",
  sourceTimestamp: "2026-09-01T00:00:00Z",
  basis: "class_timetable" as const,
};
function venue(
  venueId: string,
  remainingMinutes: number | null,
  buildingName: string | null,
  title: string,
  lat = 1.349,
  lng = 103.684,
): AvailableVenue {
  return {
    venueId,
    timetableCodes: [venueId],
    title,
    buildingName,
    floorName: "L1",
    lat,
    lng,
    venueType: "tutorial_room",
    nextBookingMinute: remainingMinutes === null ? null : 1000,
    remainingMinutes,
  };
}

describe("private approximate location sorting", () => {
  it("computes Haversine distance with the required earth radius", () => {
    expect(haversineMetres([1.3483, 103.6831], [1.349, 103.684])).toBeCloseTo(
      126.7598411673,
      8,
    );
  });

  it("sorts default results by gap, building and title without mutating input", () => {
    const input = [
      venue("finite-z", 30, "Zeta", "One"),
      venue("same-title-z", 60, "Alpha", "Zulu"),
      venue("same-title-a", 60, "Alpha", "Alpha"),
      venue("unknown", 60, null, "Unknown"),
      venue("end-day", null, "Omega", "All day"),
    ];
    const snapshot = [...input];
    expect(sortVenues(input).map((item) => item.venueId)).toEqual([
      "end-day",
      "same-title-a",
      "same-title-z",
      "unknown",
      "finite-z",
    ]);
    expect(input).toEqual(snapshot);
  });

  it("sorts by distance before gap and uses venue id as a deterministic final tie", () => {
    const input = [
      venue("far", null, "A", "A", 1.36, 103.69),
      venue("near-short", 10, "B", "B", 1.349, 103.684),
      venue("near-long", 60, "Z", "Z", 1.349, 103.684),
      venue("tie-b", 60, "A", "Same", 1.349, 103.684),
      venue("tie-a", 60, "A", "Same", 1.349, 103.684),
    ];
    expect(
      sortVenues(input, [1.3483, 103.6831]).map((item) => item.venueId),
    ).toEqual(["tie-a", "tie-b", "near-long", "near-short", "far"]);
  });
});

type GeoSuccess = PositionCallback;
type GeoFailure = PositionErrorCallback;
function installGeolocation() {
  const callbacks: Array<{ success: GeoSuccess; failure?: GeoFailure }> = [];
  const getCurrentPosition = vi.fn(
    (success: GeoSuccess, failure?: GeoFailure, options?: PositionOptions) => {
      callbacks.push({ success, failure });
      expect(options).toEqual({ enableHighAccuracy: false, timeout: 10000 });
    },
  );
  vi.stubGlobal("navigator", {
    ...navigator,
    geolocation: { getCurrentPosition },
  });
  return { callbacks, getCurrentPosition };
}

function HookHarness() {
  const location = useApproximateLocation();
  return (
    <>
      <output>{location.state}</output>
      <button onClick={location.request}>request</button>
    </>
  );
}

function CurrentUrl() {
  const location = useLocation();
  return (
    <output data-testid="url">{location.pathname + location.search}</output>
  );
}

describe("approximate location permission", () => {
  beforeEach(() => {
    vi.mocked(api.getAvailableVenues).mockResolvedValue({
      meta,
      date: "2026-09-11",
      start: "15:30",
      duration: 30,
      coverageStatus: "supported",
      venues: [
        venue("far", null, "Zeta", "Far", 1.36, 103.69),
        venue("near", 30, "Alpha", "Near", 1.349, 103.684),
      ],
    });
    vi.mocked(api.getBuildings).mockResolvedValue({ meta, buildings: [] });
    vi.mocked(api.getStatus).mockResolvedValue({
      meta,
      date: "2026-09-11",
      weekday: "FRI",
      teachingWeek: 5,
      periodType: "teaching",
      coverageStatus: "supported",
    });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not ask for location until the user presses the button", async () => {
    const geo = installGeolocation();
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText("Far");
    expect(geo.getCurrentPosition).not.toHaveBeenCalled();
    expect(api.getAvailableVenues).toHaveBeenCalledWith(
      expect.not.objectContaining({
        lat: expect.anything(),
        lng: expect.anything(),
      }),
      expect.any(AbortSignal),
    );
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    expect(geo.getCurrentPosition).toHaveBeenCalledOnce();
  });

  it("sorts locally, displays approximate distance and never sends or persists coordinates", async () => {
    const geo = installGeolocation();
    const storageWrite = vi.spyOn(Storage.prototype, "setItem");
    const consoleLog = vi.spyOn(console, "log");
    render(
      <MemoryRouter initialEntries={["/?duration=30"]}>
        <App />
        <CurrentUrl />
      </MemoryRouter>,
    );
    await screen.findByText("Far");
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    act(() =>
      geo.callbacks[0].success({
        coords: { latitude: 1.3483, longitude: 103.6831 },
      } as GeolocationPosition),
    );
    expect(screen.getByText("Near").closest("article")?.textContent).toContain(
      "127 m approx.",
    );
    expect(
      screen.getByText(
        "Approximate distance only. Location stays in this browser.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("article")[0].textContent).toContain("Near");
    expect(api.getAvailableVenues).toHaveBeenCalledTimes(1);
    expect(storageWrite).not.toHaveBeenCalled();
    expect(consoleLog).not.toHaveBeenCalled();
    expect(screen.getByTestId("url").textContent).toBe("/?duration=30");
  });

  it("reports denial and preserves remaining-gap ordering", async () => {
    const geo = installGeolocation();
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText("Far");
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    act(() =>
      geo.callbacks[0].failure?.({ code: 1 } as GeolocationPositionError),
    );
    expect(screen.getByRole("status").textContent).toMatch(
      /permission.*denied/i,
    );
    expect(screen.getAllByRole("article")[0].textContent).toContain("Far");
  });

  it("reports unavailable location when the browser API is missing", async () => {
    vi.stubGlobal("navigator", { ...navigator, geolocation: undefined });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText("Far");
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    expect(screen.getByRole("status").textContent).toMatch(/unavailable/i);
  });

  it("treats a geolocation timeout as unavailable", async () => {
    const geo = installGeolocation();
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText("Far");
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    act(() =>
      geo.callbacks[0].failure?.({ code: 3 } as GeolocationPositionError),
    );
    expect(screen.getByRole("status").textContent).toMatch(/unavailable/i);
  });

  it("ignores callbacks from an older request", () => {
    const geo = installGeolocation();
    render(<HookHarness />);
    fireEvent.click(screen.getByRole("button", { name: "request" }));
    fireEvent.click(screen.getByRole("button", { name: "request" }));
    act(() =>
      geo.callbacks[1].failure?.({ code: 1 } as GeolocationPositionError),
    );
    act(() =>
      geo.callbacks[0].success({
        coords: { latitude: 1, longitude: 2 },
      } as GeolocationPosition),
    );
    expect(screen.getByText("denied")).toBeTruthy();
  });
});
