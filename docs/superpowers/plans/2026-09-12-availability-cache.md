# Availability response cache

## Design

Cache successful supported availability responses for five minutes, after request
validation and fresh D1 reads of the active dataset and requested calendar day.
This removes the occupancy query on a cache hit while retaining immediate
visibility of dataset activation, missing datasets, and unsupported coverage.

The key includes the full response metadata, calendar day, resolved date and
start minute, duration, and sorted unique building and venue-type filters. “Now”
is resolved before lookup, so a different minute or Singapore date uses a different
key. Explicit planner requests and Now can share an entry when their resolved
parameters match. SHA-256 keeps key URLs bounded even with maximum-length filters.

Use a named `availability-v1` Cloudflare Cache API namespace, with request-origin
URLs. Increment the namespace/path version if response or availability semantics
change. Store an internal copy with `Cache-Control: public, max-age=300`; return
`Cache-Control: no-store` to browsers so they always reach the Worker to resolve
Now and check current status. The diagnostic `X-Availability-Cache` header reports
HIT, MISS, or BYPASS on cache-eligible responses.

Only successful responses enter the cache, including legitimate empty results.
Invalid requests, unsupported coverage, cross-midnight Now responses, and errors
remain outside it. Cache reads fail open to D1. Cache writes run in `waitUntil`,
with failures logged and contained. A D1 error still propagates normally; this is
not a stale-on-error cache.

Published datasets are treated as immutable. An in-place edit to occupancy or
venue rows within the same dataset can remain cached for up to five minutes;
publish corrections as a new dataset for immediate visibility. Metadata/calendar
changes alter the key or bypass the cache after fresh validation. Old entries
expire naturally and cannot mask a newly activated dataset.

Cache contents are local to the Cloudflare data center. Misses and evictions are
normal, and concurrent cold requests may each query D1. The five-minute TTL is a
maximum retention period, not a guarantee of a hit. See the
[Cloudflare Cache API documentation](https://developers.cloudflare.com/workers/runtime-apis/cache/).

## Implementation and checks

- [x] Add a failing integration test proving the current route repeats its
      occupancy query for normalized equivalent requests.
- [x] Implement `src/worker/availability-cache.ts` and integrate it after
      `loadStatus` and the supported-interval guards.
- [x] Verify exact-key separation, normalized filters, fresh Now minutes,
      dataset activation, calendar changes, missing status, empty results, and errors.
- [x] Verify cache open, match, and put failures against real D1 queries.
- [x] Verify typechecking and production build.

Verification passed: 172 Worker tests and 96 unit/React tests, typechecking,
production build, formatting, and diff checks. Independent review found no
correctness issues; its suggested TTL/eviction regression check was added and
passed. Publication scripts and database writes are unchanged in this step.

The tests use the real local Cache API and D1, with query recording around the
route. An equivalent second request executes only two status/calendar queries,
instead of three queries including the expensive availability scan. Cache writes
do not write to D1. Traffic-wide savings depend on the actual cache-hit rate.

## Deployment

No database migration or new binding is needed for this step. Deploy the Worker
build to enable it. Deployment completed on 2026-09-12 as version
`57fdceb2-21b9-4b2c-87db-cc76b11bf0a9`. Production health returned 200; two
identical planner requests returned MISS then HIT with identical JSON (134 rooms)
and browser `no-store`. Future deployments should use pushes to remote `main`,
which triggers the configured automatic deployment, rather than direct Wrangler
deployment. To verify future deployments, request
the same supported planner URL twice from the same location and check for MISS
then HIT, identical JSON, and browser `no-store`. Check D1 query insights to assess
the production hit-rate benefit. Rolling back the Worker restores uncached reads;
old cache entries expire independently.
