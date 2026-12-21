// Usage: node scripts/benchmark-availability.mjs [bundle-directory] [--d1-latency=MS]
// Runs the real Worker against an ephemeral local D1 database and Cache API in
// Miniflare (never production) and reports latency, D1 round trips and rows read.
// --d1-latency adds a simulated network delay to every D1 round trip.
import { build } from "esbuild";
import { openPublishedDataset, root } from "./local-dataset.mjs";

const args = process.argv.slice(2);
const latency = Number(
  args.find((arg) => arg.startsWith("--d1-latency="))?.split("=")[1] ?? 0,
);
const bundle =
  args.find((arg) => !arg.startsWith("--")) ?? "artifacts/current-confirmed";

// Count every D1 round trip and its rows_read, then report them in a header.
const entry = `
import app from "./src/worker/index.ts";
const pause = () => __D1_LATENCY__ > 0 ? new Promise((done) => setTimeout(done, __D1_LATENCY__)) : undefined;
export default {
  async fetch(request, env, ctx) {
    const stats = { roundTrips: 0, statements: 0, rowsRead: 0 };
    const record = async (count, run) => {
      stats.roundTrips += 1;
      stats.statements += count;
      await pause();
      const results = await run();
      for (const result of [results].flat()) stats.rowsRead += result.meta.rows_read;
      return results;
    };
    const wrap = (statement) => ({
      inner: statement,
      bind: (...values) => wrap(statement.bind(...values)),
      all: () => record(1, () => statement.all()),
      run: () => record(1, () => statement.run()),
      async first() {
        const result = await record(1, () => statement.all());
        return result.results[0] ?? null;
      },
    });
    const DB = {
      prepare: (sql) => wrap(env.DB.prepare(sql)),
      batch: (statements) =>
        record(statements.length, () => env.DB.batch(statements.map((s) => s.inner))),
    };
    const response = await app.fetch(request, { ...env, DB }, ctx);
    const headers = new Headers(response.headers);
    headers.set("X-Bench", JSON.stringify(stats));
    return new Response(response.body, { status: response.status, headers });
  },
};`;
const { outputFiles } = await build({
  stdin: { contents: entry, resolveDir: root, loader: "js" },
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  conditions: ["workerd", "worker", "browser"],
  define: { __D1_LATENCY__: String(latency) },
  logLevel: "silent",
});

const { runtime, db, manifest } = await openPublishedDataset(
  bundle,
  outputFiles[0].text,
);
try {
  // A busy weekday in a mid-semester teaching week, as students would search it.
  const day = await db
    .prepare(
      "SELECT date, weekday, teaching_week FROM calendar_days WHERE teaching_week = 7 AND weekday = 'TUE'",
    )
    .first();
  const { building } = await db
    .prepare(
      `SELECT building_name AS building FROM venues
      WHERE building_name IS NOT NULL
      GROUP BY building_name ORDER BY COUNT(*) DESC LIMIT 1`,
    )
    .first();
  const searches = [];
  for (let start = 8 * 60; start <= 20 * 60; start += 10) {
    const time = `${String(Math.floor(start / 60)).padStart(2, "0")}:${String(start % 60).padStart(2, "0")}`;
    for (const duration of [30, 60, 120]) {
      for (const filter of [
        "",
        `&building=${encodeURIComponent(building)}`,
        "&type=tutorial_room",
      ]) {
        searches.push(
          `/api/venues/available?date=${day.date}&start=${time}&duration=${duration}${filter}`,
        );
      }
    }
  }

  async function request(path) {
    const began = performance.now();
    const response = await runtime.dispatchFetch(`http://bench.local${path}`);
    const body = await response.text();
    const elapsed = performance.now() - began;
    if (response.status !== 200) throw new Error(`${path}: ${body}`);
    return {
      elapsed,
      body,
      cache: response.headers.get("X-Availability-Cache") ?? "none",
      ...JSON.parse(response.headers.get("X-Bench")),
    };
  }

  async function pass(label, paths) {
    const results = [];
    for (const path of paths) results.push(await request(path));
    const times = results.map((result) => result.elapsed).sort((a, b) => a - b);
    const sum = (key) =>
      results.reduce((total, result) => total + result[key], 0);
    const cache = {};
    for (const result of results)
      cache[result.cache] = (cache[result.cache] ?? 0) + 1;
    console.log(
      JSON.stringify({
        pass: label,
        requests: results.length,
        totalMs: Math.round(sum("elapsed")),
        p50Ms: Number(times[Math.floor(times.length / 2)].toFixed(2)),
        p95Ms: Number(times[Math.floor(times.length * 0.95)].toFixed(2)),
        d1RoundTripsPerRequest: Number(
          (sum("roundTrips") / results.length).toFixed(3),
        ),
        rowsReadPerRequest: Math.round(sum("rowsRead") / results.length),
        rowsReadTotal: sum("rowsRead"),
        cache,
      }),
    );
    return results;
  }

  console.log(
    JSON.stringify({
      datasetId: manifest.dataset_id,
      date: day.date,
      weekday: day.weekday,
      teachingWeek: day.teaching_week,
      simulatedD1LatencyMs: latency,
      counts: manifest.counts,
    }),
  );
  await pass("warmup", ["/api/health", `/api/status?date=${day.date}`]);
  await pass("health (no D1)", Array(200).fill("/api/health"));
  await pass("status", Array(200).fill(`/api/status?date=${day.date}`));
  const cold = await pass("distinct searches, cold cache", searches);
  const warm = await pass("same searches, warm cache", searches);
  if (cold.some((result, index) => result.body !== warm[index].body)) {
    throw new Error("cached responses differ from computed responses");
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(cold.map((result) => result.body).join("\n")),
  );
  console.log(
    JSON.stringify({ responseDigest: Buffer.from(digest).toString("hex") }),
  );
} finally {
  await runtime.dispose();
}
