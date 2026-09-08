# NTU Room Finder Design

Date: 2026-09-08
Status: Approved for implementation planning

## 1. Summary

NTU Room Finder is a public, device-agnostic web application that identifies general teaching rooms with no class scheduled during a requested interval. It derives this status from NTU's published class schedule and academic calendar. It does not claim that a room is open, bookable, accessible, or otherwise available.

The application serves the current 13-week main semester only. It supports ordinary Monday-to-Saturday teaching days. Recess, revision, examination periods, holidays, calendar exceptions, Sundays, Special Terms, past semesters, and future semesters are permanently outside timetable-coverage scope.

The deployed system consists of a React/Vite frontend and Hono API served by a Cloudflare Worker with Static Assets, a Cloudflare D1 database, and a GitHub Actions ingestion pipeline. A one-time crawl on the project owner's Mac will bootstrap the current-semester dataset, but no Mac-specific service or dependency will exist in the future architecture.

## 2. Goals

- Let a student find rooms with no scheduled class now, defaulting to a minimum 30-minute gap.
- Let a student search a current-semester teaching date, start time, and minimum duration.
- Filter by building and general teaching-room type.
- Optionally sort by approximate straight-line distance without sending device location to the server.
- Provide a searchable directory and Monday-to-Saturday weekly timetable for every publicly exposed venue.
- Refresh each semester without routine manual operation.
- Preserve the published source semantics and fail closed when data is missing, stale, ambiguous, or invalid.
- Publish new D1 datasets atomically and retain the previous valid version for rollback.

## 3. Non-goals

- Claiming that a room is open, unlocked, bookable, reservable, safe to enter, or physically unoccupied.
- General space, laboratory, studio, workshop, office, specialist-room, or event-space discovery.
- Exam, recess, revision, holiday, Sunday, Special Term, historical-semester, or future-semester coverage.
- Live occupancy, door-access, booking-system, or sensor integration.
- User accounts, favourites, notifications, crowd reports, or user-generated room status.
- Walking-route calculation, embedded map infrastructure, or server-side location processing.
- Offline timetable caching. Static assets may be cached, but schedule results must come from the active dataset.
- Runtime scraping by Cloudflare Cron, Workers, Queues, or Workflows.
- Scraping or depending on a map provider in production. The venue catalog is a user-curated project input.

## 4. User-facing terminology

The primary positive status is **“No class scheduled”**. The application must not substitute “available,” “free,” “vacant,” or “empty” in factual status text.

Every results surface displays:

- “Class timetable only · Access not guaranteed.”
- The source update timestamp.
- Either “No class scheduled until HH:MM” or “No later class found today.”

Playful copy is allowed in headings and supporting microcopy. Factual status, source, error, and access language remains literal and unambiguous.

## 5. Architecture

The repository contains four bounded units:

1. **Ingestion package** — discovers the current term, downloads and interprets the calendar, crawls timetable pages, normalizes rows, deduplicates records, matches venues, validates a candidate dataset, and emits a publication bundle and audit report.
2. **D1 data layer** — stores versioned venue, calendar, class, occupancy, alias, and dataset metadata; exposes typed queries to the API.
3. **Hono API** — validates public read requests, applies calendar and interval rules, queries only the active dataset, and returns source metadata with every response.
4. **React/Vite frontend** — provides the finder, planner, room directory, venue details, optional local proximity sorting, and explicit unavailable/error states.

Cloudflare Workers Static Assets serves the frontend bundle. The Worker handles `/api/*`. There is no public admin or ingestion endpoint.

GitHub Actions is the only deployed ingestion runner. It receives least-privilege D1 write credentials through GitHub repository secrets. No credential is exposed to the Worker frontend or committed to the repository.

## 6. Ingestion lifecycle

### 6.1 Triggers

A scheduled GitHub Action runs a lightweight term-discovery check once per week. It reads the live `acadsem` choices from the NTU class-schedule landing page rather than using a hard-coded semester identifier. A newly listed future semester may be prepared internally, but it is not exposed as the current semester.

A full crawl runs only:

- when a new main-semester option is first published;
- once more on the first ordinary teaching day of that semester; or
- when an authenticated maintainer invokes GitHub `workflow_dispatch` for recovery.

The first crawl of a future semester creates a validated inactive candidate. It cannot replace a still-current semester. The teaching-start crawl creates the dataset eligible for activation once the official calendar says the new semester is current. Between main semesters, the application may therefore report timetable coverage unavailable rather than expose future or previous-semester results.

There are no recurring full crawls during the middle of a semester. A failed discovery check or full crawl retries automatically but never changes the active dataset.

### 6.2 Initial Mac bootstrap

The initial current-semester crawl runs locally on this Mac through the same ingestion entry point, configuration model, parser, validation gates, output format, and publication code used by GitHub Actions.

The package must remain Linux-compatible. It must not contain absolute Mac paths, LaunchAgents, local cron jobs, machine-specific state, or assumptions about locally installed credentials. Inputs and credentials come from command arguments or environment variables. After initial publication, the Mac has no architectural role.

### 6.3 Calendar ingestion

The ingestion package discovers the current official academic-calendar PDF from NTU's academic-calendar page. It attempts layout-aware text extraction first and OCR only when a usable text layer is absent.

Publication stops unless the extracted calendar:

- identifies the same academic year and semester as the timetable;
- contains teaching weeks 1 through 13 exactly once;
- orders all teaching weeks chronologically without overlap;
- identifies recess, revision, examination, holiday, and other exception dates; and
- maps every covered date to one teaching week and one Monday-to-Saturday weekday.

Only ordinary teaching dates receive `coverage_status = supported`. All other dates receive a specific unsupported period type and never produce venue-status results. Special Terms are not eligible for activation.

### 6.4 Timetable crawling

The crawler enumerates every programme/year option presented for the active semester and fetches each page exactly once. It does not use undocumented wildcard or prefix searches and does not attempt to choose a smaller programme subset.

The NTU host is accessed with a maximum concurrency of three requests. Each request has a 30-second timeout and a small randomized inter-request delay. Transient network failures and HTTP 429 or 5xx responses receive at most three retries with exponential backoff and jitter. Permanent failures are recorded and block publication.

The job checkpoints completed programme options so that an Actions retry can resume without re-fetching successful pages. A successful candidate requires every option from the discovery manifest to reach a terminal parsed state: a recognized timetable page, or a recognized valid empty page.

Raw HTML is not stored in D1 or committed. It may be retained as a private GitHub Actions debugging artifact for at most 14 days. The normalized publication bundle and audit report are retained as workflow artifacts.

### 6.5 Row interpretation

The parser recognizes the published timetable columns and handles subordinate rows that inherit course code or index from a preceding row. It preserves exact published start and end times.

Teaching-week rules are:

- A blank remark means all teaching weeks 1–13.
- A recognized teaching-week range or list activates exactly the specified weeks.
- An unknown or malformed remark is conservatively treated as all teaching weeks and emits a warning containing the source text.

Days outside Monday through Saturday, blank venue codes, impossible times, reversed intervals, missing required inherited values, and unrecognized table structures are structural errors and block publication.

## 7. Deduplication

Deduplication occurs before any D1 import and at two independent levels.

The canonical class-meeting identity is:

`course_code + index + class_type + group + day + start + end + normalized_venue_code + week_mask`

The canonical occupancy identity is:

`venue_id + day + start + end + week_mask`

Repeated class listings across programme/year pages collapse to one class meeting. Cross-listed or distinct classes that resolve to the same room interval collapse to one occupancy block while retaining their many-to-one links in `occupancy_sources`.

D1 unique constraints enforce both identities. Retrying the same import is idempotent. Different but overlapping occupancy intervals remain separate source records; the API treats any overlap as scheduled occupancy and the weekly view may merge them visually while retaining all linked source classes.

Every crawl report includes discovered programme options, fetched pages, raw parsed rows, exact duplicate class rows, unique class meetings, unique occupancy blocks, warning counts, matched timetable codes, and unmatched timetable codes.

## 8. Venue catalog and alias bootstrap

The input venue catalog is the approved cleaned `data/venues.csv`, containing only tutorial rooms, seminar rooms, lecture theatres, and tutorial-room-plus spaces. Labs, studios, workshops, offices, I&E spaces, and specialist spaces remain excluded.

Public timetable data uses venue codes that do not always equal a POI identifier or title. The initial Mac crawl therefore generates a separate `data/venue_aliases.csv` review file without changing `data/venues.csv`.

Alias rules are:

- Case, Unicode, whitespace, dash, and plus-sign normalization may create an automatic exact match.
- One normalized timetable alias must resolve to exactly one venue ID.
- Probable or fuzzy matches are suggestions only and never enter a publishable dataset without explicit confirmation.
- Confirmed aliases are persisted in `data/venue_aliases.csv` and reused in later semesters.
- A collision, in which one alias resolves to multiple venues, blocks publication.
- New unmatched timetable codes remain absent from the public API and appear in the crawl report.

Only confidently mapped venues are publicly exposed by finder and directory endpoints. This prevents an unmapped venue from appearing to have no scheduled classes.

## 9. Logical D1 model

Every content table includes `dataset_id`, and all public reads scope through the active dataset.

- `dataset_versions`: dataset ID, academic-semester code, state, source timestamps and hashes, ingestion statistics, creation time, and activation time.
- `app_state`: singleton `active_dataset_id` pointer.
- `calendar_days`: date, weekday, teaching-week number when applicable, period type, and coverage status.
- `venues`: venue ID, title, identifier, building, floor, latitude, longitude, room type, description, and review provenance.
- `venue_aliases`: normalized timetable code, venue ID, match method, and confirmation provenance.
- `class_meetings`: stable class fingerprint, course code, index, class type, group, day, start minute, end minute, normalized timetable venue, original remark, week mask, and warning state.
- `occupancy_blocks`: stable occupancy fingerprint, venue ID, day, start minute, end minute, and week mask.
- `occupancy_sources`: occupancy fingerprint to class fingerprint association.

Required indexes cover `(dataset_id, date)`, `(dataset_id, normalized_timetable_code)`, `(dataset_id, venue_id, day, start_minute, end_minute)`, and the class and occupancy uniqueness fingerprints.

## 10. Atomic publication and rollback

Each full crawl creates a new immutable `dataset_id`. The workflow imports every candidate row under that ID while the existing active dataset continues serving users.

Before activation, the workflow reruns all schema, calendar, row, alias, referential-integrity, count, and API smoke validations against the candidate ID. Activation is one atomic update of `app_state.active_dataset_id`.

If import or validation fails, the candidate is marked failed and the pointer is unchanged. After a successful activation, the immediately previous valid dataset is retained for rollback. Datasets older than the retained rollback version may be removed only by a later successful maintenance step that never targets the active ID.

The API verifies that the active dataset's semester contains the requested current-semester date. A previous-semester dataset is not served as current data even if it remains the active pointer after a failed new-semester crawl.

## 11. Availability semantics

A supported custom-planner query supplies a current-semester calendar date, a start time aligned to ten minutes, and a positive duration aligned to ten minutes. The interval must end on the same calendar date. A “Now” query instead uses the exact current Singapore minute for overlap calculation and defaults to a 30-minute minimum duration; it is not rounded to a ten-minute boundary.

A scheduled block overlaps the requested half-open interval when:

`booking_start < requested_end AND booking_end > requested_start`

This makes exact boundaries valid: a class ending at 12:20 does not conflict with a request beginning at 12:20. An occupancy block applies only when its teaching-week bit is active for the resolved calendar date.

A venue qualifies only when no active occupancy block overlaps the entire requested interval. Results include the next applicable booking after the requested start. When one exists, the UI displays “No class scheduled until HH:MM.” When none exists later that day, it displays “No later class found today.” It never infers a building closing time.

Results contain only qualifying venues. Occupied or nonqualifying rooms are not appended below them.

Default ordering is:

1. approximate distance ascending when optional device location is active in the browser; then remaining gap descending; then building and title;
2. remaining gap descending without device location; then building and title.

If there is no later booking, the remaining gap sorts as continuing through the end of that calendar day while the UI continues to use “No later class found today.”

## 12. API

All routes are public and read-only. Every successful response includes the active dataset ID, academic-semester code, source timestamp, and coverage basis `class_timetable`.

### `GET /api/status?date=YYYY-MM-DD`

Returns the active semester, teaching week, weekday, period type, coverage status, dataset version, and source timestamp.

### `GET /api/venues/available`

For planner mode, accepts `date`, `start`, `duration`, optional repeated `building`, and optional repeated `type`. When both `date` and `start` are omitted, the endpoint enters “Now” mode using the current Singapore minute and a default duration of 30 minutes. Mixing an omitted date with an explicit start, or vice versa, is invalid. The endpoint returns only mapped venues with no overlap for the complete interval, plus next-booking and remaining-gap data.

### `GET /api/venues`

Returns the mapped venue directory with search, building, room-type, and pagination parameters. Search covers timetable code, title, identifier, and building.

### `GET /api/venues/:id?week=N`

Returns venue metadata and Monday-to-Saturday timetable blocks for one teaching week. Course references are returned with each occupied block for on-demand disclosure.

### `GET /api/buildings`

Returns building and cluster filter values with counts for the active mapped catalog.

Invalid syntax, out-of-range values, a non-ten-minute planner input, or a cross-midnight interval returns HTTP 400 with a field-specific error. A supported query with no qualifying rooms returns HTTP 200 and an empty result list. An unsupported calendar date returns HTTP 200 with `coverage_status = unsupported` and no venue results. A missing, invalid, or wrong-semester active dataset returns HTTP 503 and no venue results.

## 13. Frontend experience

### 13.1 Adaptive layout and finder

The interface adapts to available container width and input capabilities rather than detecting a device category or prioritizing one device class. Phones, tablets, laptops, and desktop displays provide the same finder, planner, directory, venue details, filters, timetable data, and error information.

- Containers below 720 CSS pixels use one stacked column and compact persistent navigation.
- Containers from 720 through 1099 CSS pixels use top navigation, an inline search/filter panel, and a centred readable results column.
- Containers at or above 1100 CSS pixels use a persistent controls column and a wider results region; selecting a venue opens its details in an adjacent panel without discarding the result list.
- Opening the same URL at any width preserves the selected mode, query, filters, teaching date, and venue.
- No action depends on hover, a touchscreen, geolocation, or a fine pointer. Keyboard, pointer, and touch input are first-class.
- Layout is driven by responsive CSS and container queries, not browser user-agent detection.

The landing screen displays the current Singapore date, time, teaching week, source timestamp, and persistent timetable/access disclaimer. A two-state control switches between “right now” and “plan ahead.”

“Right now” uses a 30-minute minimum. “Plan ahead” uses a natural calendar date, start time in ten-minute steps, and minimum duration; the student never has to choose a teaching-week number.

Building and room-type filter chips narrow results. Each card shows the room title, timetable code, building, floor when known, approximate distance when enabled, and exact “No class scheduled” wording. Tapping a card opens venue details.

### 13.2 Optional location

The application does not request location on load. It requests browser location only after the student selects “near me.” Latitude and longitude remain in browser memory and are used solely for a Haversine straight-line calculation against venue coordinates. They are not sent to the Worker, persisted, logged, or included in analytics.

Distances are labelled approximate. Denial, timeout, or unavailable geolocation preserves full functionality, disables distance, and restores remaining-gap ordering.

### 13.3 Room directory and details

A separate “all rooms” directory searches mapped venues by room code, title, or building without implying current status.

Venue details display title, timetable code, building, floor, coordinates-based external directions link, current-week status, and a week selector for teaching weeks 1–13. The weekly view has Monday-to-Saturday tabs and exact occupied blocks. Tapping an occupied block reveals contributing course codes, class type, group, and source time. No calendar grid is shown for unsupported dates.

### 13.4 Error and empty states

Distinct screens cover:

- no qualifying rooms for a valid query;
- unsupported date or period;
- timetable dataset unavailable or wrong-semester;
- request/network failure;
- location permission denied or unavailable; and
- invalid planner input.

Each state explains what is known and offers only a relevant recovery action. The application never converts an ingestion or network failure into an empty “No class scheduled” result.

## 14. Visual and content direction

The approved direction is an original monochrome hand-drawn interface influenced by the broad visual language of minimalist webcomics and hand-drawn poster work. It must not reproduce third-party characters, illustrations, logos, or branded assets.

- Interface surfaces use black ink, white or off-white paper, and grey hatching only.
- Borders, underlines, icons, and containers have controlled hand-drawn irregularity.
- The display stack is `Chalkboard SE`, `Comic Sans MS`, `Bradley Hand`, then generic cursive. Small factual metadata uses the system monospace stack for clarity.
- Small original “wandering classroom” doodle characters may use coral `#ff8065`, mint `#78d1b4`, or gold `#ffc857`.
- No other UI element uses these colours. Status is always communicated by words and shape, never colour alone.
- Decorative doodles are hidden from assistive technology and never cover controls or data.
- Headings and empty-state microcopy may be whimsical and locally conversational. Timetable status, source, access, validation, and error language remains precise.
- Interactive targets meet a 44-by-44 CSS-pixel minimum across all layouts. Focus states are visible in monochrome, all actions work without hover, and motion respects `prefers-reduced-motion`.

The approved monochrome wireframe is the visual-language reference and the narrow-container layout example, not a mobile-first product constraint. Medium and wide layouts retain the same typography, monochrome controls, irregular borders, coloured characters, status wording, and information hierarchy while applying the adaptive layout rules above. Wireframes are retained locally under `.superpowers/brainstorm/` and intentionally excluded from version control.

## 15. Reliability and observability

Candidate publication requires:

- a complete programme-option manifest with no unhandled fetch or parse failures;
- a valid matching 13-week calendar;
- valid inherited course/index data, weekdays, times, venue codes, and week masks;
- unique class and occupancy fingerprints;
- unambiguous confirmed venue aliases;
- complete foreign-key integrity;
- nonzero mapped venues and occupancy blocks; and
- passing candidate-dataset API smoke queries.

Unknown remarks are warnings because their conservative all-week interpretation cannot produce a false “No class scheduled” result. Unmatched venue codes are warnings because they remain hidden. Unexpected table structure, incomplete crawl coverage, alias collision, calendar mismatch, invalid interval, or referential-integrity failure blocks activation.

The GitHub Actions summary reports term discovery, fetch and retry counts, parser errors, warning details, raw and deduplicated counts, alias coverage, candidate validation, and the final active dataset ID. Failed jobs use normal GitHub Actions failure notifications. No additional monitoring service is required for the first version.

## 16. Security and privacy

- The API accepts only bounded read queries and uses parameterized D1 statements.
- There is no public write, admin, sync, login, or account route.
- Cloudflare credentials remain in GitHub Secrets, are masked in logs, and have only the permissions required to write the single D1 database and deploy the application.
- Local bootstrap credentials are supplied through environment variables and are never written to generated artifacts.
- Device location is never transmitted from the browser.
- The application stores no personal data.
- Rate limits and maximum page sizes protect public list and search endpoints from unbounded work.
- Error responses expose stable public codes and helpful messages, not SQL, credentials, stack traces, source HTML, or internal paths.

## 17. Test strategy

### Ingestion unit tests

- Timetable fixtures with parent and inherited rows, empty pages, repeated listings, cross-listed classes, exact duplicates, overlapping intervals, and malformed structures.
- Remark fixtures for blank, single week, range, list, odd/even patterns, and unknown text.
- Calendar fixtures with a valid text layer, OCR fallback, missing week, duplicate week, overlap, mismatched semester, and exception dates.
- Venue normalization, exact alias matching, ambiguous suggestions, collision rejection, and unmatched-code hiding.

### Data and publication tests

- Deterministic fingerprints and two-level deduplication.
- Idempotent repeated imports.
- Foreign-key and unique-constraint enforcement.
- Candidate validation and active-pointer switching.
- Failed candidate import leaves the prior pointer unchanged.
- Wrong-semester retained data is not served as current data.

### API tests

- Half-open interval boundaries, full-interval qualification, overlapping blocks, multiple active weeks, and no-later-booking behavior.
- Monday-through-Saturday support and permanent unsupported states for Sundays and excluded calendar periods.
- Valid zero-match response, invalid input, unavailable dataset, building/type filtering, directory search, and venue schedule contracts.

### Frontend tests

- Now and plan-ahead flows across narrow, medium, and wide containers without device-specific feature differences.
- Touch, mouse, trackpad, and keyboard interaction; coarse and fine pointers; zoom and text reflow.
- Results-only behavior and both default sort modes.
- Location granted, denied, unavailable, and timeout behavior with no network transmission of coordinates.
- Every unavailable, error, and empty state.
- Keyboard navigation, screen-reader labels, visible focus, accessible pointer targets, monochrome status comprehension, and reduced motion.

### Live-source smoke test

A deliberately small, non-destructive smoke job verifies that the NTU landing page and one representative timetable page still expose the expected structure. It runs only during term discovery or a full crawl, not on every code change. Any structural mismatch blocks the full publication path and preserves the active dataset.

## 18. Rollout

1. Implement and test the ingestion, calendar, venue-alias, and publication packages locally.
2. Run the current-semester crawl on this Mac and generate the alias-review file.
3. Confirm suggested aliases once and commit the approved `data/venue_aliases.csv`.
4. Publish and validate the initial versioned D1 dataset.
5. Deploy the read-only API and frontend against that dataset.
6. Enable weekly GitHub term discovery and the semester-start confirmation crawl.
7. Verify production unsupported-date, no-result, wrong-semester, location-denied, and rollback behavior.

## 19. Acceptance criteria

The first release is complete when:

- a fully automated GitHub path can discover, crawl, validate, import, and activate a new main-semester dataset without the Mac;
- the initial Mac crawl uses exactly that same ingestion path;
- only confidently mapped general teaching rooms appear publicly;
- every valid finder result has no overlapping active timetable block for the complete requested interval;
- no unsupported date, stale dataset, crawl failure, parse failure, or alias ambiguity can produce a “No class scheduled” result;
- location sorting functions locally and denial does not impair the finder;
- all approved finder, planner, directory, venue-detail, status, and failure flows pass their automated tests; and
- the production UI is device agnostic, preserves feature parity across supported viewport sizes and input methods, and matches the approved monochrome doodle direction while keeping factual timetable language clear.
