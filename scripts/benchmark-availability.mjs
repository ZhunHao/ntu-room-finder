// Usage: node scripts/benchmark-availability.mjs [bundle-directory] [--aliases]
// Requires Node.js 22.18+ for native TypeScript loading.
// Uses an ephemeral local D1 database; never connects to production.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Miniflare } from "miniflare";
import { listAvailableVenues } from "../src/worker/repositories/venues.ts";

const compareAliases = process.argv.includes("--aliases");
const bundle = resolve(
  process.argv.slice(2).find((arg) => arg !== "--aliases") ??
    "artifacts/current-confirmed",
);
const runtime = new Miniflare({
  workers: [
    {
      config: {
        name: "availability-benchmark",
        type: "worker",
        compatibilityDate: "2026-09-08",
        manifest: {
          mainModule: "index.js",
          modules: {
            "index.js": {
              type: "esm",
              contents:
                "export default { fetch() { return new Response('benchmark'); } };",
            },
          },
        },
        env: { DB: { type: "d1", id: "availability-benchmark" } },
      },
    },
  ],
});

try {
  const db = await runtime.getD1Database("DB");
  async function executeFile(path) {
    const sql = await readFile(new URL(path, import.meta.url), "utf8");
    for (const statement of sql.split(";").filter((part) => part.trim())) {
      await db.prepare(statement).run();
    }
  }
  await executeFile("../migrations/0001_initial.sql");
  await db
    .prepare(
      `INSERT INTO dataset_versions
    (dataset_id, acadsem, state, source_timestamp, content_sha256, manifest_json, created_at)
    VALUES ('benchmark', '2026;1', 'active', '2026-09-08', 'benchmark', '{}', '2026-09-08')`,
    )
    .run();

  const counts = {};
  for (const table of ["venues", "venue_aliases", "occupancy_blocks"]) {
    const rows = (await readFile(resolve(bundle, `${table}.jsonl`), "utf8"))
      .trim()
      .split("\n")
      .map((line) => ({ ...JSON.parse(line), dataset_id: "benchmark" }));
    const { results: schema } = await db
      .prepare(`PRAGMA table_info(${table})`)
      .all();
    const columns = schema.map((column) => column.name);
    for (let start = 0; start < rows.length; start += 100) {
      await db.batch(
        rows
          .slice(start, start + 100)
          .map((row) =>
            db
              .prepare(
                `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
              )
              .bind(...columns.map((column) => row[column] ?? null)),
          ),
      );
    }
    counts[table] = rows.length;
  }

  async function benchmark(label, transform = (sql) => sql) {
    let rowsRead = 0;
    const results = [];
    let invalidLookup;
    const measuredDb = {
      prepare(sql) {
        sql = transform(sql);
        return {
          bind(...values) {
            return {
              async all() {
                if (invalidLookup === undefined) {
                  const plan = await db
                    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
                    .bind(...values)
                    .all();
                  invalidLookup = plan.results
                    .map((row) => row.detail)
                    .filter((detail) => detail.includes("invalid"));
                }
                const result = await db
                  .prepare(sql)
                  .bind(...values)
                  .all();
                rowsRead += result.meta.rows_read;
                result.results = result.results.flatMap((row) =>
                  row.timetable_codes === undefined
                    ? [row]
                    : JSON.parse(row.timetable_codes).map((code) => ({
                        ...row,
                        timetable_code: code,
                      })),
                );
                return result;
              },
            };
          },
        };
      },
    };
    for (const day of ["MON", "TUE", "WED", "THU", "FRI", "SAT"]) {
      for (const week of [1, 2, 7, 13]) {
        for (const start of [540, 740, 1020]) {
          results.push(
            await listAvailableVenues(
              measuredDb,
              "benchmark",
              day,
              week,
              start,
              start + 30,
              { buildings: [], venueTypes: [] },
            ),
          );
        }
      }
    }
    console.log(
      JSON.stringify({
        label,
        invalidLookup,
        queries: results.length,
        rowsRead,
        averageRowsRead: Math.round(rowsRead / results.length),
      }),
    );
    return results;
  }

  console.log(JSON.stringify({ bundle, counts }));
  const baseline = await benchmark("original indexes");
  await executeFile("../migrations/0002_availability_indexes.sql");
  assert.deepEqual(await benchmark("partial invalid index"), baseline);
  if (compareAliases) {
    function oncePerVenue(sql) {
      sql = sql.replace(
        "AS (VALUES (?, ?, ?, ?, ?))",
        "AS (VALUES (?, ?, ?, ?, ?)), available AS MATERIALIZED (",
      );
      sql = sql.replace(
        "        venue_aliases.timetable_code,",
        "        venues.dataset_id,",
      );
      sql = sql.replace(
        `      JOIN venue_aliases
        ON venue_aliases.dataset_id = request.dataset_id
      JOIN venues
        ON venues.dataset_id = venue_aliases.dataset_id
       AND venues.venue_id = venue_aliases.venue_id`,
        `      JOIN (SELECT DISTINCT dataset_id, venue_id FROM venue_aliases
        WHERE dataset_id = (SELECT dataset_id FROM request)) AS mapped
        ON mapped.dataset_id = request.dataset_id
      JOIN venues ON venues.dataset_id = mapped.dataset_id AND venues.venue_id = mapped.venue_id`,
      );
      sql = sql.replace(
        "WHERE venue_aliases.dataset_id = request.dataset_id",
        "WHERE venues.dataset_id = request.dataset_id",
      );
      sql = sql.replace(
        "ORDER BY venues.venue_id, venue_aliases.timetable_code",
        `)
      SELECT available.*, venue_aliases.timetable_code FROM available
      JOIN venue_aliases ON venue_aliases.dataset_id = available.dataset_id
        AND venue_aliases.venue_id = available.venue_id
      ORDER BY available.venue_id, venue_aliases.timetable_code`,
      );
      return sql;
    }
    assert.deepEqual(
      await benchmark(
        "materialized availability per mapped venue",
        oncePerVenue,
      ),
      baseline,
    );
    function groupedAliases(sql) {
      return sql
        .replace(
          "venue_aliases.timetable_code,",
          "venue_aliases.timetable_codes,",
        )
        .replace(
          "JOIN venue_aliases\n",
          `JOIN (
        SELECT dataset_id, venue_id, json_group_array(timetable_code ORDER BY timetable_code) AS timetable_codes
        FROM venue_aliases WHERE dataset_id = (SELECT dataset_id FROM request)
        GROUP BY dataset_id, venue_id
      ) AS venue_aliases\n`,
        )
        .replace(
          "ORDER BY venues.venue_id, venue_aliases.timetable_code",
          "ORDER BY venues.venue_id",
        );
    }
    assert.deepEqual(
      await benchmark("grouped aliases per venue", groupedAliases),
      baseline,
    );
    function groupedHaving(sql) {
      return sql
        .replace(
          "venue_aliases.timetable_code,",
          "json_group_array(venue_aliases.timetable_code ORDER BY venue_aliases.timetable_code) AS timetable_codes,",
        )
        .replace(
          "AND NOT EXISTS",
          "GROUP BY venues.dataset_id, venues.venue_id HAVING NOT EXISTS",
        )
        .replace(
          "ORDER BY venues.venue_id, venue_aliases.timetable_code",
          "ORDER BY venues.venue_id",
        );
    }
    assert.deepEqual(
      await benchmark("grouped aliases with per-venue HAVING", groupedHaving),
      baseline,
    );
  } else {
    // Deliberately compare the rejected covering-index experiment too.
    await db.prepare("DROP INDEX idx_occupancy_lookup").run();
    await db
      .prepare(
        `CREATE INDEX idx_occupancy_lookup ON occupancy_blocks
    (dataset_id, venue_id, day, start_minute, end_minute, week_mask)`,
      )
      .run();
    assert.deepEqual(await benchmark("partial + covering index"), baseline);
  }
  console.log("All query results match the baseline.");
} finally {
  await runtime.dispose();
}
