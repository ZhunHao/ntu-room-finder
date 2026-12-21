#!/usr/bin/env node
// Decide what the daily ingestion run should do, from NTU discovery and the live D1 state.
//
//   node scripts/decide-ingestion.mjs --discovery artifacts/discovery.json --state state.json
//
// --state is `wrangler d1 execute --json` output of STATE_SQL. Writes run_full, activate,
// reason and acadsem to $GITHUB_OUTPUT when set, and prints the decision as JSON.

import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STATE_SQL = `SELECT
  d.acadsem AS active_acadsem,
  (SELECT MAX(c.date) FROM calendar_days AS c WHERE c.dataset_id = d.dataset_id) AS active_last_day,
  (SELECT group_concat(DISTINCT v.acadsem) FROM dataset_versions AS v WHERE v.state = 'candidate') AS staged_acadsems
FROM app_state AS a
LEFT JOIN dataset_versions AS d ON d.dataset_id = a.value
WHERE a.key = 'active_dataset_id'`;

const ACADSEM_RE = /^\d{4};(1|2|S)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(value) {
  return typeof value === "string" && DATE_RE.test(value);
}

/**
 * @param {{
 *   discovered: string, firstTeachingDay: string, today: string,
 *   active?: string | null, activeLastDay?: string | null, staged?: string[],
 *   forced?: boolean, candidateOnly?: boolean, weekday?: number,
 * }} input  weekday: 0 = Sunday … 6 = Saturday, in Singapore time.
 */
export function decideIngestion(input) {
  const {
    discovered,
    firstTeachingDay,
    today,
    active = null,
    activeLastDay = null,
    staged = [],
    forced = false,
    candidateOnly = false,
    weekday,
  } = input;
  if (!ACADSEM_RE.test(discovered ?? ""))
    throw new Error(`Invalid discovered acadsem: ${discovered}`);
  if (!isDate(firstTeachingDay) || !isDate(today))
    throw new Error("firstTeachingDay and today must be YYYY-MM-DD dates");

  const decide = (runFull, activate, reason) => ({
    runFull,
    activate,
    reason,
    acadsem: discovered,
  });

  if (discovered.endsWith(";S")) return decide(false, false, "special-term");
  if (candidateOnly) return decide(true, false, "manual-candidate");
  if (!active) return decide(true, true, "bootstrap");

  if (discovered !== active) {
    const activeEnded = isDate(activeLastDay) && today > activeLastDay;
    if (activeEnded || today >= firstTeachingDay)
      return decide(
        true,
        true,
        activeEnded ? "previous-semester-ended" : "teaching-start",
      );
    if (forced) return decide(true, false, "manual-stage");
    if (staged.includes(discovered))
      return decide(false, false, "next-semester-staged");
    return decide(true, false, "stage-next-semester");
  }

  if (forced) return decide(true, true, "manual");
  const inSemester =
    today >= firstTeachingDay &&
    (!isDate(activeLastDay) || today <= activeLastDay);
  if (inSemester && weekday === 1) return decide(true, true, "weekly-refresh");
  return decide(false, false, "unchanged");
}

export function singaporeToday(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Singapore",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
    parts.weekday,
  );
  return { today: `${parts.year}-${parts.month}-${parts.day}`, weekday };
}

export function readState(wranglerJson) {
  const results = wranglerJson?.[0]?.results;
  if (!Array.isArray(results) || results.length !== 1)
    throw new Error("D1 state query did not return exactly one row");
  const row = results[0];
  return {
    active: row.active_acadsem ?? null,
    activeLastDay: row.active_last_day ?? null,
    staged: row.staged_acadsems ? String(row.staged_acadsems).split(",") : [],
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!["--discovery", "--state", "--today"].includes(key))
      throw new Error(`Unknown argument: ${key}`);
    args[key.slice(2)] = argv[++i];
  }
  if (!args.discovery || !args.state)
    throw new Error(
      "Usage: --discovery <file> --state <file> [--today YYYY-MM-DD]",
    );
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const discovery = JSON.parse(readFileSync(args.discovery, "utf8"));
  const state = readState(JSON.parse(readFileSync(args.state, "utf8")));
  const clock = singaporeToday();
  const today = args.today ?? clock.today;
  const weekday = args.today
    ? new Date(`${today}T00:00:00Z`).getUTCDay()
    : clock.weekday;
  const decision = decideIngestion({
    discovered: discovery.acadsem,
    firstTeachingDay: discovery.first_teaching_day,
    today,
    weekday,
    ...state,
    forced: process.env.FORCE_FULL === "true",
    candidateOnly: process.env.CANDIDATE_ONLY === "true",
  });
  const output = {
    run_full: String(decision.runFull),
    activate: String(decision.activate),
    reason: decision.reason,
    acadsem: decision.acadsem,
  };
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(output)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(""),
    );
  }
  process.stdout.write(
    `${JSON.stringify({ ...decision, today, state }, null, 2)}\n`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
