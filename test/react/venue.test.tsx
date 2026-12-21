import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import App from "../../src/react-app/App";
import * as api from "../../src/react-app/api/client";
vi.mock("../../src/react-app/api/client", async (original) => ({
  ...(await original<typeof api>()),
  getBuildings: vi.fn(),
  getStatus: vi.fn(),
  getVenues: vi.fn(),
  getVenue: vi.fn(),
  getAvailableVenues: vi.fn(),
}));
const meta = {
  datasetId: "one",
  acadsem: "2026-1",
  sourceTimestamp: "2026-08-01T00:00:00Z",
  basis: "class_timetable" as const,
};
const venue = {
  venueId: "abc",
  title: "The Arc Tutorial Room",
  timetableCodes: ["LHN-TR+22", "LHN-TR+21"],
  buildingName: "The Arc",
  floorName: "2",
  lat: 1.3,
  lng: 103.6,
  venueType: "tutorial_room" as const,
};
const schedule = [
  {
    day: "MON" as const,
    blocks: [
      {
        occupancyFingerprint: "one",
        startMinute: 570,
        endMinute: 650,
        courseRefs: [
          {
            courseCode: "CZ1001",
            classIndex: "123",
            classType: "TUT",
            classGroup: "G1",
            timetableCode: "LHN-TR+22",
            originalRemark: "",
            startMinute: 570,
            endMinute: 620,
          },
          {
            courseCode: "MH1001",
            classIndex: "124",
            classType: "LEC",
            classGroup: "G2",
            timetableCode: "LHN-TR+21",
            originalRemark: "",
            startMinute: 610,
            endMinute: 650,
          },
        ],
      },
    ],
  },
];
function Location() {
  const location = useLocation();
  return (
    <output data-testid="url">{location.pathname + location.search}</output>
  );
}
function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Location />
    </MemoryRouter>,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getBuildings).mockResolvedValue({
    meta,
    buildings: [
      { name: "", venueCount: 2 },
      { name: "The Arc", venueCount: 3 },
    ],
  });
  vi.mocked(api.getStatus).mockResolvedValue({
    meta,
    date: "2026-09-11",
    weekday: "FRI",
    teachingWeek: 5,
    periodType: "teaching",
    coverageStatus: "supported",
  });
  vi.mocked(api.getVenue).mockImplementation(async (_, week) => ({
    meta,
    week,
    venue,
    schedule,
  }));
  vi.mocked(api.getVenues).mockResolvedValue({
    meta,
    venues: [venue],
    pagination: { page: 1, pageSize: 24, total: 30 },
  });
  vi.mocked(api.getAvailableVenues).mockResolvedValue({
    meta,
    date: "2026-09-11",
    start: "12:00",
    duration: 30,
    coverageStatus: "supported",
    venues: [],
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it("searches exact plus codes, filters buildings/types, and paginates in URL", async () => {
  open("/rooms");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search rooms" }), {
    target: { value: "LHN-TR+22" },
  });
  await waitFor(() =>
    expect(api.getVenues).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: "LHN-TR+22" }),
      expect.any(AbortSignal),
    ),
  );
  fireEvent.change(screen.getByLabelText("Building"), {
    target: { value: "The Arc" },
  });
  fireEvent.change(screen.getByLabelText("Room type"), {
    target: { value: "tutorial_room" },
  });
  await screen.findByRole("link", { name: "LHN-TR+21 · LHN-TR+22" });
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await waitFor(() =>
    expect(api.getVenues).toHaveBeenLastCalledWith(
      expect.objectContaining({
        q: "LHN-TR+22",
        building: "The Arc",
        type: "tutorial_room",
        page: 2,
      }),
      expect.any(AbortSignal),
    ),
  );
  expect(screen.getByTestId("url").textContent).toContain("q=LHN-TR%2B22");
  expect(screen.queryByText(/No class scheduled/)).toBeNull();
});
it("shows neutral empty directory and retryable error", async () => {
  vi.mocked(api.getVenues)
    .mockRejectedValueOnce(new api.ApiClientError(503, "DOWN", "down"))
    .mockResolvedValueOnce({
      meta,
      venues: [],
      pagination: { page: 1, pageSize: 24, total: 0 },
    });
  open("/rooms");
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(
    await screen.findByText("No matching rooms. Try another search or filter."),
  ).toBeTruthy();
});
it("defaults to current week, reveals exact contributing classes and copies sorted codes", async () => {
  // A Friday in Singapore: the mocked schedule has no Friday, so no current status.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-11T02:00:00Z"));
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  open("/rooms/abc");
  expect(
    await screen.findByRole("heading", { name: venue.title }),
  ).toBeTruthy();
  expect(api.getVenue).toHaveBeenCalledWith("abc", 5, expect.any(AbortSignal));
  expect(
    screen.getByLabelText("Teaching week").querySelectorAll("option"),
  ).toHaveLength(13);
  for (const day of ["MON", "TUE", "WED", "THU", "FRI", "SAT"])
    expect(screen.getByRole("tab", { name: day })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Class scheduled 09:30–10:50" }),
  );
  expect(screen.getByText(/CZ1001/)).toBeTruthy();
  expect(screen.getByText(/09:30–10:20/)).toBeTruthy();
  expect(screen.getByText(/10:10–10:50/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Copy room codes" }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("LHN-TR+21, LHN-TR+22"),
  );
  expect(
    screen.getByRole("link", { name: "Directions" }).getAttribute("href"),
  ).toBe("https://www.google.com/maps/search/?api=1&query=1.3,103.6");
  fireEvent.change(screen.getByLabelText("Teaching week"), {
    target: { value: "3" },
  });
  await waitFor(() =>
    expect(api.getVenue).toHaveBeenLastCalledWith(
      "abc",
      3,
      expect.any(AbortSignal),
    ),
  );
  expect(screen.getByTestId("url").textContent).toContain("week=3");
  expect(screen.getByText(/Current room status unavailable/)).toBeTruthy();
  vi.useRealTimers();
});
it("keeps unsupported dates and status failures out of calendar grids", async () => {
  vi.mocked(api.getStatus).mockResolvedValue({
    meta,
    date: "2026-09-11",
    weekday: "FRI",
    teachingWeek: null,
    periodType: "vacation",
    coverageStatus: "unsupported",
  });
  open("/rooms/abc?week=3");
  expect(
    await screen.findByText(
      "Timetable coverage unavailable for the current date.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.getByText(/Class timetable only/)).toBeTruthy();
});
it("distinguishes missing rooms from service failures and retries", async () => {
  vi.mocked(api.getVenue).mockRejectedValueOnce(
    new api.ApiClientError(404, "NOT_FOUND", "missing"),
  );
  open("/rooms/nope");
  expect(await screen.findByText("Room not found.")).toBeTruthy();
  expect(screen.getByText(/Class timetable only/)).toBeTruthy();
});
it.each([
  "https://evil.test",
  "//evil.test",
  "/\\evil.test",
  "/rooms",
  "/?x=%5Cevil",
])("rejects unsafe return path %s", async (from) => {
  open(`/rooms/abc?from=${encodeURIComponent(from)}`);
  expect(
    (
      await screen.findByRole("link", { name: "Back to room directory" })
    ).getAttribute("href"),
  ).toBe("/rooms");
});
it("restores exact finder query and retains context when changing controls", async () => {
  const from = "/?mode=plan&date=2026-09-11&start=10%3A00&duration=60";
  open(`/rooms/abc?from=${encodeURIComponent(from)}&week=4`);
  expect(
    (await screen.findByRole("link", { name: "Back to results" })).getAttribute(
      "href",
    ),
  ).toBe(from);
  expect(screen.getByRole("heading", { name: "Find a room" })).toBeTruthy();
});
it("moves weekday selection with keyboard and exposes short overlapping blocks independently", async () => {
  vi.mocked(api.getVenue).mockResolvedValue({
    meta,
    week: 5,
    venue,
    schedule: [
      {
        day: "MON",
        blocks: [
          ...schedule[0].blocks,
          {
            occupancyFingerprint: "short",
            startMinute: 600,
            endMinute: 605,
            courseRefs: [],
          },
        ],
      },
    ],
  });
  open("/rooms/abc");
  const mon = await screen.findByRole("tab", { name: "MON" });
  fireEvent.keyDown(mon, { key: "ArrowRight" });
  expect(
    screen.getByRole("tab", { name: "TUE" }).getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.click(mon);
  const short = screen.getByRole("button", {
    name: "Class scheduled 10:00–10:05",
  });
  expect(short.style.position).toBe("");
  expect(short.style.height).toBe("");
});
it("does not claim current status when the current day is missing from the schedule", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-11T02:00:00Z"));
  open("/rooms/abc");
  await screen.findByRole("heading", { name: venue.title });
  expect(screen.getByText(/Current room status unavailable/)).toBeTruthy();
  vi.useRealTimers();
});
it("does not invent a week when status cannot load and supports retry", async () => {
  vi.mocked(api.getStatus).mockRejectedValueOnce(new Error("offline"));
  open("/rooms/abc");
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: venue.title });
  expect(api.getVenue).toHaveBeenCalledWith("abc", 5, expect.any(AbortSignal));
});
it("discards late week responses and keeps directory query results from flashing", async () => {
  let finish!: (
    data: import("../../src/contracts/api").VenueDetailResponse,
  ) => void;
  vi.mocked(api.getVenue).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  open("/rooms/abc?week=2");
  const selector = await screen.findByLabelText("Teaching week");
  fireEvent.change(selector, { target: { value: "3" } });
  await screen.findByRole("heading", { name: venue.title });
  finish({ meta, week: 2, venue: { ...venue, title: "OLD ROOM" }, schedule });
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "OLD ROOM" })).toBeNull(),
  );
});
it("changing contextual finder filters preserves venue and week while updating return path", async () => {
  open("/rooms/abc?from=%2F%3Fduration%3D60&week=4");
  await screen.findByRole("heading", { name: venue.title });
  fireEvent.click(screen.getByRole("button", { name: "Tutorial rooms" }));
  const url = new URL("https://local" + screen.getByTestId("url").textContent);
  expect(url.pathname).toBe("/rooms/abc");
  expect(url.searchParams.get("week")).toBe("4");
  expect(url.searchParams.get("from")).toContain("type=tutorial_room");
  expect(
    screen.getByRole("link", { name: "Back to results" }).getAttribute("href"),
  ).toBe(url.searchParams.get("from"));
});
it.each([
  ["2026-09-07T01:29:00Z", "No class scheduled until 09:30"],
  ["2026-09-07T01:30:00Z", "Class scheduled now"],
  ["2026-09-07T02:50:00Z", "No later class found today"],
])("uses exact Singapore interval boundaries at %s", async (time, label) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(time));
  open("/rooms/abc");
  expect(await screen.findByText(label)).toBeTruthy();
});
it("hides old directory cards as soon as a new query starts", async () => {
  let complete!: (
    data: import("../../src/contracts/api").VenueDirectoryResponse,
  ) => void;
  open("/rooms");
  await screen.findByRole("link", { name: "LHN-TR+21 · LHN-TR+22" });
  vi.mocked(api.getVenues).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "new" } });
  expect(
    screen.queryByRole("link", { name: "LHN-TR+21 · LHN-TR+22" }),
  ).toBeNull();
  complete({
    meta,
    venues: [],
    pagination: { page: 1, pageSize: 24, total: 0 },
  });
  expect(
    await screen.findByText("No matching rooms. Try another search or filter."),
  ).toBeTruthy();
});
it("keeps room metadata available on unsupported dates without inventing a current week", async () => {
  vi.mocked(api.getStatus).mockResolvedValue({
    meta,
    date: "2026-09-13",
    weekday: "SUN",
    teachingWeek: null,
    periodType: "weekend",
    coverageStatus: "unsupported",
  });
  open("/rooms/abc");
  expect(
    await screen.findByRole("heading", { name: venue.title }),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "Directions" })).toBeTruthy();
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByLabelText("Teaching week")).toBeNull();
});
it.each(["status", "detail"])(
  "distinguishes unavailable timetable data at %s",
  async (kind) => {
    if (kind === "status")
      vi.mocked(api.getStatus).mockRejectedValue(
        new api.ApiClientError(503, "NOT_READY", "missing"),
      );
    else
      vi.mocked(api.getVenue).mockRejectedValue(
        new api.ApiClientError(503, "NOT_READY", "missing"),
      );
    open("/rooms/abc");
    expect(await screen.findByText("Timetable data unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  },
);
it("rejects invalid weeks with an explicit recovery action", async () => {
  open("/rooms/abc?week=14");
  expect(
    await screen.findByText(
      "Invalid teaching week. Choose a week from 1 to 13.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("tablist")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Use current teaching week" }),
  );
  expect(await screen.findByLabelText("Teaching week")).toBeTruthy();
  expect(screen.getByTestId("url").textContent).not.toContain("week=14");
});
it("retains factual current-week status while displaying another week", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-07T01:40:00Z"));
  vi.mocked(api.getVenue).mockImplementation(async (_, week) => ({
    meta,
    week,
    venue,
    schedule: week === 5 ? schedule : [{ day: "MON", blocks: [] }],
  }));
  open("/rooms/abc?week=3");
  expect(await screen.findByText("Class scheduled now")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Class scheduled 09:30–10:50" }),
  ).toBeNull();
});
it("omits unusable unnamed building filters in finder context", async () => {
  open("/rooms/abc?from=%2F");
  await screen.findByRole("heading", { name: venue.title });
  expect(screen.queryByRole("button", { name: "(2)" })).toBeNull();
});

it("retries a failed current-week lookup while viewing another week", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-07T01:40:00Z"));
  let failed = true;
  vi.mocked(api.getVenue).mockImplementation(async (_, week) => {
    if (week === 5 && failed) throw new Error("offline");
    return {
      meta,
      week,
      venue,
      schedule: week === 5 ? schedule : [{ day: "MON", blocks: [] }],
    };
  });
  open("/rooms/abc?week=3");
  const retry = await screen.findByRole("button", {
    name: "Retry current room status",
  });
  expect(screen.getByText(/Current room status unavailable/)).toBeTruthy();
  failed = false;
  fireEvent.click(retry);
  expect(await screen.findByText("Class scheduled now")).toBeTruthy();
});
