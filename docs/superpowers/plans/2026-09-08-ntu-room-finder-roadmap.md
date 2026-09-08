# NTU Room Finder Implementation Roadmap

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the approved NTU Room Finder as four independently testable increments, ending with automated production operation.

**Architecture:** Build the deterministic Python ingestion pipeline first, then the versioned D1 data layer and read-only Hono API, then the device-agnostic React interface, and finally GitHub automation plus production rollout. Each increment consumes explicit artifacts from the previous one and can be verified without the later increments.

**Tech Stack:** Python 3.12, pytest, HTTPX, Beautiful Soup/lxml, pypdf, Tesseract fallback, TypeScript, React 19, Vite 8, Hono 4, Cloudflare Workers Static Assets, D1, Cloudflare Vitest plugin, Testing Library, Playwright, GitHub Actions

---

## Plan set and order

1. [Ingestion and alias bootstrap](./2026-09-08-ntu-room-finder-01-ingestion.md)
   - Produces a deterministic, validated dataset bundle without Cloudflare.
   - Ends with the current-semester Mac crawl and a reviewable `data/venue_aliases.csv`.
2. [D1 schema, publication, and API](./2026-09-08-ntu-room-finder-02-d1-api.md)
   - Imports versioned bundles into local D1, atomically activates them, and exposes the complete read-only API.
3. [Device-agnostic frontend](./2026-09-08-ntu-room-finder-03-responsive-frontend.md)
   - Delivers finder, planner, directory, venue details, local proximity sorting, responsive layouts, and approved monochrome doodle styling.
4. [Automation and rollout](./2026-09-08-ntu-room-finder-04-automation-rollout.md)
   - Publishes the initial remote dataset, configures event-driven GitHub ingestion and deployment, and verifies rollback and production failure states.

Do not start a later plan until the preceding plan's final verification task passes. Do not combine commits across plans.

## Shared acceptance gate

- [ ] Run the complete Python and TypeScript test suites.
- [ ] Build the Worker and frontend without warnings treated as errors.
- [ ] Verify an unsupported calendar date cannot return venue results.
- [ ] Verify a wrong-semester or failed candidate cannot replace valid live results.
- [ ] Verify browser coordinates never appear in network requests or logs.
- [ ] Verify only confidently aliased general teaching rooms are public.
- [ ] Verify narrow, medium, and wide layouts provide the same features.
- [ ] Verify every public room-status surface uses “No class scheduled” and the access caveat.

Run:

```bash
.venv/bin/python -m pytest ingestion/tests -q
npm test
npm run test:e2e
npm run build
git diff --check
```

Expected: all commands exit 0; pytest, Vitest, and Playwright report zero failures; Vite/Workers build succeeds; `git diff --check` prints nothing.
