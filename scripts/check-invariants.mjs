// Usage: node scripts/check-invariants.mjs [bundle-directory] [--only=TEXT,...]
// Checks the implicit invariants in docs/invariants.md. Finite domains are
// enumerated exhaustively, so a pass there is a proof by exhaustion; checks
// over the real bundle hold for that data. Runs only against an ephemeral
// local D1 database. Exits 1 when an invariant that must hold is broken;
// known divergences are reported with counterexamples but do not fail.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { openPublishedDataset, root } from "./local-dataset.mjs";

// The last version that answered each search with its own SQL query.
const REFERENCE_COMMIT = "d664145";
const args = process.argv.slice(2);
// --only=TEXT[,TEXT...] runs just the checks whose names contain any TEXT.
const only = args
  .find((arg) => arg.startsWith("--only="))
  ?.slice(7)
  .toLowerCase()
  .split(",");
const bundle =
  args.find((arg) => !arg.startsWith("--")) ?? "artifacts/current-confirmed";
const scratch = await mkdtemp(join(tmpdir(), "ntu-room-finder-invariants-"));
const results = [];
let failed = false;

async function check(name, mustHold, run) {
  if (only && !only.some((text) => name.toLowerCase().includes(text))) return;
  const began = performance.now();
  const { cases, counterexamples } = await run();
  const seconds = ((performance.now() - began) / 1000).toFixed(1);
  const status =
    counterexamples.length === 0
      ? "holds"
      : mustHold
        ? "BROKEN"
        : "counterexample";
  if (status === "BROKEN") failed = true;
  results.push({ name, status, cases, seconds });
  console.log(`${status.padEnd(14)} ${name} (${cases} cases, ${seconds}s)`);
  for (const example of counterexamples.slice(0, 3)) {
    console.log(`    e.g. ${JSON.stringify(example)}`);
  }
  if (counterexamples.length > 3) {
    console.log(`    ...and ${counterexamples.length - 3} more`);
  }
}

const normalize = (sql) =>
  sql
    .replace(/--.*$/gm, "")
    .replace(/\s+/g, " ")
    .replace(/\(\s/g, "(")
    .replace(/\s\)/g, ")")
    .trim();

try {
  await writeFile(
    join(scratch, "reference-venues.ts"),
    execFileSync(
      "git",
      ["show", `${REFERENCE_COMMIT}:src/worker/repositories/venues.ts`],
      { cwd: root },
    ),
  );
  await build({
    stdin: {
      contents: `
        export { validFinderQuery } from "./src/react-app/components/PlannerForm.tsx";
        export { parseFinderQuery } from "./src/react-app/state/finderQuery.ts";
        export { sortVenues } from "./src/react-app/state/sortVenues.ts";
        export { default as app } from "./src/worker/app.ts";
        export { parseStrictDate } from "./src/worker/routes/status.ts";
        export { resolveSingaporeNow } from "./src/worker/routes/venues-available.ts";
        export { findAvailableVenues, loadAvailabilitySchedule } from "./src/worker/repositories/venues.ts";
        export { listAvailableVenues } from ${JSON.stringify(join(scratch, "reference-venues.ts"))};`,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
    nodePaths: [join(root, "node_modules")],
    outfile: join(scratch, "subjects.mjs"),
    logLevel: "silent",
  });
  const subject = await import(pathToFileURL(join(scratch, "subjects.mjs")));
  const { runtime, db, manifest, validation, active, rendered } =
    await openPublishedDataset(bundle);
  const datasetId = manifest.dataset_id;

  try {
    await check(
      "publication gates accept the real bundle: Python fingerprints equal the SQL recomputation and every integrity rule passes",
      true,
      async () => ({
        cases: Object.values(manifest.counts).reduce((a, b) => a + b, 0),
        counterexamples: [
          ...Object.entries(validation).filter(
            ([key, value]) =>
              (/violations|sourceless/.test(key) && value !== 0) ||
              (key.endsWith("_count") &&
                !key.startsWith("expected") &&
                value !==
                  validation[`expected_${key.replace(/_count$/, "")}`] &&
                !["dataset_row_count", "candidate_match_count"].includes(key)),
          ),
          ...(active.active_dataset_id === datasetId &&
          active.state === "active"
            ? []
            : [{ active }]),
        ],
      }),
    );

    await check(
      "every rendered INSERT is under D1's 100,000-byte statement limit and the renderer's 500-row chunk size",
      true,
      async () => {
        const counterexamples = [];
        let cases = 0;
        for (const [file, sql] of rendered) {
          if (!/^\d{3}-.+-\d{3}\.sql$/.test(file)) continue;
          cases += 1;
          const bytes = Buffer.byteLength(sql, "utf8");
          const tuples = (sql.match(/^ {2}\(/gm) ?? []).length;
          if (bytes >= 100_000 || tuples > 500)
            counterexamples.push({ file, bytes, tuples });
        }
        return { cases, counterexamples };
      },
    );

    await check(
      "the invalid-occupancy partial index predicate equals the query's predicate, and the planner uses it",
      true,
      async () => {
        const migration = await readFile(
          join(root, "migrations/0002_availability_indexes.sql"),
          "utf8",
        );
        const source = await readFile(
          join(root, "src/worker/repositories/venues.ts"),
          "utf8",
        );
        const indexPredicate = normalize(
          migration.slice(migration.indexOf("WHERE") + 5).replace(/;\s*$/, ""),
        );
        const queryPredicate = normalize(
          source
            .slice(source.indexOf("AND (", source.indexOf("AS invalid")) + 4)
            .split(/\)\s*\)\s*ORDER BY/)[0] + ")",
        ).replaceAll("invalid.", "");
        const rowsSql = [
          ...source.matchAll(/\.prepare\(\s*`([\s\S]*?)`/g),
        ].find((match) => match[1].includes("AS invalid"))[1];
        const plan = await db
          .prepare(`EXPLAIN QUERY PLAN ${rowsSql}`)
          .bind(datasetId)
          .all();
        const usesIndex = plan.results.some((row) =>
          row.detail.includes("idx_occupancy_invalid"),
        );
        return {
          cases: 2,
          counterexamples: [
            ...(indexPredicate === queryPredicate
              ? []
              : [{ indexPredicate, queryPredicate }]),
            ...(usesIndex ? [] : [{ plan: plan.results }]),
          ],
        };
      },
    );

    await check(
      "half-open interval overlap: start < end' && end > start' iff [start,end) and [start',end') share a minute (10-minute grid, exhaustive)",
      true,
      async () => {
        const counterexamples = [];
        let cases = 0;
        const points = Array.from({ length: 145 }, (_, index) => index * 10);
        for (const s of points)
          for (const e of points) {
            if (e <= s) continue;
            for (const rs of points)
              for (const re of points) {
                if (re <= rs) continue;
                cases += 1;
                const predicate = s < re && e > rs;
                const shared = Math.max(s, rs) < Math.min(e, re);
                if (predicate !== shared)
                  counterexamples.push({ s, e, rs, re });
              }
          }
        return { cases, counterexamples };
      },
    );

    await check(
      `cached-schedule search returns what ${REFERENCE_COMMIT}'s per-search SQL returned, with blank names as null, in the browser's order (real bundle: every weekday, week, 10-minute start, four durations, and filters)`,
      true,
      async () => {
        const counterexamples = [];
        let cases = 0;
        const { building } = await db
          .prepare(
            "SELECT building_name AS building FROM venues WHERE building_name IS NOT NULL GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1",
          )
          .first();
        const filterSets = [
          { buildings: [], venueTypes: [] },
          { buildings: [building, "Nowhere"], venueTypes: [] },
          { buildings: [], venueTypes: ["tutorial_room", "seminar_room"] },
        ];
        for (const day of ["MON", "TUE", "WED", "THU", "FRI", "SAT"]) {
          for (let week = 1; week <= 13; week += 1) {
            const schedule = await subject.loadAvailabilitySchedule(
              db,
              datasetId,
              day,
              week,
            );
            for (let start = 0; start < 1440; start += 10) {
              for (const duration of [10, 60, 240, 1440 - start]) {
                if (start + duration > 1440) continue;
                for (const filters of start % 60 === 0
                  ? filterSets
                  : filterSets.slice(0, 1)) {
                  cases += 1;
                  const actual = subject.findAvailableVenues(
                    schedule,
                    start,
                    start + duration,
                    filters,
                  );
                  const reference = await subject.listAvailableVenues(
                    db,
                    datasetId,
                    day,
                    week,
                    start,
                    start + duration,
                    filters,
                  );
                  const expected = subject.sortVenues(
                    reference.map((venue) => ({
                      ...venue,
                      buildingName: venue.buildingName?.trim()
                        ? venue.buildingName
                        : null,
                      floorName: venue.floorName?.trim()
                        ? venue.floorName
                        : null,
                    })),
                  );
                  if (JSON.stringify(actual) !== JSON.stringify(expected))
                    counterexamples.push({
                      day,
                      week,
                      start,
                      duration,
                      filters,
                    });
                }
              }
            }
          }
        }
        return { cases, counterexamples };
      },
    );

    // A sentinel database separates "passed validation" (500) from 400.
    const rejectingDb = {
      prepare() {
        throw new Error("validation passed");
      },
    };
    async function serverAccepts(search) {
      const response = await subject.app.request(
        `http://local.test/api/venues/available?${search}`,
        {},
        { DB: rejectingDb },
      );
      return response.status !== 400;
    }
    const plan = (start, duration, date = "2026-09-08") =>
      subject.validFinderQuery({
        mode: "plan",
        date,
        start,
        duration,
        buildings: [],
        types: [],
      });

    await check(
      "client and server accept the same start times (every 5-character string over 0-9 and ':', exhaustive)",
      true,
      async () => {
        const alphabet = "0123456789:";
        const counterexamples = [];
        let cases = 0;
        const original = console.error;
        console.error = () => {};
        for (let code = 0; code < alphabet.length ** 5; code += 1) {
          let start = "";
          for (
            let rest = code, i = 0;
            i < 5;
            i += 1, rest = Math.floor(rest / 11)
          )
            start += alphabet[rest % 11];
          if (start[2] !== ":") continue;
          cases += 1;
          const client = plan(start, 10);
          const server = await serverAccepts(
            `date=2026-09-08&start=${start}&duration=10`,
          );
          if (client !== server)
            counterexamples.push({ start, client, server });
        }
        console.error = original;
        return { cases, counterexamples };
      },
    );

    await check(
      "client and server accept the same durations from the URL (every digit string up to 5 characters, with and without crossing midnight)",
      true,
      async () => {
        const counterexamples = [];
        let cases = 0;
        const original = console.error;
        console.error = () => {};
        const strings = ["", "+10", "1e1", "10.0", " 10", "0x10"];
        for (let length = 1; length <= 5; length += 1)
          for (let value = 0; value < 10 ** length; value += 1)
            strings.push(String(value).padStart(length, "0"));
        for (const duration of strings) {
          for (const start of ["10:00", "23:00"]) {
            cases += 1;
            const parsed = subject.parseFinderQuery(
              new URLSearchParams({
                mode: "plan",
                date: "2026-09-08",
                start,
                duration,
              }),
            );
            const client = subject.validFinderQuery(parsed);
            const server = await serverAccepts(
              `date=2026-09-08&start=${start}&duration=${encodeURIComponent(duration)}`,
            );
            if (client !== server)
              counterexamples.push({ start, duration, client, server });
          }
        }
        console.error = original;
        return { cases, counterexamples };
      },
    );

    await check(
      "client and server accept the same dates (every YYYY-MM-DD with years 0000-9999, months 00-13, days 00-32, exhaustive)",
      true,
      async () => {
        const counterexamples = [];
        let cases = 0;
        const two = (n) => String(n).padStart(2, "0");
        for (let year = 0; year <= 9999; year += 1) {
          for (let month = 0; month <= 13; month += 1) {
            for (let day = 0; day <= 32; day += 1) {
              const date = `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;
              cases += 1;
              const client = plan("10:00", 10, date);
              let server = true;
              try {
                subject.parseStrictDate(date);
              } catch {
                server = false;
              }
              if (client !== server)
                counterexamples.push({ date, client, server });
            }
          }
        }
        return { cases, counterexamples };
      },
    );

    await check(
      "the browser orders results the same way the API does (every pair of real venues, plus a missing building name)",
      true,
      async () => {
        const schedule = await subject.loadAvailabilitySchedule(
          db,
          datasetId,
          "SAT",
          13,
        );
        const venues = subject.findAvailableVenues(schedule, 1430, 1440, {
          buildings: [],
          venueTypes: [],
        });
        const counterexamples = [];
        let cases = 0;
        const probe = [
          ...venues,
          { ...venues[0], venueId: "probe", buildingName: null },
        ];
        for (const left of probe)
          for (const right of probe) {
            if (left === right) continue;
            cases += 1;
            const server = subject
              .findAvailableVenues(
                {
                  rows: [left, right].map((venue) => ({
                    venue_id: venue.venueId,
                    timetable_code: venue.timetableCodes[0],
                    title: venue.title,
                    building_name: venue.buildingName,
                    floor_name: venue.floorName,
                    lat: venue.lat,
                    lng: venue.lng,
                    venue_type: venue.venueType,
                  })),
                  blocks: [],
                  valid: true,
                },
                0,
                10,
                { buildings: [], venueTypes: [] },
              )
              .map((venue) => venue.venueId);
            const client = subject
              .sortVenues(
                [left, right].map((venue) => ({
                  ...venue,
                  nextBookingMinute: null,
                  remainingMinutes: null,
                })),
              )
              .map((venue) => venue.venueId);
            if (server.join() !== client.join())
              counterexamples.push({
                server,
                client,
                buildings: [left.buildingName, right.buildingName],
              });
          }
        return { cases, counterexamples };
      },
    );

    await check(
      "Now mode equals UTC+8 for every minute of 2026 and 2027 (tzdb: Asia/Singapore's last offset change was 1982-01-01)",
      true,
      async () => {
        const counterexamples = [];
        let cases = 0;
        const end = Date.UTC(2028, 0, 1);
        for (let time = Date.UTC(2026, 0, 1); time < end; time += 60_000) {
          cases += 1;
          const actual = subject.resolveSingaporeNow(new Date(time));
          const local = new Date(time + 8 * 3_600_000);
          const date = local.toISOString().slice(0, 10);
          const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
          if (actual.date !== date || actual.startMinute !== minute)
            counterexamples.push({ time, actual, date, minute });
        }
        return { cases, counterexamples };
      },
    );

    await check(
      "each supported teaching week 1-13 is exactly one Monday-Saturday run in date order (real calendar)",
      true,
      async () => {
        const { results: days } = await db
          .prepare(
            "SELECT date, weekday, teaching_week FROM calendar_days WHERE dataset_id = ? AND coverage_status = 'supported' ORDER BY date",
          )
          .bind(datasetId)
          .all();
        const counterexamples = [];
        const order = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];
        for (let week = 1; week <= 13; week += 1) {
          const run = days.filter((day) => day.teaching_week === week);
          if (run.map((day) => day.weekday).join() !== order.join())
            counterexamples.push({ week, days: run.map((day) => day.date) });
        }
        const weeks = days.map((day) => day.teaching_week);
        if (weeks.some((week, index) => index > 0 && week < weeks[index - 1]))
          counterexamples.push({ weeks });
        return { cases: days.length, counterexamples };
      },
    );

    await check(
      "the API reports an unknown building or floor as null, never blank, and lists no blank building (real bundle)",
      true,
      async () => {
        const blank = (value) =>
          typeof value === "string" && value.trim() === "";
        const get = async (path) =>
          (
            await subject.app.request(
              `http://local.test${path}`,
              {},
              { DB: db },
            )
          ).json();
        const { buildings } = await get("/api/buildings");
        const counterexamples = buildings.filter((building) =>
          blank(building.name),
        );
        const venues = [];
        for (let page = 1; ; page += 1) {
          const body = await get(`/api/venues?page=${page}&pageSize=100`);
          venues.push(...body.venues);
          if (
            body.venues.length === 0 ||
            venues.length >= body.pagination.total
          )
            break;
        }
        for (const venue of venues.slice()) {
          venues.push((await get(`/api/venues/${venue.venueId}?week=7`)).venue);
        }
        const schedule = await subject.loadAvailabilitySchedule(
          db,
          datasetId,
          "SAT",
          13,
        );
        venues.push(
          ...subject.findAvailableVenues(schedule, 1430, 1440, {
            buildings: [],
            venueTypes: [],
          }),
        );
        for (const venue of venues) {
          if (blank(venue.buildingName) || blank(venue.floorName))
            counterexamples.push({
              venueId: venue.venueId,
              buildingName: venue.buildingName,
              floorName: venue.floorName,
            });
        }
        return { cases: buildings.length + venues.length, counterexamples };
      },
    );

    await check(
      "every building the browser offers as a filter is accepted by the API, one at a time and all together (real bundle)",
      true,
      async () => {
        const response = await subject.app.request(
          "http://local.test/api/buildings",
          {},
          { DB: db },
        );
        const { buildings } = await response.json();
        // FilterChips shows only names with visible text.
        const offered = buildings
          .map((building) => building.name)
          .filter((name) => name.trim());
        const counterexamples = [];
        const original = console.error;
        console.error = () => {};
        const search = (names) =>
          `date=2026-09-08&start=10:00&duration=10${names
            .map((name) => `&building=${encodeURIComponent(name)}`)
            .join("")}`;
        for (const name of offered) {
          if (!(await serverAccepts(search([name]))))
            counterexamples.push({ building: name });
        }
        if (!(await serverAccepts(search(offered))))
          counterexamples.push({ allBuildings: offered.length });
        console.error = original;
        return { cases: offered.length + 1, counterexamples };
      },
    );
  } finally {
    await runtime.dispose();
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}

process.exitCode = failed ? 1 : 0;
