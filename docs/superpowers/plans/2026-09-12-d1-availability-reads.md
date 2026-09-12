# D1 availability read optimization

## Scope and implementation

Reduce rows read by availability searches while preserving identical API results,
including exclusion of rooms with corrupt occupancy on any weekday. The existing
tests explicitly bypass CHECK constraints to exercise that protection, so removing
the runtime validation is not appropriate.

- [x] Reproduce excessive reads with a regression test using local D1 accounting.
      Adding 600 valid Monday blocks increased Tuesday search reads from 7 to 1,207.
- [x] Add `0002_availability_indexes.sql`, a partial index on dataset and venue
      containing only invalid occupancy. Its predicate matches the repository query.
      No application query or response changes are required.
- [x] Benchmark the unchanged repository function on a local copy of the published
      dataset, comparing results before and after migration.
- [x] Evaluate adding `week_mask` to the occupancy lookup index independently.
      Reject that change because it regressed reads in the measured workload.

## Reproduce the benchmark

With dependencies installed and Node.js 22.18+:

```sh
node scripts/benchmark-availability.mjs artifacts/current-confirmed
```

The script uses an ephemeral Miniflare D1 database, imports the venue, alias, and
occupancy JSONL files, and executes the actual repository query. It never contacts
production. A different local bundle directory may be supplied. Bundle artifacts
are local inputs and need not exist in a fresh checkout.

Dataset `2026_1_db275d4f068aca0d` matches the user's query statistics:
389 venues, 251 aliases, and 3,069 occupancy blocks. The benchmark covers 72
unfiltered searches: six weekdays, teaching weeks 1/2/7/13, and starts at
09:00/12:20/17:00, each for 30 minutes.

| Index configuration                      | Total rows read | Average per search |
| ---------------------------------------- | --------------: | -----------------: |
| Original                                 |         606,326 |              8,421 |
| Partial invalid index                    |          99,878 |              1,387 |
| Partial plus experimental covering index |         606,326 |              8,421 |

All 72 result arrays match the baseline exactly. The retained change reduces
reads by 83.5% in this local workload. This is not a production measurement or a
guarantee for every filter distribution or future query planner version. Existing
API tests also cover filters, aliases, week masks, interval boundaries, and corrupt
records. The new read-budget test guards against scanning unrelated valid blocks.

Verification: `npm test` passed all 282 tests (96 unit/React and 186
Worker/publication); `npm run typecheck`, formatting checks, and `git diff --check`
also passed. Independent review found no actionable issues.

## Rollout

### Follow-up: availability once per room

The same dataset contains 251 aliases for 228 rooms. A synthetic regression probe
confirmed that adding ten aliases to one room with 100 inactive occupancy blocks
adds 1,050 reads in the existing query. That probe was removed after the proposed
rewrites failed to improve the representative workload; no application changes
were retained.

Reproduce the three alternatives with:

```sh
node scripts/benchmark-availability.mjs artifacts/current-confirmed --aliases
```

| Query with the partial index                        | Total rows read | Average per search |
| --------------------------------------------------- | --------------: | -----------------: |
| Current production query                            |          99,878 |              1,387 |
| Materialized availability per distinct mapped venue |         165,620 |              2,300 |
| Group aliases before joining venues                 |         187,306 |              2,601 |
| Group joined aliases; evaluate checks in HAVING     |         130,574 |              1,814 |

All three alternatives return exactly the same results across the 72 benchmark
searches, but grouping and intermediate-result overhead outweigh the savings from
avoiding repeated occupancy checks. Step 3 is therefore rejected for this dataset.
Revisit if the alias distribution changes substantially. These alternatives only
run in the ephemeral benchmark database and are not deployed.

### Production migration

Apply the versioned migration through the normal D1 migration process:

```sh
npx wrangler d1 migrations apply ntu-room-finder --remote
```

Applied to production on 2026-09-12. The migration ledger confirms completion,
and a production availability query uses `idx_occupancy_invalid`: 1,289 rows read,
151 alias rows returned, and zero rows written for Monday, teaching week 2,
12:20–12:50 against the active dataset. Creating the partial
index requires a one-time scan of existing occupancy; valid rows do not belong to
the new index. Existing table constraints remain unchanged. Keep the index
predicate aligned with the invalid-block predicate in `venues.ts` when editing
either one. Confirm production query insights after rollout. To undo the index,
use a new migration containing `DROP INDEX idx_occupancy_invalid;`.
