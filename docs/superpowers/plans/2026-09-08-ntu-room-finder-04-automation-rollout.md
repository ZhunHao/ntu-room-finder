# NTU Room Finder Automation and Rollout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish the initial current-semester dataset and application, then operate semester discovery, full ingestion, deployment, smoke checks, and rollback through GitHub Actions without depending on the Mac.

**Architecture:** One least-privilege Cloudflare D1 binding serves both local and remote environments. A scheduled/manual ingestion workflow decides whether a full crawl is due, publishes only validated candidates, and retains diagnostics; a separate deployment workflow tests and deploys application code from `main`.

**Tech Stack:** GitHub Actions, Python 3.12, Node.js 24, Wrangler 4, Cloudflare Workers and D1, `cloudflare/wrangler-action@v4`, `actions/upload-artifact@v4`

---

## File structure

```text
.github/workflows/
├── deploy.yml
└── ingest.yml
scripts/
├── decide-ingestion.mjs
├── production-smoke.mjs
└── rollback-dataset.mjs
docs/operations/
└── room-finder-runbook.md
test/automation/
├── decide-ingestion.test.ts
└── rollback.test.ts
```

### Task 1: Provision and bind the production D1 database

**Files:**
- Modify: `wrangler.jsonc`
- Create: `docs/operations/room-finder-runbook.md`

- [ ] **Step 1: Verify Cloudflare authentication without changing resources**

Run: `npx wrangler whoami`

Expected: the intended Cloudflare account is displayed. Stop if the account is wrong or authentication is absent.

- [ ] **Step 2: Create the APAC D1 database and update configuration automatically**

Run: `npx wrangler d1 create ntu-room-finder --location apac --binding DB --update-config`

Expected: Wrangler creates one D1 database and replaces the `local-dev` sentinel in `wrangler.jsonc` with the returned UUID. Do not run the command again when `wrangler.jsonc` already contains a real UUID.

- [ ] **Step 3: Apply migrations remotely and verify the empty pointer**

Run:

```bash
npx wrangler d1 migrations apply ntu-room-finder --remote
npx wrangler d1 execute ntu-room-finder --remote --command "SELECT key, value FROM app_state"
```

Expected: migrations apply successfully and `active_dataset_id` is null.

- [ ] **Step 4: Document required repository secrets and token scope**

In `docs/operations/room-finder-runbook.md`, specify `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The token must be restricted to the intended account, this Worker, and this D1 database with Worker deploy and D1 edit permissions only. Document local use through process environment variables; prohibit `.dev.vars`, shell-profile, artifact, and repository storage of the token.

- [ ] **Step 5: Commit configuration and runbook**

```bash
git add wrangler.jsonc docs/operations/room-finder-runbook.md
git commit -m "ops: bind production D1 database"
```

### Task 2: Implement semester-aware ingestion decisions

**Files:**
- Create: `scripts/decide-ingestion.mjs`
- Create: `test/automation/decide-ingestion.test.ts`

- [ ] **Step 1: Write failing decision tests**

```typescript
import { describe, expect, it } from "vitest";
import { decideIngestion } from "../../scripts/decide-ingestion.mjs";

describe("ingestion decision", () => {
  it("crawls a newly published main semester", () => {
    expect(decideIngestion({ discovered: "2026;1", active: "2025;2", today: "2026-06-01", firstTeachingDay: "2026-08-10", forced: false })).toEqual({ runFull: true, activate: false, reason: "new-semester" });
  });

  it("crawls and activates on the first teaching day", () => {
    expect(decideIngestion({ discovered: "2026;1", active: "2025;2", today: "2026-08-10", firstTeachingDay: "2026-08-10", forced: false })).toEqual({ runFull: true, activate: true, reason: "teaching-start" });
  });

  it("does not crawl mid-semester", () => {
    expect(decideIngestion({ discovered: "2026;1", active: "2026;1", today: "2026-09-09", firstTeachingDay: "2026-08-10", forced: false })).toEqual({ runFull: false, activate: false, reason: "unchanged" });
  });

  it("keeps a forced validation crawl inactive", () => {
    expect(decideIngestion({ discovered: "2026;1", active: "2026;1", today: "2026-09-09", firstTeachingDay: "2026-08-10", forced: true, candidateOnly: true })).toEqual({ runFull: true, activate: false, reason: "manual-candidate" });
  });
});
```

- [ ] **Step 2: Run and verify missing-module failure**

Run: `npm run test:unit -- test/automation/decide-ingestion.test.ts`

Expected: FAIL because `decide-ingestion.mjs` does not exist.

- [ ] **Step 3: Implement the pure decision function and CLI**

The function handles `candidateOnly` first, gives `teaching-start` precedence over `new-semester`, gives an ordinary manual force precedence over both, rejects Special Term identifiers ending in `;S`, and otherwise returns `unchanged`. The CLI reads `acadsem` and `first_teaching_day` from discovery JSON, reads the active D1 query JSON, computes the current `Asia/Singapore` date, and consumes the `force_full` and `candidate_only` boolean inputs; it writes `run_full`, `activate`, `reason`, and `acadsem` to `$GITHUB_OUTPUT` when present and prints the same object as JSON.

- [ ] **Step 4: Verify and commit**

Run: `npm run test:unit -- test/automation/decide-ingestion.test.ts && npm run typecheck`

Expected: all decision tests pass.

```bash
git add scripts/decide-ingestion.mjs test/automation/decide-ingestion.test.ts
git commit -m "feat: decide semester ingestion events"
```

### Task 3: Add the scheduled and manually recoverable ingestion workflow

**Files:**
- Create: `.github/workflows/ingest.yml`
- Modify: `docs/operations/room-finder-runbook.md`

- [ ] **Step 1: Add the exact workflow triggers and safety settings**

```yaml
name: Ingest timetable

on:
  schedule:
    - cron: "17 18 * * 0"
  workflow_dispatch:
    inputs:
      force_full:
        description: Run a full crawl even when the semester is unchanged
        required: true
        default: false
        type: boolean
      candidate_only:
        description: Import the validated dataset without activating it
        required: true
        default: false
        type: boolean

permissions:
  contents: read

concurrency:
  group: timetable-ingestion
  cancel-in-progress: false
```

The schedule runs Monday at 02:17 Singapore time. The non-round minute reduces contention on shared GitHub scheduler capacity.

- [ ] **Step 2: Add the discovery job**

Use `actions/checkout@v6`, `actions/setup-python@v6` with Python 3.12 and pip cache, and `actions/setup-node@v5` with Node 24 and npm cache. Install `poppler-utils` and `tesseract-ocr` so calendar discovery retains its fail-safe OCR path, then install project dependencies with `pip install -e 'ingestion[dev]'` and `npm ci`. Run ingestion discovery, query `app_state` plus active `acadsem` through `wrangler d1 execute --remote`, and run `decide-ingestion.mjs`. Expose its four outputs at job level. This discovery job fetches one timetable landing page, one calendar page, one calendar PDF, and exactly one sorted representative programme page for the live-structure smoke check; it never performs a full programme crawl.

- [ ] **Step 3: Add the conditional full-crawl and publication job**

The job runs only when `needs.discover.outputs.run_full == 'true'`. Install `poppler-utils` and `tesseract-ocr`, build the candidate, generate alias diagnostics, and validate locally. Stop before remote import if any confirmed alias collides, the crawl is incomplete, or the candidate is not publishable. The `candidate_only=true` dispatch input overrides the automatic decision to `activate=false`. When `activate=false`, import the candidate without executing `999-activate.sql`. When `activate=true`, run the complete remote publisher.

Restore a prior attempt's raw pages and checkpoint before crawling, then save the current attempt's state even when a later step fails:

```yaml
- name: Restore crawl checkpoint
  uses: actions/cache/restore@v4
  with:
    path: |
      artifacts/checkpoint/
      artifacts/current/raw/
    key: crawl-${{ github.run_id }}-${{ github.run_attempt }}
    restore-keys: |
      crawl-${{ github.run_id }}-

- name: Save crawl checkpoint
  if: always()
  uses: actions/cache/save@v4
  with:
    path: |
      artifacts/checkpoint/
      artifacts/current/raw/
    key: crawl-${{ github.run_id }}-${{ github.run_attempt }}
```

The crawler validates each restored file and refetches it when the checkpoint entry or raw body is missing or corrupt. The runbook must say that GitHub's **Re-run failed jobs** command keeps the same run ID and increments the attempt number, allowing the restore prefix to reuse completed pages.

Pass only these secrets to steps requiring Wrangler:

```yaml
env:
  CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
  CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
```

- [ ] **Step 4: Retain diagnostics for fourteen days even on failure**

Before artifact upload, append a Markdown table to `$GITHUB_STEP_SUMMARY` with academic semester, discovery reason, representative-page smoke status, discovered/fetched/retried/failed page counts, raw/duplicate/unique class counts, unique occupancy count, warning and structural-error counts, matched/unmatched alias counts, candidate validation state, activation decision, and final active dataset ID. Values come from `artifacts/discovery.json`, `artifacts/current/report.json`, the publisher JSON output, and a final read-only D1 query; missing files render as `not reached`, never as zero.

```yaml
- name: Upload ingestion diagnostics
  if: always()
  uses: actions/upload-artifact@v4
  with:
    name: ingestion-${{ github.run_id }}
    path: |
      artifacts/discovery.json
      artifacts/current/manifest.json
      artifacts/current/report.json
      artifacts/current/venue_alias_review.csv
      artifacts/current/raw/
    if-no-files-found: warn
    retention-days: 14
```

- [ ] **Step 5: Validate workflow syntax and commit**

Run: `npx prettier --check .github/workflows/ingest.yml && npm run test:unit -- test/automation/decide-ingestion.test.ts`

Expected: Prettier and decision tests pass.

```bash
git add .github/workflows/ingest.yml docs/operations/room-finder-runbook.md
git commit -m "ci: automate semester timetable ingestion"
```

### Task 4: Add tested Worker deployment

**Files:**
- Create: `.github/workflows/deploy.yml`
- Modify: `docs/operations/room-finder-runbook.md`

- [ ] **Step 1: Add CI and deployment gates**

```yaml
name: Test and deploy

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: production-deploy
  cancel-in-progress: false
```

The test job installs Python 3.12 and Node 24, runs the full ingestion tests and Ruff checks, then `npm ci`, `npm test`, `npm run typecheck`, `npm run build`, and Playwright Chromium tests. Cache pip, npm, and Playwright browser downloads using their lockfile hashes.

- [ ] **Step 2: Deploy only after tests pass**

```yaml
- name: Deploy Worker and static assets
  uses: cloudflare/wrangler-action@v4
  with:
    apiToken: ${{ secrets.CLOUDFLARE_API_TOKEN }}
    accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
    wranglerVersion: "4.129.1"
    command: deploy
```

Put this step in a `deploy` job with `needs: test`. Do not deploy pull-request code or a failed `main` build.

- [ ] **Step 3: Add a post-deploy smoke request**

Capture the action's deployment URL and run `node scripts/production-smoke.mjs --base-url "$DEPLOYMENT_URL"`. The script must assert `/api/health` is 200, `/api/status` contains source metadata or the intentional 503 code, a known unsupported date yields no venues, and no response exposes stack traces.

- [ ] **Step 4: Verify YAML and commit**

Run: `npx prettier --check .github/workflows/deploy.yml && npm test && npm run build`

Expected: formatting, tests, and build pass.

```bash
git add .github/workflows/deploy.yml scripts/production-smoke.mjs docs/operations/room-finder-runbook.md
git commit -m "ci: test and deploy room finder"
```

### Task 5: Publish the initial Mac-built dataset

**Files:**
- Modify only when correcting verified defects: `data/venue_aliases.csv`, ingestion code, or publication scripts

- [ ] **Step 1: Confirm the local bundle is current and publishable**

Run:

```bash
.venv/bin/ntu-room-ingest validate artifacts/current-confirmed
node scripts/render-d1-sql.mjs --bundle artifacts/current-confirmed
```

Expected: validation reports the current main semester, 13 valid teaching weeks, no structural errors, no alias collisions, and nonzero mapped occupancy.

- [ ] **Step 2: Apply remote migrations and import without activation**

Run: `node scripts/publish-dataset.mjs --bundle artifacts/current-confirmed --database ntu-room-finder --remote --no-activate`

Expected: all candidate tables import, remote integrity/count checks pass, and `app_state` remains unchanged.

- [ ] **Step 3: Activate through the separately rendered final batch**

Run: `npx wrangler d1 execute ntu-room-finder --remote --file artifacts/current-confirmed/sql/999-activate.sql`

Expected: exactly one dataset is active and `app_state.active_dataset_id` equals its ID.

- [ ] **Step 4: Run production API and browser smoke checks**

Run: `node scripts/production-smoke.mjs --base-url "$ROOM_FINDER_PRODUCTION_URL" && npm run test:e2e -- --project=chromium-production`

Expected: health, source metadata, supported finder, unsupported-date, directory, venue detail, and device-width smoke paths pass.

- [ ] **Step 5: Record the release without committing generated data**

Add the activated dataset ID, source timestamp, content hash, deployment URL, and smoke result to the GitHub deployment summary or release notes. Do not commit the generated bundle or credentials.

### Task 6: Add and test rollback operations

**Files:**
- Create: `scripts/rollback-dataset.mjs`
- Create: `test/automation/rollback.test.ts`
- Modify: `docs/operations/room-finder-runbook.md`

- [ ] **Step 1: Write failing rollback tests**

Test that rollback requires an explicit retained dataset ID, refuses the active or failed ID, verifies matching `acadsem`, prints the current and target IDs before mutation, and generates one D1 batch file that marks current as retained, target as active, and changes the pointer without explicit transaction statements.

- [ ] **Step 2: Implement dry-run-first rollback**

`rollback-dataset.mjs --database ntu-room-finder --target "$RETAINED_DATASET_ID"` performs validation and prints SQL without executing it. Execution requires the additional `--apply` flag. The script must reject remote use when the configured UUID is still `local-dev` and must query the target before rendering SQL.

- [ ] **Step 3: Add the exact recovery sequence to the runbook**

Document: inspect `/api/status`; inspect GitHub ingestion summary; list `dataset_versions`; run rollback without `--apply`; compare printed current/target semester and source timestamps; run with `--apply`; rerun production smoke; open an issue containing only public dataset IDs and error codes.

- [ ] **Step 4: Verify and commit**

Run: `npm run test:unit -- test/automation/rollback.test.ts && npm run typecheck`

Expected: rollback tests pass and TypeScript exits 0.

```bash
git add scripts/rollback-dataset.mjs test/automation/rollback.test.ts docs/operations/room-finder-runbook.md
git commit -m "ops: add safe dataset rollback"
```

### Task 7: Final operational acceptance gate

**Files:**
- Modify only to correct failures found by this gate.

- [ ] **Step 1: Trigger the scheduled workflow path without forcing a crawl**

Run the GitHub `workflow_dispatch` with `force_full=false`.

Expected: discovery succeeds and reports `unchanged`; no full crawl or D1 write job runs mid-semester.

- [ ] **Step 2: Trigger a forced candidate build without activation**

Run `workflow_dispatch` with `force_full=true` and `candidate_only=true`.

Expected: full crawl, parsing, deduplication, alias matching, bundle validation, inactive import, and diagnostic artifact upload succeed; live dataset ID remains unchanged.

- [ ] **Step 3: Exercise rollback as a dry run**

Run: `node scripts/rollback-dataset.mjs --database ntu-room-finder --target "$RETAINED_DATASET_ID"`

Expected: validated SQL is printed and no remote state changes because `--apply` is absent.

- [ ] **Step 4: Run the complete repository gate**

Run:

```bash
.venv/bin/pytest ingestion/tests -q
.venv/bin/ruff check ingestion
.venv/bin/ruff format --check ingestion
npm test
npm run typecheck
npm run build
npm run test:e2e
node scripts/production-smoke.mjs --base-url "$ROOM_FINDER_PRODUCTION_URL"
git status --short
```

Expected: every test and check exits 0; production smoke passes; `git status --short` shows no unintended generated files or credential files.

- [ ] **Step 5: Commit only fixes discovered by the gate**

Use a narrowly scoped commit naming the observed defect. Skip this step when the gate passes without source changes.
