import {
  act,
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
const venue = {
  venueId: "a/b",
  timetableCodes: ["TR2", "TR1"],
  title: "Tutorial room",
  buildingName: "North",
  floorName: "L1",
  lat: 0,
  lng: 0,
  venueType: "tutorial_room" as const,
  nextBookingMinute: 990,
  remainingMinutes: 60,
};
const response = {
  meta,
  date: "2026-09-11",
  start: "15:30",
  duration: 30,
  coverageStatus: "supported" as const,
  venues: [venue],
};
function Location() {
  return (
    <output data-testid="url">
      {useLocation().pathname + useLocation().search}
    </output>
  );
}
function mount(path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Location />
    </MemoryRouter>,
  );
}
beforeEach(() => {
  vi.mocked(api.getAvailableVenues).mockResolvedValue(response);
  vi.mocked(api.getBuildings).mockResolvedValue({
    meta,
    buildings: [{ name: "North", venueCount: 5 }],
  });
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
});
it("loads Now with 30 minutes and factual sorted room codes and exact finder return URL", async () => {
  mount("/?duration=30&building=North");
  expect(
    await screen.findByText("No class scheduled until 16:30"),
  ).toBeTruthy();
  expect(api.getAvailableVenues).toHaveBeenCalledWith(
    expect.objectContaining({ mode: "now", duration: 30 }),
    expect.any(AbortSignal),
  );
  expect(screen.getByText("TR1 · TR2")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Tutorial room" }).getAttribute("href"),
  ).toBe("/rooms/a%2Fb?from=%2F%3Fduration%3D30%26building%3DNorth");
  expect(
    screen.getByText(/Class timetable only · Access not guaranteed/),
  ).toBeTruthy();
  expect(document.querySelector("time")?.getAttribute("datetime")).toBe(
    meta.sourceTimestamp,
  );
});
it("changes URL filters using API building counts", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "North (5)" }));
  await waitFor(() =>
    expect(screen.getByTestId("url").textContent).toContain("building=North"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Tutorial rooms" }));
  await waitFor(() =>
    expect(screen.getByTestId("url").textContent).toContain(
      "type=tutorial_room",
    ),
  );
});
it("requires planner fields and blocks intervals beyond midnight", async () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "plan ahead" }));
  expect(screen.getByLabelText("Date").getAttribute("required")).not.toBeNull();
  expect(screen.getByLabelText("Start time").getAttribute("step")).toBe("600");
  fireEvent.change(screen.getByLabelText("Date"), {
    target: { value: "2026-09-12" },
  });
  fireEvent.change(screen.getByLabelText("Start time"), {
    target: { value: "23:50" },
  });
  fireEvent.change(screen.getByLabelText("Duration (minutes)"), {
    target: { value: "30" },
  });
  fireEvent.submit(
    screen.getByRole("button", { name: "Find the gaps" }).closest("form")!,
  );
  expect(await screen.findByText(/Invalid search/)).toBeTruthy();
  expect(api.getAvailableVenues).toHaveBeenCalledTimes(1);
});
it.each([
  [{ ...response, venues: [] }, "No matching rooms found."],
  [
    { ...response, coverageStatus: "unsupported" },
    "Timetable coverage unavailable for this date.",
  ],
  [
    { ...response, venues: [{ ...venue, nextBookingMinute: null }] },
    "No later class found today",
  ],
])("distinguishes response states", async (value, label) => {
  vi.mocked(api.getAvailableVenues).mockResolvedValue(value as typeof response);
  mount();
  expect(await screen.findByText(label)).toBeTruthy();
  if (value.coverageStatus === "unsupported")
    expect(screen.queryByText("TR1 · TR2")).toBeNull();
});
it.each([
  [
    new api.ApiClientError(503, "NO_DATA", "missing"),
    "Timetable data unavailable",
  ],
  [new TypeError("fetch"), "Unable to connect. Please try again."],
  [
    new api.ApiClientError(400, "INVALID_INPUT", "bad"),
    "Invalid search. Check the date, time, duration and filters.",
  ],
])("distinguishes errors", async (error, label) => {
  vi.mocked(api.getAvailableVenues).mockRejectedValue(error);
  mount();
  expect(await screen.findByText(label)).toBeTruthy();
  expect(screen.queryByText("No matching rooms found.")).toBeNull();
});
it("hides obsolete cards immediately and ignores obsolete responses", async () => {
  let resolve!: (x: typeof response) => void;
  vi.mocked(api.getAvailableVenues).mockImplementationOnce(
    () => new Promise((r) => (resolve = r)),
  );
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "North (5)" }));
  expect(await screen.findByText("TR1 · TR2")).toBeTruthy();
  await act(async () =>
    resolve({ ...response, venues: [{ ...venue, timetableCodes: ["STALE"] }] }),
  );
  expect(screen.queryByText("STALE")).toBeNull();
  expect(vi.mocked(api.getAvailableVenues).mock.calls[0][1]?.aborted).toBe(
    true,
  );
});
it("rejects invalid URL duration without fetching", async () => {
  mount("/?duration=bad");
  expect(await screen.findByText(/Invalid search/)).toBeTruthy();
  expect(api.getAvailableVenues).not.toHaveBeenCalled();
});

it("submits a valid plan ending at midnight", async () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "plan ahead" }));
  fireEvent.change(screen.getByLabelText("Date"), {
    target: { value: "2026-09-12" },
  });
  fireEvent.change(screen.getByLabelText("Start time"), {
    target: { value: "23:30" },
  });
  fireEvent.submit(
    screen.getByRole("button", { name: "Find the gaps" }).closest("form")!,
  );
  await waitFor(() =>
    expect(api.getAvailableVenues).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: "plan",
        date: "2026-09-12",
        start: "23:30",
        duration: 30,
      }),
      expect.any(AbortSignal),
    ),
  );
});
it("removes completed cards while a changed query loads", async () => {
  mount();
  await screen.findByText("TR1 · TR2");
  vi.mocked(api.getAvailableVenues).mockImplementationOnce(
    () => new Promise(() => {}),
  );
  fireEvent.click(screen.getByRole("button", { name: "Tutorial rooms" }));
  expect(screen.queryByText("TR1 · TR2")).toBeNull();
  expect(screen.getByText("Loading timetable…")).toBeTruthy();
});

it("persists incomplete plan mode and draft fields through filter changes", async () => {
  mount();
  await screen.findByText("TR1 · TR2");
  fireEvent.click(screen.getByRole("button", { name: "plan ahead" }));
  expect(screen.getByTestId("url").textContent).toContain("mode=plan");
  expect(screen.queryByText("TR1 · TR2")).toBeNull();
  fireEvent.change(screen.getByLabelText("Date"), {
    target: { value: "2026-09-12" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Tutorial rooms" }));
  expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe(
    "2026-09-12",
  );
});
it("retries a failed query", async () => {
  vi.mocked(api.getAvailableVenues).mockRejectedValueOnce(
    new TypeError("network"),
  );
  mount();
  await screen.findByText("Unable to connect. Please try again.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("TR1 · TR2")).toBeTruthy();
});
it("reports unavailable building filters and teaching week", async () => {
  vi.mocked(api.getBuildings).mockRejectedValueOnce(new Error("offline"));
  vi.mocked(api.getStatus).mockRejectedValueOnce(new Error("offline"));
  mount();
  expect(await screen.findByText("Building filters unavailable.")).toBeTruthy();
  expect(screen.getByText("Teaching week unavailable")).toBeTruthy();
});

it("refreshes Now every new minute and hides old cards while refreshing", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-09-11T03:00:00Z"));
    mount();
    await act(async () => {});
    expect(screen.getByText("TR1 · TR2")).toBeTruthy();
    vi.mocked(api.getAvailableVenues).mockImplementationOnce(
      () => new Promise(() => {}),
    );
    await act(async () => {
      vi.advanceTimersByTime(60000);
    });
    expect(api.getAvailableVenues).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("TR1 · TR2")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
