# NTU Room Finder D1 and API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import validated ingestion bundles into versioned D1 tables, activate them atomically, and expose the complete read-only room-finder API.

**Architecture:** A Cloudflare Vite project runs Hono in the Worker runtime and serves a React shell through Workers Static Assets. Repository functions own parameterized D1 access; route handlers own input and response contracts; publication scripts import inactive versions and switch the singleton pointer only after validation.

**Tech Stack:** TypeScript 7, Hono 4, Cloudflare Workers, Workers Static Assets, D1, Vite 8, `@cloudflare/vite-plugin`, Zod 4, Vitest 4, `@cloudflare/vitest-plugin`

---

## File structure

```text
package.json
package-lock.json
index.html
tsconfig.json
vite.config.ts
vitest.config.ts
vitest.worker.config.ts
wrangler.jsonc
migrations/0001_initial.sql
scripts/
├── publish-dataset.mjs
└── render-d1-sql.mjs
src/
├── contracts/api.ts
├── worker/
│   ├── app.ts
│   ├── env.ts
│   ├── errors.ts
│   ├── index.ts
│   ├── repositories/calendar.ts
│   ├── repositories/datasets.ts
│   ├── repositories/venues.ts
│   └── routes/
│       ├── buildings.ts
│       ├── status.ts
│       ├── venue-detail.ts
│       ├── venue-directory.ts
│       └── venues-available.ts
└── react-app/
    ├── App.tsx
    └── main.tsx
test/worker/
├── availability.test.ts
├── app.test.ts
├── env.d.ts
├── publication.test.ts
├── repositories.test.ts
├── schema.test.ts
├── setup.ts
├── status.test.ts
└── venues.test.ts
```

### Task 1: Scaffold the Cloudflare full-stack runtime

**Files:**
- Create: `package.json`
- Create: `index.html`
- Create: `tsconfig.json`
- Create: `vite.config.ts`
- Create: `vitest.config.ts`
- Create: `vitest.worker.config.ts`
- Create: `wrangler.jsonc`
- Create: `src/worker/index.ts`
- Create: `src/worker/app.ts`
- Create: `src/worker/env.ts`
- Create: `src/react-app/main.tsx`
- Create: `src/react-app/App.tsx`
- Create: `test/worker/app.test.ts`
- Generate: `worker-configuration.d.ts`

- [ ] **Step 1: Write the failing Worker smoke test**

```typescript
// test/worker/app.test.ts
import { describe, expect, it } from "vitest";
import app from "../../src/worker/app";

describe("worker app", () => {
  it("returns a JSON health response", async () => {
    const response = await app.request("http://local.test/api/health");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });
});
```

- [ ] **Step 2: Add package and Cloudflare configuration**

```json
{
  "name": "ntu-room-finder",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "deploy": "vite build && wrangler deploy",
    "typecheck": "tsc --noEmit",
    "test": "npm run test:unit && npm run test:worker",
    "test:unit": "vitest run --config vitest.config.ts",
    "test:worker": "vitest run --config vitest.worker.config.ts",
    "test:watch": "vitest --config vitest.config.ts",
    "cf:typegen": "wrangler types"
  },
  "dependencies": {
    "hono": "4.13.7",
    "react": "19.2.8",
    "react-dom": "19.2.8",
    "react-router-dom": "7.18.3",
    "zod": "4.5.4"
  },
  "devDependencies": {
    "@cloudflare/vite-plugin": "1.54.5",
    "@cloudflare/vitest-plugin": "1.1.6",
    "@testing-library/react": "16.3.3",
    "@types/react": "19.2.18",
    "@types/react-dom": "19.2.7",
    "@vitejs/plugin-react": "6.1.1",
    "jsdom": "30.0.1",
    "prettier": "3.9.6",
    "typescript": "7.0.2",
    "vite": "8.2.2",
    "vitest": "4.1.11",
    "wrangler": "4.129.1"
  }
}
```

```jsonc
// wrangler.jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "ntu-room-finder",
  "main": "src/worker/index.ts",
  "compatibility_date": "2026-09-09",
  "assets": { "not_found_handling": "single-page-application" },
  "d1_databases": [
    { "binding": "DB", "database_name": "ntu-room-finder", "database_id": "local-dev" }
  ]
}
```

The `local-dev` identifier is an explicit local-only sentinel. Plan 4 replaces it with the ID returned by `wrangler d1 create` before any remote command.

- [ ] **Step 3: Add the minimal Worker and React shell**

```typescript
// src/worker/env.ts
export type Bindings = { DB: D1Database };
```

```typescript
// src/worker/app.ts
import { Hono } from "hono";
import type { Bindings } from "./env";

const app = new Hono<{ Bindings: Bindings }>();
app.get("/api/health", (context) => context.json({ status: "ok" }));
export default app;
```

```typescript
// src/worker/index.ts
import app from "./app";
export default app;
```

```tsx
// src/react-app/App.tsx
export function App() {
  return <main><h1>NTU Room Finder</h1></main>;
}
```

```tsx
// src/react-app/main.tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
```

Create `index.html` with `<div id="root"></div>` and a module script for `/src/react-app/main.tsx`. Configure Vite with `react()` followed by `cloudflare()`. Configure the Worker test project with Cloudflare's Vitest plugin pointing to `wrangler.jsonc`.

Use these exact configurations:

```html
<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NTU Room Finder</title></head><body><div id="root"></div><script type="module" src="/src/react-app/main.tsx"></script></body></html>
```

```typescript
// vite.config.ts
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [react(), cloudflare()] });
```

```typescript
// vitest.config.ts
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { environment: "jsdom", include: ["test/react/**/*.test.ts", "test/react/**/*.test.tsx", "test/automation/**/*.test.ts"] } });
```

```typescript
// vitest.worker.config.ts
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  test: { include: ["test/worker/**/*.test.ts"] },
});
```

```json
// tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "types": ["./worker-configuration.d.ts", "@cloudflare/vitest-plugin/types", "vitest/globals"]
  },
  "include": ["src", "test", "e2e", "vite.config.ts", "vitest.config.ts", "vitest.worker.config.ts"]
}
```

- [ ] **Step 4: Install, generate types, and verify**

Run: `npm install && npm run cf:typegen && npm run test:worker -- test/worker/app.test.ts && npm run typecheck && npm run build`

Expected: one test passes, typecheck exits 0, and Vite produces the Worker plus client assets.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json index.html tsconfig.json vite.config.ts vitest.config.ts vitest.worker.config.ts wrangler.jsonc worker-configuration.d.ts src test/worker/app.test.ts
git commit -m "build: scaffold Cloudflare app"
```

### Task 2: Create the versioned D1 schema

**Files:**
- Create: `migrations/0001_initial.sql`
- Create: `test/worker/env.d.ts`
- Create: `test/worker/setup.ts`
- Create: `test/worker/schema.test.ts`
- Modify: `vitest.worker.config.ts`

- [ ] **Step 1: Write a failing schema test**

```typescript
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("D1 schema", () => {
  it("has one active dataset pointer", async () => {
    const rows = await env.DB.prepare("SELECT key, value FROM app_state").all();
    expect(rows.results).toEqual([{ key: "active_dataset_id", value: null }]);
  });
});
```

- [ ] **Step 2: Run and verify the missing-table failure**

Run: `npm run test:worker -- test/worker/schema.test.ts`

Expected: FAIL with `no such table: app_state`.

- [ ] **Step 3: Add the complete initial migration**

```sql
PRAGMA foreign_keys = ON;

CREATE TABLE dataset_versions (
  dataset_id TEXT PRIMARY KEY,
  acadsem TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('candidate','active','failed','retained')),
  source_timestamp TEXT NOT NULL,
  content_sha256 TEXT NOT NULL UNIQUE,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  activated_at TEXT
);
CREATE TABLE app_state (
  key TEXT PRIMARY KEY CHECK (key = 'active_dataset_id'),
  value TEXT REFERENCES dataset_versions(dataset_id)
);
INSERT INTO app_state(key, value) VALUES ('active_dataset_id', NULL);

CREATE TABLE calendar_days (
  dataset_id TEXT NOT NULL REFERENCES dataset_versions(dataset_id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  weekday TEXT NOT NULL,
  teaching_week INTEGER,
  period_type TEXT NOT NULL,
  coverage_status TEXT NOT NULL CHECK (coverage_status IN ('supported','unsupported')),
  PRIMARY KEY (dataset_id, date)
);
CREATE TABLE venues (
  dataset_id TEXT NOT NULL REFERENCES dataset_versions(dataset_id) ON DELETE CASCADE,
  venue_id TEXT NOT NULL,
  title TEXT NOT NULL,
  identifier TEXT,
  building_name TEXT,
  floor_name TEXT,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  venue_type TEXT NOT NULL,
  source_type_names TEXT NOT NULL,
  description TEXT,
  review_status TEXT NOT NULL,
  review_notes TEXT,
  PRIMARY KEY (dataset_id, venue_id)
);
CREATE TABLE venue_aliases (
  dataset_id TEXT NOT NULL,
  timetable_code TEXT NOT NULL,
  venue_id TEXT NOT NULL,
  match_method TEXT NOT NULL,
  confirmation_note TEXT NOT NULL,
  PRIMARY KEY (dataset_id, timetable_code),
  FOREIGN KEY (dataset_id, venue_id) REFERENCES venues(dataset_id, venue_id) ON DELETE CASCADE
);
CREATE TABLE class_meetings (
  dataset_id TEXT NOT NULL REFERENCES dataset_versions(dataset_id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  course_code TEXT NOT NULL,
  class_index TEXT NOT NULL,
  class_type TEXT NOT NULL,
  class_group TEXT NOT NULL,
  day TEXT NOT NULL,
  start_minute INTEGER NOT NULL,
  end_minute INTEGER NOT NULL,
  timetable_code TEXT NOT NULL,
  original_remark TEXT NOT NULL,
  week_mask INTEGER NOT NULL,
  warning TEXT,
  PRIMARY KEY (dataset_id, fingerprint)
);
CREATE TABLE occupancy_blocks (
  dataset_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  venue_id TEXT NOT NULL,
  day TEXT NOT NULL,
  start_minute INTEGER NOT NULL,
  end_minute INTEGER NOT NULL,
  week_mask INTEGER NOT NULL,
  PRIMARY KEY (dataset_id, fingerprint),
  FOREIGN KEY (dataset_id, venue_id) REFERENCES venues(dataset_id, venue_id) ON DELETE CASCADE
);
CREATE TABLE occupancy_sources (
  dataset_id TEXT NOT NULL,
  occupancy_fingerprint TEXT NOT NULL,
  class_fingerprint TEXT NOT NULL,
  PRIMARY KEY (dataset_id, occupancy_fingerprint, class_fingerprint),
  FOREIGN KEY (dataset_id, occupancy_fingerprint) REFERENCES occupancy_blocks(dataset_id, fingerprint) ON DELETE CASCADE,
  FOREIGN KEY (dataset_id, class_fingerprint) REFERENCES class_meetings(dataset_id, fingerprint) ON DELETE CASCADE
);

CREATE INDEX idx_calendar_date ON calendar_days(dataset_id, date);
CREATE INDEX idx_venue_alias ON venue_aliases(dataset_id, timetable_code);
CREATE INDEX idx_occupancy_lookup ON occupancy_blocks(dataset_id, venue_id, day, start_minute, end_minute);
```

Load and apply the same migration files before every isolated Worker test:

```typescript
// vitest.worker.config.ts
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest(async () => ({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: {
      bindings: { TEST_MIGRATIONS: await readD1Migrations("./migrations") },
    },
  }))],
  test: {
    include: ["test/worker/**/*.test.ts"],
    setupFiles: ["./test/worker/setup.ts"],
  },
});
```

```typescript
// test/worker/setup.ts
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
```

```typescript
// test/worker/env.d.ts
import type { Bindings } from "../../src/worker/env";

declare module "cloudflare:workers" {
  interface ProvidedEnv extends Bindings {
    TEST_MIGRATIONS: D1Migration[];
  }
}
```

- [ ] **Step 4: Apply locally and verify**

Run: `npx wrangler d1 migrations apply ntu-room-finder --local && npm run test:worker -- test/worker/schema.test.ts`

Expected: migration applies and schema test passes.

- [ ] **Step 5: Commit**

```bash
git add migrations vitest.worker.config.ts test/worker/env.d.ts test/worker/setup.ts test/worker/schema.test.ts
git commit -m "feat: add versioned D1 schema"
```

### Task 3: Add shared API contracts and active-dataset repositories

**Files:**
- Create: `src/contracts/api.ts`
- Create: `src/worker/errors.ts`
- Create: `src/worker/repositories/datasets.ts`
- Create: `src/worker/repositories/calendar.ts`
- Create: `src/worker/repositories/venues.ts`
- Create: `test/worker/repositories.test.ts`

- [ ] **Step 1: Write failing repository tests**

Seed one active and one candidate dataset in local D1. Assert `getActiveDataset(env.DB)` returns only the active pointer, `getCalendarDay` returns the selected active date, and venue queries never return candidate rows.

- [ ] **Step 2: Run and verify missing exports**

Run: `npm run test:worker -- test/worker/repositories.test.ts`

Expected: FAIL because repository modules do not exist.

- [ ] **Step 3: Define response contracts and typed errors**

```typescript
// src/contracts/api.ts
export type CoverageStatus = "supported" | "unsupported";
export type VenueType = "lecture_theatre" | "seminar_room" | "tutorial_room";
export type ApiMeta = { datasetId: string; acadsem: string; sourceTimestamp: string; basis: "class_timetable" };
export type VenueSummary = { venueId: string; timetableCodes: string[]; title: string; buildingName: string | null; floorName: string | null; lat: number; lng: number; venueType: VenueType };
export type AvailableVenue = VenueSummary & { nextBookingMinute: number | null; remainingMinutes: number | null };
```

```typescript
// src/worker/errors.ts
export class ApiError extends Error {
  constructor(readonly status: 400 | 404 | 503, readonly code: string, message: string) { super(message); }
}
```

- [ ] **Step 4: Implement parameterized active-snapshot repositories**

`getActiveDataset` must join `app_state` to `dataset_versions`. It throws `new ApiError(503, "DATASET_UNAVAILABLE", "No active room dataset is available")` when the pointer is null or the version state is not `active`. Every calendar and venue repository function accepts `datasetId` as its first filter, prepares SQL with `WHERE dataset_id = ?`, and binds `datasetId` as the first parameter; no function may query an unscoped content table.

- [ ] **Step 5: Verify and commit**

Run: `npm run test:worker -- test/worker/repositories.test.ts && npm run typecheck`

Expected: tests pass and TypeScript reports no errors.

```bash
git add src/contracts src/worker test/worker/repositories.test.ts
git commit -m "feat: query active D1 snapshots"
```

### Task 4: Implement status and availability endpoints

**Files:**
- Create: `src/worker/routes/status.ts`
- Create: `src/worker/routes/venues-available.ts`
- Modify: `src/worker/app.ts`
- Create: `test/worker/status.test.ts`
- Create: `test/worker/availability.test.ts`

- [ ] **Step 1: Write failing boundary and fail-closed API tests tests**

```typescript
it("allows a request exactly when a class ends", async () => {
  const response = await app.request("http://local.test/api/venues/available?date=2026-09-08&start=12:20&duration=30", {}, env);
  expect(response.status).toBe(200);
  expect((await response.json()).venues.map((venue: { venueId: string }) => venue.venueId)).toContain("poi_1");
});

it("returns no venues for an unsupported date", async () => {
  const response = await app.request("http://local.test/api/venues/available?date=2026-09-20&start=12:20&duration=30", {}, env);
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({ coverageStatus: "unsupported", venues: [] });
});

it("fails when retained data belongs to another semester", async () => {
  const response = await app.request("http://local.test/api/status?date=2027-01-12", {}, env);
  expect(response.status).toBe(503);
});
```

- [ ] **Step 2: Run focused tests and verify route failures**

Run: `npm run test:worker -- test/worker/status.test.ts test/worker/availability.test.ts`

Expected: FAIL with 404 responses.

- [ ] **Step 3: Add strict query parsing**

Use Zod schemas that accept either no `date` and `start` for Now mode, or both values for planner mode. Planner `start` and `duration` must be positive ten-minute increments and must not cross midnight. Resolve Now mode in `Asia/Singapore` to the exact current minute with default duration 30. Reject mixed omitted/explicit date-start pairs with HTTP 400.

- [ ] **Step 4: Implement the overlap query**

Use the active `dataset_id`, calendar date, teaching week, and weekday. A venue qualifies through `NOT EXISTS` with `start_minute < requested_end`, `end_minute > requested_start`, and `(week_mask & (1 << (teaching_week - 1))) != 0`. A correlated next-booking query returns the first later active block. Aggregate all confirmed aliases for each venue into a sorted `timetableCodes` array so multiple historical codes never duplicate a room result. Order by remaining gap descending, then building and title. Return `coverageStatus`, `meta`, and qualifying `venues`; never return occupied venues.

- [ ] **Step 5: Register error handling and verify**

Register `/api/status` and `/api/venues/available` in `app.ts`. Convert `ApiError` to `{ error: { code, message } }`; map unexpected failures to HTTP 500 without stack traces.

Run: `npm run test:worker -- test/worker/status.test.ts test/worker/availability.test.ts && npm run typecheck`

Expected: all tests pass and typecheck exits 0.

- [ ] **Step 6: Commit**

```bash
git add src/worker src/contracts test/worker
git commit -m "feat: expose timetable availability API"
```

### Task 5: Implement directory, building, and venue-detail endpoints

**Files:**
- Create: `src/worker/routes/buildings.ts`
- Create: `src/worker/routes/venue-directory.ts`
- Create: `src/worker/routes/venue-detail.ts`
- Modify: `src/worker/app.ts`
- Create: `test/worker/venues.test.ts`

- [ ] **Step 1: Write failing route contract tests**

Test that `/api/buildings` returns active mapped counts, `/api/venues?q=tr%2B22` searches timetable code and title, candidate-only venues remain hidden, `/api/venues/poi_1?week=5` returns Monday-to-Saturday blocks with linked course references, week 0 returns 400, and an absent venue returns 404.

- [ ] **Step 2: Run tests and verify 404 failures**

Run: `npm run test:worker -- test/worker/venues.test.ts`

Expected: all new route requests return 404.

- [ ] **Step 3: Implement routes with bounded queries**

Directory page size defaults to 50 and caps at 100. Escape `%` and `_` in search input before a case-insensitive `LIKE` query. Building and type filters are allowlisted. Aggregate aliases per venue and return them as one sorted `timetableCodes` array rather than duplicating directory rows. Venue detail accepts teaching weeks 1–13 only, joins occupancy sources to class meetings, and returns exact minutes; the route never generates results for an unmapped venue.

- [ ] **Step 4: Register and verify**

Run: `npm run test:worker -- test/worker/venues.test.ts && npm test && npm run typecheck`

Expected: route tests and the full Worker suite pass; typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add src/worker src/contracts test/worker
git commit -m "feat: expose venue directory and schedules"
```

### Task 6: Render ingestion bundles into D1 SQL

**Files:**
- Create: `scripts/render-d1-sql.mjs`
- Create: `scripts/publish-dataset.mjs`
- Create: `test/worker/publication.test.ts`
- Modify: `package.json`

- [ ] **Step 1: Write failing SQL-renderer tests**

Create a tiny validated bundle fixture. Assert the renderer creates numbered SQL files, restricts the deterministic dataset ID to `^[A-Za-z0-9._-]+$`, escapes apostrophes, inserts the dataset as `candidate`, does not update `app_state`, and renders activation in a separate final file. Add a retry fixture for an incomplete candidate with the same content hash.

- [ ] **Step 2: Implement deterministic chunked SQL rendering**

`render-d1-sql.mjs` reads and verifies the manifest hash, emits `000-dataset.sql`, one or more files per JSONL table with at most 500 insert rows each, `900-validate.sql`, and `999-activate.sql`. Every data statement includes the immutable `dataset_id`. The deterministic ID combines normalized `acadsem` with a content-hash prefix. The activation file marks the prior active row `retained`, marks the candidate `active`, and updates `app_state` in that order. Do not emit explicit `BEGIN TRANSACTION` or `COMMIT`: Wrangler submits one SQL file as D1's transactional batch, and nested transaction statements are incompatible with D1 imports.

- [ ] **Step 3: Implement local publication orchestration**

`publish-dataset.mjs` accepts `--bundle`, `--database`, exactly one of `--local` or `--remote`, and an optional local-only `--persist-to` directory. It invokes `render-d1-sql.mjs` and performs a JSON preflight query by deterministic dataset ID. An already-active identical hash is a successful no-op; an intact candidate whose counts and hash match the manifest skips import and proceeds to validation/optional activation; an incomplete candidate or failed row is deleted with its cascaded content before restarting; a retained row or hash mismatch is rejected. It then executes files 000 through 899 in order with `npx wrangler d1 execute`, forwards `--persist-to` to every local Wrangler command, executes `900-validate.sql` with Wrangler's JSON output, and asserts every expected count plus foreign-key check before executing 999. It executes `999-activate.sql` only after those assertions pass. After `000-dataset.sql` succeeds, any later import or validation failure triggers a best-effort update from `candidate` to `failed`, using a dataset ID restricted to `^[A-Za-z0-9._-]+$`; failure to record that status is included in diagnostics while the original failure remains primary. It must reject `database_id = local-dev` when `--remote` is selected and reject `--persist-to` with `--remote`.

Add package scripts:

```json
"bundle:sql": "node scripts/render-d1-sql.mjs",
"publish:local": "node scripts/publish-dataset.mjs --database ntu-room-finder --local"
```

- [ ] **Step 4: Verify activation and failure preservation locally**

Publish a valid tiny bundle; assert `app_state` points to it. Attempt a bundle with a broken foreign key; assert publication exits nonzero, its dataset row is `failed`, and the pointer still references the valid ID. Retry the same fixed bundle ID after seeding an incomplete candidate; assert stale candidate rows are replaced and exactly one complete version remains.

Run: `npm run test:worker -- test/worker/publication.test.ts && npm run typecheck`

Expected: all publication tests pass.

- [ ] **Step 5: Commit**

```bash
git add scripts package.json package-lock.json test/worker/publication.test.ts
git commit -m "feat: publish versioned D1 datasets"
```

### Task 7: Run the local D1/API acceptance gate

**Files:**
- Modify only if a failing acceptance test reveals a defect in files owned by Tasks 1–6.

- [ ] **Step 1: Apply migrations to a clean local D1**

Run:

```bash
acceptance_state="$(mktemp -d "${TMPDIR:-/tmp}/ntu-room-finder-d1.XXXXXX")"
npx wrangler d1 migrations apply ntu-room-finder --local --persist-to "$acceptance_state"
```

Expected: migration `0001_initial.sql` applies successfully into the newly created temporary directory; existing project-local state is untouched.

- [ ] **Step 2: Publish the confirmed current bundle locally**

Run: `node scripts/publish-dataset.mjs --bundle artifacts/current-confirmed --database ntu-room-finder --local --persist-to "$acceptance_state"`

Expected: validation succeeds and one active dataset ID is printed.

- [ ] **Step 3: Run all API checks**

Run: `npm test && npm run typecheck && npm run build`

Expected: all tests pass, TypeScript reports no errors, and Vite builds Worker plus static assets.

- [ ] **Step 4: Commit only defect fixes, if any**

```bash
git add src scripts test migrations package.json package-lock.json
git commit -m "fix: satisfy local API acceptance gate"
```

Skip the commit when Step 3 passes without changes.
