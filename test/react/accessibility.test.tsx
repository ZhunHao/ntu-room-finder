import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import { AppShell } from "../../src/react-app/components/AppShell";
import { WeeklyTimetable } from "../../src/react-app/components/WeeklyTimetable";
import {
  PlannerForm,
  validFinderQuery,
} from "../../src/react-app/components/PlannerForm";
import { FilterChips } from "../../src/react-app/components/FilterChips";
import { ResultCard } from "../../src/react-app/components/ResultCard";
import { build } from "vite";
afterEach(cleanup);
it("keeps original classroom decoration out of the accessibility tree and marks navigation", () => {
  const { container } = render(
    <MemoryRouter>
      <AppShell>Content</AppShell>
    </MemoryRouter>,
  );
  const doodles = container.querySelectorAll(".doodle-character");
  expect(doodles.length).toBeGreaterThan(0);
  doodles.forEach((d) => expect(d.getAttribute("aria-hidden")).toBe("true"));
  expect(
    screen.getByRole("link", { name: "Finder" }).getAttribute("aria-current"),
  ).toBe("page");
});
it("returns focus to the scheduled block when its disclosure closes and labels panels", () => {
  render(
    <WeeklyTimetable
      schedule={[
        {
          day: "MON",
          blocks: [
            {
              occupancyFingerprint: "one",
              startMinute: 600,
              endMinute: 660,
              courseRefs: [],
            },
          ],
        },
      ]}
    />,
  );
  const block = screen.getByRole("button", { name: /Class scheduled/ });
  block.focus();
  fireEvent.click(block);
  const close = screen.getByRole("button", { name: "Close class details" });
  close.focus();
  fireEvent.click(close);
  expect(document.activeElement).toBe(block);
  expect(screen.getAllByRole("tabpanel").length).toBe(6);
  screen
    .getAllByRole("tabpanel")
    .forEach((p) =>
      expect(
        document.getElementById(p.getAttribute("aria-labelledby")!),
      ).toBeTruthy(),
    );
});
it("rejects durations beyond one day in now mode", () => {
  expect(
    validFinderQuery({ mode: "now", duration: 1450, buildings: [], types: [] }),
  ).toBe(false);
});
it("compiled CSS reserves chromatic tokens for doodles and supplies selective reduced motion", async () => {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      cssMinify: false,
      rollupOptions: {
        input: [
          "src/react-app/styles/tokens.css",
          "src/react-app/styles/global.css",
          "src/react-app/styles/layout.css",
          "src/react-app/styles/finder.css",
          "src/react-app/styles/venue.css",
        ],
      },
    },
  });
  const outputs = Array.isArray(output) ? output : [output];
  const css = outputs
    .flatMap((o) => ("output" in o ? o.output : []))
    .filter((o) => o.type === "asset" && o.fileName.endsWith(".css"))
    .map((o) => (o.type === "asset" ? String(o.source) : ""))
    .join("\n");
  expect(css).toMatch(
    /:focus-visible\s*\{[^{}]*outline:\s*3px solid var\(--ink\)/,
  );
  expect(css).toMatch(/button:disabled\s*\{[^{}]*color:\s*var\(--muted-ink\)/);
  expect(css).toContain("prefers-reduced-motion");
  expect(css).toMatch(/\.doodle-character[^{}]*\{[^{}]*transform:\s*none/);
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [, selector, body] = match;
    if (body.includes("var(--character-"))
      expect(
        selector
          .split(",")
          .every((s) => s.trim().startsWith(".doodle-character")),
      ).toBe(true);
    if (selector.trim() !== ":root") {
      for (const color of body.matchAll(
        /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/g,
      )) {
        expect(color[1] === color[2] && color[2] === color[3]).toBe(true);
      }
      for (const color of body.matchAll(/#([\da-f]{6}|[\da-f]{3})\b/gi)) {
        const hex =
          color[1].length === 3
            ? color[1]
                .split("")
                .map((x) => x + x)
                .join("")
            : color[1];
        expect(
          hex.slice(0, 2) === hex.slice(2, 4) &&
            hex.slice(2, 4) === hex.slice(4, 6),
        ).toBe(true);
      }
    }
  }
}, 15000);

it("exposes textual names for filters and planner controls, including disabled actions", () => {
  const query = {
    mode: "now" as const,
    duration: 30,
    buildings: [],
    types: [],
  };
  render(
    <PlannerForm query={query} onChange={() => {}}>
      <FilterChips
        query={query}
        buildings={[
          { name: "", venueCount: 4 },
          { name: "North", venueCount: 3 },
        ]}
        onChange={() => {}}
      />
      <button type="button" disabled>
        Getting location…
      </button>
    </PlannerForm>,
  );
  screen.getAllByRole("button").forEach((button) => {
    expect(button.textContent?.trim().length).toBeGreaterThan(0);
    if (!button.hasAttribute("disabled"))
      expect(button.tabIndex).toBeGreaterThanOrEqual(0);
  });
  expect(
    screen
      .getByRole("spinbutton", { name: "Duration (minutes)" })
      .getAttribute("max"),
  ).toBe("1440");
  expect(screen.queryByRole("button", { name: "(4)" })).toBeNull();
});

it("keeps factual room statuses readable when all stylesheets are disabled", () => {
  const style = document.createElement("style");
  style.textContent = ".result-status { font-weight: bold; }";
  document.head.appendChild(style);
  const sheets = Array.from(document.styleSheets);
  sheets.forEach((sheet) => {
    sheet.disabled = true;
  });
  try {
    render(
      <MemoryRouter>
        {[null, 990].map((nextBookingMinute) => (
          <ResultCard
            key={String(nextBookingMinute)}
            from="/"
            venue={{
              venueId: String(nextBookingMinute),
              title: "Tutorial room",
              timetableCodes: ["TR1"],
              buildingName: "North",
              floorName: "1",
              lat: 1.3,
              lng: 103.6,
              venueType: "tutorial_room",
              nextBookingMinute,
              remainingMinutes: 60,
            }}
          />
        ))}
      </MemoryRouter>,
    );
    expect(sheets.every((sheet) => sheet.disabled)).toBe(true);
    expect(screen.getByText("No later class found today").textContent).toBe(
      "No later class found today",
    );
    expect(screen.getByText("No class scheduled until 16:30").textContent).toBe(
      "No class scheduled until 16:30",
    );
  } finally {
    sheets.forEach((sheet) => {
      sheet.disabled = false;
    });
    style.remove();
  }
});

it.each(["click", "ArrowRight", "ArrowLeft", "Home", "End"])(
  "closes class details when choosing a day with %s",
  (action) => {
    render(
      <WeeklyTimetable
        schedule={[
          {
            day: action === "Home" ? "TUE" : "MON",
            blocks: [
              {
                occupancyFingerprint: "one",
                startMinute: 600,
                endMinute: 660,
                courseRefs: [],
              },
            ],
          },
        ]}
      />,
    );
    if (action === "Home")
      fireEvent.click(screen.getByRole("tab", { name: "TUE" }));
    fireEvent.click(screen.getByRole("button", { name: /Class scheduled/ }));
    const tab = screen.getByRole("tab", {
      name: action === "Home" ? "TUE" : "MON",
    });
    tab.focus();
    if (action === "click") {
      const next = screen.getByRole("tab", { name: "TUE" });
      next.focus();
      fireEvent.click(next);
    } else fireEvent.keyDown(tab, { key: action });
    expect(
      screen.queryByRole("button", { name: "Close class details" }),
    ).toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("tab");
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
  },
);
