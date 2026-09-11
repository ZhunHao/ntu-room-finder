# NTU Room Finder Device-Agnostic Frontend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Deliver the approved finder, planner, room directory, and venue-detail experience with feature parity across narrow, medium, and wide containers.

**Architecture:** React routes consume the typed read-only API through one client. Query state lives in the URL, device location remains in memory, pure selectors own result sorting, and container-query CSS adapts the same semantic components without device detection.

**Tech Stack:** React 19, React Router 7, TypeScript 7, Vite 8, CSS container queries, Testing Library, Vitest, Playwright

---

## File structure

```text
src/react-app/
├── App.tsx
├── main.tsx
├── api/client.ts
├── components/
│   ├── AppShell.tsx
│   ├── CoverageNotice.tsx
│   ├── DoodleCharacter.tsx
│   ├── EmptyState.tsx
│   ├── ErrorState.tsx
│   ├── FilterChips.tsx
│   ├── PlannerForm.tsx
│   ├── ResultCard.tsx
│   └── WeeklyTimetable.tsx
├── hooks/useApproximateLocation.ts
├── pages/FinderPage.tsx
├── pages/RoomDirectoryPage.tsx
├── pages/VenuePage.tsx
├── state/finderQuery.ts
├── state/sortVenues.ts
└── styles/
    ├── global.css
    ├── layout.css
    └── tokens.css
test/react/
├── accessibility.test.tsx
├── finder.test.tsx
├── location.test.tsx
├── responsive.test.tsx
└── venue.test.tsx
e2e/room-finder.spec.ts
playwright.config.ts
```

### Task 1: Add routing, API client, and URL-backed finder state

**Files:**
- Create: `src/react-app/api/client.ts`
- Create: `src/react-app/state/finderQuery.ts`
- Modify: `src/react-app/App.tsx`
- Modify: `src/react-app/main.tsx`
- Create: `test/react/finder-query.test.ts`

- [x] **Step 1: Write failing query-state tests**

```typescript
import { describe, expect, it } from "vitest";
import { parseFinderQuery, serializeFinderQuery } from "../../src/react-app/state/finderQuery";

describe("finder query", () => {
  it("defaults to Now with a thirty-minute minimum", () => {
    expect(parseFinderQuery(new URLSearchParams())).toEqual({ mode: "now", duration: 30, buildings: [], types: [] });
  });

  it("round-trips planner state", () => {
    const query = { mode: "plan" as const, date: "2026-09-08", start: "14:30", duration: 60, buildings: ["The Arc"], types: ["tutorial_room" as const] };
    expect(parseFinderQuery(serializeFinderQuery(query))).toEqual(query);
  });
});
```

- [x] **Step 2: Run and verify missing-module failure**

Run: `npm run test:unit -- test/react/finder-query.test.ts`

Expected: FAIL because `finderQuery.ts` does not exist.

- [x] **Step 3: Implement the discriminated query type and parser**

```typescript
export type FinderQuery =
  | { mode: "now"; duration: number; buildings: string[]; types: string[] }
  | { mode: "plan"; date: string; start: string; duration: number; buildings: string[]; types: string[] };

export function parseFinderQuery(params: URLSearchParams): FinderQuery {
  const duration = Number(params.get("duration") ?? 30);
  const buildings = params.getAll("building");
  const types = params.getAll("type");
  if (params.get("mode") === "plan" && params.has("date") && params.has("start")) {
    return { mode: "plan", date: params.get("date")!, start: params.get("start")!, duration, buildings, types };
  }
  return { mode: "now", duration, buildings, types };
}

export function serializeFinderQuery(query: FinderQuery): URLSearchParams {
  const params = new URLSearchParams({ mode: query.mode, duration: String(query.duration) });
  if (query.mode === "plan") { params.set("date", query.date); params.set("start", query.start); }
  query.buildings.forEach((value) => params.append("building", value));
  query.types.forEach((value) => params.append("type", value));
  return params;
}
```

- [x] **Step 4: Implement one typed fetch boundary and routes**

`api/client.ts` exports `getStatus`, `getAvailableVenues`, `getBuildings`, `getVenues`, and `getVenue`. Each checks `response.ok`, parses the API contract from `src/contracts/api.ts`, and throws `ApiClientError` containing HTTP status plus public error code. `App.tsx` declares `/`, `/rooms`, and `/rooms/:venueId`; unknown paths redirect to `/`.

- [x] **Step 5: Verify and commit**

Run: `npm run test:unit -- test/react/finder-query.test.ts && npm run typecheck`

Expected: tests pass and TypeScript exits 0.

```bash
git add src/react-app test/react/finder-query.test.ts
git commit -m "feat: add frontend routing and query state"
```

### Task 2: Build the device-agnostic application shell

**Files:**
- Create: `src/react-app/components/AppShell.tsx`
- Create: `src/react-app/styles/tokens.css`
- Create: `src/react-app/styles/global.css`
- Create: `src/react-app/styles/layout.css`
- Modify: `src/react-app/main.tsx`
- Create: `test/react/responsive.test.tsx`

- [x] **Step 1: Write failing semantic-layout tests**

```tsx
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppShell } from "../../src/react-app/components/AppShell";

it("exposes the same primary navigation independent of width", () => {
  render(<MemoryRouter><AppShell><p>content</p></AppShell></MemoryRouter>);
  expect(screen.getByRole("link", { name: "Finder" }).getAttribute("href")).toBe("/");
  expect(screen.getByRole("link", { name: "All rooms" }).getAttribute("href")).toBe("/rooms");
  expect(screen.getByText("content")).not.toBeNull();
});
```

- [x] **Step 2: Run and verify missing-component failure**

Run: `npm run test:unit -- test/react/responsive.test.tsx`

Expected: FAIL because `AppShell` does not exist.

- [x] **Step 3: Implement semantic shell and monochrome tokens**

```css
/* src/react-app/styles/tokens.css */
:root {
  --ink: #111111;
  --paper: #fffefa;
  --hatch: #e7e7e3;
  --muted-ink: #454545;
  --character-coral: #ff8065;
  --character-mint: #78d1b4;
  --character-gold: #ffc857;
  --display-font: "Chalkboard SE", "Comic Sans MS", "Bradley Hand", cursive;
  --data-font: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--ink);
  background: var(--paper);
}
```

```tsx
export function AppShell({ children }: React.PropsWithChildren) {
  return <div className="app-shell">
    <header><a href="/" className="wordmark">where got empty room?</a></header>
    <nav aria-label="Primary"><a href="/">Finder</a><a href="/rooms">All rooms</a></nav>
    <main id="main-content">{children}</main>
  </div>;
}
```

- [x] **Step 4: Add container-based layout rules**

Make `.app-shell` a size container. Below 720px, stack controls/results and pin compact navigation. From 720px through 1099px, use top navigation with an inline controls panel and centred results. At 1100px and wider, use a 320px controls column plus results; when venue details are selected, add a 420px adjacent detail region. Do not use user-agent selectors or hide features at any width.

- [x] **Step 5: Verify and commit**

Run: `npm run test:unit -- test/react/responsive.test.tsx && npm run typecheck && npm run build`

Expected: test, typecheck, and build pass.

```bash
git add src/react-app test/react/responsive.test.tsx
git commit -m "feat: add device-agnostic application shell"
```

### Task 3: Implement Now and Plan Ahead finder flows

**Files:**
- Create: `src/react-app/components/CoverageNotice.tsx`
- Create: `src/react-app/components/FilterChips.tsx`
- Create: `src/react-app/components/PlannerForm.tsx`
- Create: `src/react-app/components/ResultCard.tsx`
- Create: `src/react-app/components/EmptyState.tsx`
- Create: `src/react-app/components/ErrorState.tsx`
- Create: `src/react-app/pages/FinderPage.tsx`
- Create: `test/react/finder.test.tsx`

- [x] **Step 1: Write failing finder behavior tests**

Mock API responses and test these exact outcomes: Now initially requests a 30-minute minimum; switching to planner requires date, ten-minute start, and duration; filter changes update the URL; only returned qualifying rooms render; cards say “No class scheduled until 16:30” or “No later class found today”; unsupported coverage renders no cards; HTTP 503 renders “Timetable data unavailable”; zero matches renders “No matching rooms found.”

- [x] **Step 2: Run tests and verify failures**

Run: `npm run test:unit -- test/react/finder.test.tsx`

Expected: FAIL because finder components do not exist.

- [x] **Step 3: Implement the factual components**

`CoverageNotice` always renders “Class timetable only · Access not guaranteed” and the API source timestamp. `PlannerForm` uses native date and time inputs with `step=600`; it prevents submission unless the interval stays on one date. `ResultCard` shows the venue's sorted timetable codes without inventing a preferred alias, uses API minutes to render the two approved status phrases, and links with an encoded local finder path, for example `/rooms/poi_1?from=%2F%3Fmode%3Dnow`. Validate `from` as a path beginning with `/` and never treat it as an external URL.

- [x] **Step 4: Implement FinderPage state transitions**

Read query state from `useSearchParams`, fetch on valid changes, cancel obsolete requests with `AbortController`, and keep prior cards out of view during a new request. Never convert fetch failure or unsupported coverage into an empty successful result.

- [x] **Step 5: Verify and commit**

Run: `npm run test:unit -- test/react/finder.test.tsx && npm run typecheck`

Expected: finder tests pass and TypeScript exits 0.

```bash
git add src/react-app test/react/finder.test.tsx
git commit -m "feat: add room finder and planner"
```

### Task 4: Add private in-browser location and deterministic sorting

**Files:**
- Create: `src/react-app/hooks/useApproximateLocation.ts`
- Create: `src/react-app/state/sortVenues.ts`
- Modify: `src/react-app/pages/FinderPage.tsx`
- Modify: `src/react-app/components/ResultCard.tsx`
- Create: `test/react/location.test.tsx`

- [x] **Step 1: Write failing distance and permission tests**

```typescript
import { describe, expect, it } from "vitest";
import { haversineMetres } from "../../src/react-app/state/sortVenues";

it("computes an approximate local distance", () => {
  expect(Math.round(haversineMetres([1.3483, 103.6831], [1.3490, 103.6840]))).toBe(127);
});
```

Also assert geolocation is not called on render, is called only after “Use my location,” denial restores remaining-gap order, and the mocked API client never receives latitude or longitude.

- [x] **Step 2: Run and verify missing-module failures**

Run: `npm run test:unit -- test/react/location.test.tsx`

Expected: FAIL because the location hook and sorter do not exist.

- [x] **Step 3: Implement local-only geolocation**

The hook stores `{ state: "idle" | "requesting" | "ready" | "denied" | "unavailable", coordinates?: [number, number] }` in component memory. Call `navigator.geolocation.getCurrentPosition` only from the button handler with a 10-second timeout and no watch. Do not write coordinates to URL, storage, logs, analytics, or fetch arguments.

- [x] **Step 4: Implement Haversine and stable sorting**

Use Earth radius 6,371,000 metres. With coordinates, sort distance ascending, remaining gap descending, building, then title. Without coordinates, sort remaining gap descending, building, then title. Treat `remainingMinutes=null` as continuing to end of day and rank it before finite gaps. Label displayed distance “approx.”

- [x] **Step 5: Verify and commit**

Run: `npm run test:unit -- test/react/location.test.tsx && npm run typecheck`

Expected: tests pass and no coordinate appears in captured requests.

```bash
git add src/react-app test/react/location.test.tsx
git commit -m "feat: sort rooms by private approximate location"
```

### Task 5: Add room directory and weekly timetable details

**Files:**
- Create: `src/react-app/components/WeeklyTimetable.tsx`
- Create: `src/react-app/pages/RoomDirectoryPage.tsx`
- Create: `src/react-app/pages/VenuePage.tsx`
- Create: `src/react-app/pages/VenueRoute.tsx`
- Create: `test/react/venue.test.tsx`

- [x] **Step 1: Write failing directory and detail tests**

Test search by `LHN-TR+22`, pagination, building/type filters, empty directory results, default current teaching week, weeks 1 selection 1–13, Monday-to-Saturday tabs, exact occupied intervals, tap-to-disclose contributing courses, copy-code clipboard output, directions URL coordinates, safe local `from` parsing, rejection of an external `from`, and back navigation restoring finder state.

- [x] **Step 2: Run and verify missing-page failures**

Run: `npm run test:unit -- test/react/venue.test.tsx`

Expected: FAIL because directory and detail pages do not exist.

- [x] **Step 3: Implement the directory**

Use a labelled search input and URL-backed `q`, `building`, `type`, and `page` parameters. Render only mapped API venues. Keep directory wording neutral; do not infer present status until the detail status endpoint returns supported current data.

- [x] **Step 4: Implement venue detail and timetable**

Render exact room metadata, an external directions URL such as `https://www.google.com/maps/search/?api=1&query=1.3483,103.6831`, and a week selector limited to 1–13. `WeeklyTimetable` provides weekday tabs for narrow containers and a six-column grid for wide containers; both expose the same blocks and course disclosure buttons. Blocks show exact times and “Class scheduled.”

`VenueRoute` parses the local `from` finder URL and renders its result context together with `VenuePage`. Container CSS shows the venue as the adjacent 420px detail region at widths of 1100px or more; narrower containers show the same detail as the primary region with an explicit back link to the exact `from` URL. A direct detail URL without `from` falls back to `/rooms`. This preserves selected venue and finder state in a shareable URL without runtime device detection.

- [x] **Step 5: Verify and commit**

Run: `npm run test:unit -- test/react/venue.test.tsx && npm run typecheck`

Expected: tests pass and TypeScript exits 0.

```bash
git add src/react-app test/react/venue.test.tsx
git commit -m "feat: add room directory and weekly timetable"
```

### Task 6: Apply the approved monochrome doodle system accessibly

**Files:**
- Create: `src/react-app/components/DoodleCharacter.tsx`
- Modify: `src/react-app/styles/tokens.css`
- Modify: `src/react-app/styles/global.css`
- Modify: `src/react-app/styles/layout.css`
- Create: `test/react/accessibility.test.tsx`

- [x] **Step 1: Write failing visual-semantics tests**

Assert decorative doodles have `aria-hidden=true`, no control relies on an icon-only accessible name, status phrases remain present with styles disabled, all controls are reachable by keyboard, focus is visible, and reduced-motion media rules disable decorative transforms/transitions.

- [x] **Step 2: Run and verify failures**

Run: `npm run test:unit -- test/react/accessibility.test.tsx`

Expected: at least the missing doodle and reduced-motion assertions fail.

- [x] **Step 3: Implement original characters and strict colour ownership**

Build `DoodleCharacter` from local SVG paths or CSS shapes. Its only accepted `tone` values are `coral`, `mint`, and `gold`, mapped to the three character tokens. UI controls, panels, status, focus, and text use only ink, paper, and grey hatch tokens. Add a test that searches compiled component CSS for character colour tokens outside `.doodle-character` selectors and fails if found.

- [x] **Step 4: Add interaction and typography safeguards**

Use the approved display stack for headings and system monospace for factual metadata. Every interactive target is at least 44 by 44 CSS pixels. Avoid hover-only disclosure. Add visible `:focus-visible` outlines and `@media (prefers-reduced-motion: reduce)` rules that remove nonessential animation and rotation transitions.

- [x] **Step 5: Verify and commit**

Run: `npm run test:unit -- test/react/accessibility.test.tsx && npm test && npm run typecheck && npm run build`

Expected: all frontend and Worker tests pass; typecheck and build exit 0.

```bash
git add src/react-app test/react
git commit -m "feat: apply monochrome doodle interface"
```

### Task 7: Add cross-width browser acceptance tests

**Files:**
- Create: `playwright.config.ts`
- Create: `e2e/room-finder.spec.ts`
- Modify: `package.json`

- [x] **Step 1: Add Playwright projects and a failing core-flow test**

Configure Chromium projects at 390×844, 900×900, and 1440×1000 with identical feature expectations. The test intercepts `/api/*` with deterministic fixtures, runs Now → Plan Ahead → result → venue detail → week change → back, and asserts the selected mode and filters survive at every width.

- [x] **Step 2: Add pointer and failure-state cases**

Test keyboard-only navigation, coarse-pointer emulation, location granted and denied, unsupported date, 503 dataset state, network failure, zero matches, 200% zoom, and horizontal-overflow absence. Assert medium/wide layouts do not hide controls present at narrow width.

- [x] **Step 3: Add exact package script and run red**

Add `"test:e2e": "playwright test"` and `@playwright/test` version `1.63.0` to dev dependencies.

Run: `npm install && npx playwright install chromium && npm run test:e2e`

Expected: FAIL only where responsive or accessibility behavior is incomplete; no source/API fixture failures.

- [x] **Step 4: Fix only observed cross-width defects and rerun**

Run: `npm run test:e2e && npm test && npm run typecheck && npm run build`

Expected: all E2E and unit tests pass, typecheck exits 0, build succeeds, and no viewport has horizontal page overflow.

- [x] **Step 5: Commit**

```bash
git add package.json package-lock.json playwright.config.ts e2e src/react-app test/react
git commit -m "test: verify device-agnostic room finder flows"
```

## Execution record — 2026-09-11

- Implemented all seven tasks on `responsive-frontend`, based on `6a49420`. The prerequisite `d1-api` branch was fast-forward merged into `main` before frontend completion.
- Each task passed separate specification and code-quality reviews.
- Corrected the example Haversine expectation from 125 to 127 metres: the specified coordinates and Earth radius produce approximately 126.76 metres.
- Browser acceptance exposed and fixed compact zoom reflow, directory filter sizing, and short room-code link target width. The API routing smoke-test startup timeout was raised from 5 to 30 seconds after reproducible local runtime startup timeouts.
- Final verification: 36 Chromium acceptance tests across 390×844, 900×900, and 1440×1000; 96 unit tests; 185 Worker tests; 47 ingestion tests; TypeScript and production build passed.
- Browser zoom acceptance uses 200% CSS layout zoom with explicit halved layout-width and responsive-detail assertions. Screenshots and real local-dataset finder/detail views were inspected.
