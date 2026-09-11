import { test, expect, type Page, type Locator } from "@playwright/test";
import type {
  ApiMeta,
  VenueSummary,
  VenueDetailResponse,
  AvailableVenuesResponse,
  StatusResponse,
  VenueDirectoryResponse,
} from "../src/contracts/api";
const meta: ApiMeta = {
  datasetId: "acceptance",
  acadsem: "2026-1",
  sourceTimestamp: "2026-09-10T00:00:00Z",
  basis: "class_timetable",
};
const venue: VenueSummary = {
  venueId: "TR+1",
  timetableCodes: ["TR+1"],
  title: "Tutorial Room One",
  buildingName: "North Spine",
  floorName: "Level 2",
  lat: 1.348,
  lng: 103.683,
  venueType: "tutorial_room",
};
const schedule: VenueDetailResponse["schedule"] = [
  "MON",
  "TUE",
  "WED",
  "THU",
  "FRI",
  "SAT",
].map((day) => ({
  day: day as "MON",
  blocks: [
    {
      occupancyFingerprint: day,
      startMinute: 720,
      endMinute: 780,
      courseRefs: [
        {
          courseCode: "SC1003",
          classIndex: "12345",
          classType: "TUT",
          classGroup: "A1",
          timetableCode: "TR+1",
          originalRemark: "Teaching weeks 1–13",
          startMinute: 720,
          endMinute: 780,
        },
      ],
    },
  ],
}));
type Scenario = "normal" | "unsupported" | "dataset" | "network" | "empty";
async function fixtures(page: Page, scenario: Scenario = "normal") {
  await page.clock.setFixedTime(new Date("2026-09-11T02:00:00Z"));
  const requests: string[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.continue();
    requests.push(url.href);
    const date = url.searchParams.get("date") ?? "2026-09-11";
    let body: unknown;
    if (url.pathname === "/api/buildings")
      body = { meta, buildings: [{ name: "North Spine", venueCount: 25 }] };
    else if (url.pathname === "/api/status")
      body = {
        meta,
        date,
        weekday: "FRI",
        teachingWeek: scenario === "unsupported" ? null : 5,
        periodType: scenario === "unsupported" ? "vacation" : "teaching",
        coverageStatus:
          scenario === "unsupported" ? "unsupported" : "supported",
      } satisfies StatusResponse;
    else if (url.pathname === "/api/venues/available") {
      if (scenario === "network") return route.abort("failed");
      if (scenario === "dataset")
        return route.fulfill({
          status: 503,
          json: {
            error: {
              code: "DATASET_UNAVAILABLE",
              message: "No active dataset",
            },
          },
        });
      body = {
        meta,
        date,
        start: url.searchParams.get("start") ?? "10:00",
        duration: Number(url.searchParams.get("duration") ?? 30),
        coverageStatus:
          scenario === "unsupported" ? "unsupported" : "supported",
        venues: ["empty", "unsupported"].includes(scenario)
          ? []
          : [{ ...venue, nextBookingMinute: 720, remainingMinutes: 120 }],
      } satisfies AvailableVenuesResponse;
    } else if (url.pathname === "/api/venues")
      body = {
        meta,
        pagination: {
          page: Number(url.searchParams.get("page") ?? 1),
          pageSize: 24,
          total: 25,
        },
        venues: [venue],
      } satisfies VenueDirectoryResponse;
    else if (decodeURIComponent(url.pathname) === "/api/venues/TR+1")
      body = {
        meta,
        week: Number(url.searchParams.get("week")),
        venue,
        schedule:
          url.searchParams.get("week") === "6"
            ? schedule.map((day) => ({ ...day, blocks: [] }))
            : schedule,
      } satisfies VenueDetailResponse;
    else throw new Error(`Unexpected API request: ${url}`);
    await route.fulfill({ json: body });
  });
  return requests;
}
async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
    elements: [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
      .map(
        (el) =>
          `${el.tagName}.${el.className} width=${getComputedStyle(el).width} min=${getComputedStyle(el).minWidth} parent=${getComputedStyle(el.parentElement!).width}`,
      ),
  }));
  expect(overflow.scroll, JSON.stringify(overflow)).toBeLessThanOrEqual(
    overflow.width + 1,
  );
}
async function targets(page: Page) {
  const small = await page
    .locator("button, input, select, a")
    .evaluateAll((nodes) =>
      nodes
        .filter(
          (el) =>
            el.getClientRects().length && !el.classList.contains("skip-link"),
        )
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width < 43.5 || r.height < 43.5;
        })
        .map(
          (el) => el.textContent || el.getAttribute("aria-label") || el.tagName,
        ),
    );
  expect(small).toEqual([]);
}
async function keyboardTo(page: Page, locator: Locator) {
  for (let i = 0; i < 70; i++) {
    if (await locator.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Control unreachable by keyboard");
}
test("Now → native Plan Ahead → detail → week → exact return preserves all search state", async ({
  page,
}, testInfo) => {
  await fixtures(page);
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "right now", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("No class scheduled until 12:00")).toBeVisible();
  await page.getByRole("button", { name: "plan ahead", exact: true }).click();
  await page.getByLabel("Date", { exact: true }).fill("2026-09-14");
  await page.getByLabel("Start time").fill("10:20");
  await page.getByLabel("Duration (minutes)").fill("40");
  await page
    .getByRole("button", { name: "Tutorial rooms", exact: true })
    .click();
  await page
    .getByRole("button", { name: "North Spine (25)", exact: true })
    .click();
  const before = page.url();
  const query = new URL(before).searchParams;
  expect(Object.fromEntries(query)).toMatchObject({
    mode: "plan",
    date: "2026-09-14",
    start: "10:20",
    duration: "40",
    type: "tutorial_room",
    building: "North Spine",
  });
  await targets(page);
  await noOverflow(page);
  await page.screenshot({
    path: testInfo.outputPath("finder.png"),
    fullPage: true,
  });
  await page.getByRole("link", { name: venue.title, exact: true }).click();
  const detail = page.getByRole("region", { name: "Room details" });
  await expect(
    detail.getByRole("heading", { name: "Weekly timetable" }),
  ).toBeVisible();
  const wide = page.viewportSize()!.width >= 1100;
  await expect(page.locator(".finder-controls")).toBeVisible({ visible: wide });
  await expect(
    page.getByRole("region", { name: "Room results", includeHidden: true }),
  ).toBeVisible({ visible: wide });
  if (wide) expect((await detail.boundingBox())!.width).toBeCloseTo(420, 0);
  await detail.getByLabel("Teaching week").selectOption("6");
  await expect(page).toHaveURL(/week=6/);
  await expect(
    detail.getByText("No class scheduled until 12:00"),
  ).toBeVisible();
  await expect(
    detail.getByText("No classes in this day's timetable.").first(),
  ).toBeVisible();
  await expect(
    detail.getByText("Class timetable only · Access not guaranteed"),
  ).toBeVisible();
  await targets(page);
  await noOverflow(page);
  await page.screenshot({
    path: testInfo.outputPath("detail.png"),
    fullPage: true,
  });
  await detail.getByRole("link", { name: "Back to results" }).click();
  await expect(page).toHaveURL(before);
  await expect(page.getByLabel("Date", { exact: true })).toHaveValue(
    "2026-09-14",
  );
  await expect(page.getByLabel("Start time")).toHaveValue("10:20");
  await expect(
    page.getByRole("button", { name: "Tutorial rooms", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});
test("keyboard-only finder, detail, course disclosure, focus and back", async ({
  page,
}) => {
  await fixtures(page);
  await page.goto("/");
  const plan = page.getByRole("button", { name: "plan ahead", exact: true });
  await keyboardTo(page, plan);
  await expect(plan).toBeFocused();
  expect(
    await plan.evaluate((el) => getComputedStyle(el).outlineStyle),
  ).not.toBe("none");
  await page.keyboard.press("Enter");
  await keyboardTo(
    page,
    page.getByRole("button", { name: "right now", exact: true }),
  );
  await page.keyboard.press("Enter");
  await keyboardTo(page, page.getByRole("link", { name: venue.title }));
  await page.keyboard.press("Enter");
  const block = page
    .getByRole("button", { name: "Class scheduled 12:00–13:00" })
    .first();
  await keyboardTo(page, block);
  await page.keyboard.press("Enter");
  await expect(page.getByText("SC1003", { exact: true })).toBeVisible();
  await keyboardTo(
    page,
    page.getByRole("button", { name: "Close class details" }),
  );
  await page.keyboard.press("Enter");
  await expect(block).toBeFocused();
  await keyboardTo(page, page.getByRole("link", { name: "Back to results" }));
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Find a room", exact: true }),
  ).toBeVisible();
});
for (const [scenario, text] of Object.entries({
  unsupported: "Timetable coverage unavailable for this date.",
  dataset: "Timetable data unavailable",
  network: "Unable to connect. Please try again.",
  empty: "No matching rooms found.",
})) {
  test(`${scenario} remains distinct from available rooms`, async ({
    page,
  }) => {
    await fixtures(page, scenario as Scenario);
    await page.goto(
      scenario === "unsupported"
        ? "/?mode=plan&date=2026-12-14&start=10%3A00&duration=30"
        : "/",
    );
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: venue.title })).toHaveCount(0);
    await noOverflow(page);
    if (scenario === "unsupported") {
      await page.goto("/rooms/TR%2B1");
      await expect(
        page.getByText("Timetable coverage unavailable for the current date."),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Weekly timetable" }),
      ).toHaveCount(0);
    }
  });
}
test("directory encodes plus-sign search, filters and paging; detail copy and directions", async ({
  page,
  context,
}) => {
  const requests = await fixtures(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/rooms");
  await page.getByLabel("Search rooms").fill("TR+1");
  await page
    .getByRole("combobox", { name: "Building", exact: true })
    .selectOption("North Spine");
  await page
    .getByRole("combobox", { name: "Room type", exact: true })
    .selectOption("tutorial_room");
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  expect(
    requests.some((raw) => {
      const u = new URL(raw);
      return (
        u.pathname === "/api/venues" &&
        u.searchParams.get("q") === "TR+1" &&
        u.searchParams.get("building") === "North Spine" &&
        u.searchParams.get("type") === "tutorial_room" &&
        u.searchParams.get("page") === "2"
      );
    }),
  ).toBe(true);
  await targets(page);
  await noOverflow(page);
  await page.getByRole("link", { name: "TR+1", exact: true }).click();
  await page.getByRole("button", { name: "Copy room codes" }).click();
  await expect(page.getByText("Room codes copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "TR+1",
  );
  await expect(page.getByRole("link", { name: "Directions" })).toHaveAttribute(
    "href",
    "https://www.google.com/maps/search/?api=1&query=1.348,103.683",
  );
  await page
    .getByRole("button", { name: "Class scheduled 12:00–13:00" })
    .first()
    .click();
  await expect(page.getByText("SC1003", { exact: true })).toBeVisible();
  await noOverflow(page);
});
for (const granted of [true, false])
  test(`location ${granted ? "granted" : "denied"} is opt-in and private`, async ({
    page,
    context,
  }) => {
    const requests = await fixtures(page);
    if (granted) {
      await context.grantPermissions(["geolocation"]);
      await context.setGeolocation({
        latitude: 1.351234,
        longitude: 103.681234,
      });
    }
    await page.addInitScript(() => {
      const original = navigator.geolocation.getCurrentPosition.bind(
        navigator.geolocation,
      );
      (window as any).geoCalls = 0;
      navigator.geolocation.getCurrentPosition = (...args) => {
        (window as any).geoCalls++;
        return original(...args);
      };
    });
    await page.goto("/");
    await expect(page.getByRole("link", { name: venue.title })).toBeVisible();
    expect(await page.evaluate(() => (window as any).geoCalls)).toBe(0);
    await page.getByRole("button", { name: "Use my location" }).click();
    await expect(
      page.getByText(granted ? /m approx\./ : /Location permission was denied/),
    ).toBeVisible();
    expect(await page.evaluate(() => (window as any).geoCalls)).toBe(1);
    expect(
      JSON.stringify(requests) +
        page.url() +
        (await page.evaluate(() =>
          JSON.stringify({ ...localStorage, ...sessionStorage }),
        )),
    ).not.toMatch(/1\.351234|103\.681234|latitude|longitude/);
  });
test("coarse pointer preserves controls and 44px targets", async ({
  browser,
}, testInfo) => {
  const context = await browser.newContext({
    viewport: testInfo.project.use.viewport,
    hasTouch: true,
    timezoneId: "Asia/Singapore",
  });
  const page = await context.newPage();
  await fixtures(page);
  await page.goto("http://127.0.0.1:4173/");
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
  ).toBe(true);
  await page.getByRole("button", { name: "plan ahead", exact: true }).tap();
  await expect(page.getByLabel("Date", { exact: true })).toBeVisible();
  await targets(page);
  await noOverflow(page);
  await context.close();
});
test("200% layout zoom reflows finder, directory and timetable without horizontal overflow", async ({
  page,
}) => {
  await fixtures(page);
  // CSS zoom performs layout/reflow at 200%; deviceScaleFactor only changes raster density.
  await page.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.style.zoom = "2";
    }),
  );
  await page.goto("/");
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).zoom),
  ).toBe("2");
  await expect(page.getByRole("link", { name: venue.title })).toBeVisible();
  expect(
    await page
      .locator(".app-shell")
      .evaluate((el) => parseFloat(getComputedStyle(el).width)),
  ).toBeCloseTo(page.viewportSize()!.width / 2, 0);
  await targets(page);
  await noOverflow(page);
  await page.getByRole("link", { name: venue.title }).click();
  await expect(page.locator(".finder-controls")).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Weekly timetable" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Class scheduled 12:00–13:00" })
    .first()
    .click();
  await expect(page.getByText("SC1003", { exact: true })).toBeVisible();
  await noOverflow(page);
  await page.goto("/rooms");
  await expect(page.getByLabel("Search rooms")).toBeVisible();
  await noOverflow(page);
});
test("overflowing building filters remain keyboard reachable and selectable", async ({
  page,
}) => {
  await fixtures(page);
  await page.route("**/api/buildings", (route) =>
    route.fulfill({
      json: {
        meta,
        buildings: Array.from({ length: 24 }, (_, i) => ({
          name: `Building ${String(i + 1).padStart(2, "0")}`,
          venueCount: 1,
        })),
      },
    }),
  );
  await page.goto("/");
  const options = page.getByLabel("Building options");
  await expect(options.getByRole("button")).toHaveCount(24);
  expect(
    await options.evaluate((el) => el.scrollHeight > el.clientHeight),
  ).toBe(true);
  const last = page.getByRole("button", {
    name: "Building 24 (1)",
    exact: true,
  });
  await keyboardTo(page, last);
  await expect(last).toBeFocused();
  expect(await options.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press("Enter");
  await expect(last).toHaveAttribute("aria-pressed", "true");
  expect(new URL(page.url()).searchParams.get("building")).toBe("Building 24");
  await targets(page);
  await noOverflow(page);
});
