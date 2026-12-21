# Semester autopilot

`.github/workflows/ingest.yml` keeps the live timetable current without anyone touching a Mac.

## What runs, and when

Every day at 02:17 Singapore time the **discover** job:

1. Reads the semester NTU's timetable site has selected (`aus_schedule.main`).
2. Finds that academic year's calendar PDF and reads it **by layout and colour**
   (`ingestion/src/ntu_room_finder_ingest/calendar_grid.py`): week numbers left of each
   Sunday column are teaching weeks; cell shading against the legend gives recess and
   revision/examination; red digits are public holidays (replacement Mondays included). Every
   date is checked against its weekday column and every holiday in the PDF's table must be red,
   so a layout change fails the run instead of publishing a wrong calendar.
3. Reads the active dataset from D1 and runs `scripts/decide-ingestion.mjs`:

| Situation                                                   | Decision                  | Crawl | Activate |
| ----------------------------------------------------------- | ------------------------- | ----- | -------- |
| NTU shows a new semester; the live one is still running     | `stage-next-semester`     | yes   | no       |
| …and it is already staged as a candidate                    | `next-semester-staged`    | no    | —        |
| The live semester's calendar (exams included) has ended     | `previous-semester-ended` | yes   | yes      |
| The new semester's first teaching day has arrived           | `teaching-start`          | yes   | yes      |
| Same semester, Monday during term                           | `weekly-refresh`          | yes   | yes      |
| Special Term, or nothing due                                | `special-term`/`unchanged`| no    | —        |

The **ingest** job then crawls every programme, validates the bundle, and publishes it with
`scripts/publish-dataset.mjs` (`--no-activate` when staging). Dataset IDs are content hashes, so
a weekly refresh with no timetable changes is a no-op.

## One-time setup

Repository secrets (Settings → Secrets and variables → Actions):

- `CLOUDFLARE_API_TOKEN`: scoped to this account with **D1 Edit** only (the Worker itself is
  deployed by Cloudflare Workers Builds, not by this workflow).
- `CLOUDFLARE_ACCOUNT_ID`

Optional repository variable `ROOM_FINDER_URL` (e.g. `https://ntu-room-finder.<you>.workers.dev`)
turns on a post-activation check that `/api/status` reports the new semester.

## Manual runs

Actions → **Semester autopilot** → Run workflow:

- `force_full` crawls now: activates the live semester, or stages a future one.
- `candidate_only` crawls and imports without activating, for inspecting a candidate first.

A failed crawl can be resumed with **Re-run failed jobs**: the attempt restores fetched pages
from the run's cache.

## When it fails

- `calendar grid unreadable` / `unusable academic calendar`: NTU changed the PDF layout. The
  run summary names the failing date or legend entry; update `calendar_grid.py` and its tests in
  `ingestion/tests/test_calendar_grid.py` against the new PDF.
- `Crawled X but discovery found Y`: NTU flipped semesters during the crawl; rerun.
- Validation or publish errors: nothing was activated, so the old dataset keeps serving. Download
  the `ingestion-<run id>` artifact for the report and alias review CSV.
