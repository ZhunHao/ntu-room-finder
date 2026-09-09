import argparse
import asyncio
import hashlib
import json
import sys
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from .bundle import validate_bundle, write_bundle
from .calendar import discover_calendar_pdf, extract_pdf_text, parse_calendar_text
from .crawler import SCHEDULE_URL, crawl_all
from .dedupe import build_occupancy, unique_classes
from .timetable import parse_landing, parse_programme_page
from .venues import Venue, VenueIndex, load_aliases, load_venues, suggest_aliases

DEFAULT_LANDING_URL = "https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main"
DEFAULT_CALENDAR_PAGE_URL = "https://www.ntu.edu.sg/admissions/matriculation/academic-calendars"


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    records = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            records.append(json.loads(line))
    return records


def run_discover(args: argparse.Namespace) -> int:
    with httpx.Client(timeout=30.0, follow_redirects=True) as client:
        # 1. Timetable landing page
        landing_res = client.get(args.landing_url)
        landing_res.raise_for_status()
        landing_html = landing_res.text
        landing_sha256 = hashlib.sha256(landing_res.content).hexdigest()
        landing = parse_landing(landing_html)

        # 2. Academic calendars page
        cal_page_res = client.get(args.calendar_page_url)
        cal_page_res.raise_for_status()
        cal_page_html = cal_page_res.text
        cal_page_sha256 = hashlib.sha256(cal_page_res.content).hexdigest()
        cal_pdf_url = discover_calendar_pdf(cal_page_html, args.calendar_page_url, landing.acadsem)

        # 3. Calendar PDF
        pdf_res = client.get(cal_pdf_url)
        pdf_res.raise_for_status()
        pdf_bytes = pdf_res.content
        cal_pdf_sha256 = hashlib.sha256(pdf_bytes).hexdigest()

        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp_file:
            tmp_pdf_path = Path(tmp_file.name)
            tmp_pdf_path.write_bytes(pdf_bytes)

        try:
            pdf_text = extract_pdf_text(tmp_pdf_path, landing.acadsem)
            calendar_map = parse_calendar_text(pdf_text, landing.acadsem)
            teaching_days = [
                d for d, cday in calendar_map.items() if cday.period_type == "teaching"
            ]
            first_teaching_day = min(teaching_days) if teaching_days else min(calendar_map.keys())
        finally:
            tmp_pdf_path.unlink(missing_ok=True)

        # 4. Representative programme live-structure smoke check
        sorted_programmes = sorted(landing.programme_values)
        if not sorted_programmes:
            raise ValueError("no programme options found")
        representative_programme = sorted_programmes[0]

        smoke_res = client.post(
            SCHEDULE_URL,
            data={
                "acadsem": landing.acadsem,
                "r_course_yr": representative_programme,
                "boption": "CLoad",
                "staff_access": "false",
            },
        )
        smoke_res.raise_for_status()
        rep_sha256 = hashlib.sha256(smoke_res.content).hexdigest()
        parse_programme_page(smoke_res.text)
        smoke_status = "ok"

    payload = {
        "status": "ok",
        "acadsem": landing.acadsem,
        "programme_values": sorted_programmes,
        "calendar_url": cal_pdf_url,
        "first_teaching_day": first_teaching_day.isoformat(),
        "representative_programme": representative_programme,
        "smoke_status": smoke_status,
        "discovered_at": datetime.now(UTC).isoformat(),
        "source_hashes": {
            "landing": landing_sha256,
            "calendar_page": cal_page_sha256,
            "calendar_pdf": cal_pdf_sha256,
            "representative_programme": rep_sha256,
        },
    }

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    sys.stdout.write(json.dumps({"status": "ok", "output": str(out_path)}, indent=2) + "\n")
    return 0


def run_build(args: argparse.Namespace) -> int:
    venues_map = load_venues(args.venues)
    aliases_list = load_aliases(args.aliases)
    venue_index = VenueIndex(aliases=aliases_list, venues=venues_map)

    with httpx.Client(timeout=30.0, follow_redirects=True) as client:
        # Landing page
        landing_res = client.get(args.landing_url)
        landing_res.raise_for_status()
        landing_sha256 = hashlib.sha256(landing_res.content).hexdigest()
        landing = parse_landing(landing_res.text)
        acadsem = landing.acadsem
        programme_values = landing.programme_values

        # Calendar
        cal_page_res = client.get(args.calendar_page_url)
        cal_page_res.raise_for_status()
        cal_pdf_url = discover_calendar_pdf(cal_page_res.text, args.calendar_page_url, acadsem)
        pdf_res = client.get(cal_pdf_url)
        pdf_res.raise_for_status()
        pdf_sha256 = hashlib.sha256(pdf_res.content).hexdigest()

        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp_file:
            tmp_pdf_path = Path(tmp_file.name)
            tmp_pdf_path.write_bytes(pdf_res.content)

        try:
            pdf_text = extract_pdf_text(tmp_pdf_path, acadsem)
            calendar_map = parse_calendar_text(pdf_text, acadsem)
            calendar_days = list(calendar_map.values())
        finally:
            tmp_pdf_path.unlink(missing_ok=True)

    out_dir = Path(args.output)
    checkpoint = Path(args.checkpoint) if args.checkpoint else out_dir / "checkpoint.json"
    raw_dir = Path(args.raw_dir) if args.raw_dir else out_dir / "raw"

    delay_seconds = getattr(args, "delay_seconds", 0.75)
    jitter = None if delay_seconds > 0 else (lambda: 0.0)
    crawl_results = asyncio.run(
        crawl_all(
            acadsem=acadsem,
            programme_values=programme_values,
            checkpoint=checkpoint,
            raw_dir=raw_dir,
            delay_seconds=delay_seconds,
            jitter=jitter,
        )
    )

    all_classes = []
    structural_errors: list[str] = []
    warnings: list[str] = []

    for prog in sorted(crawl_results.keys()):
        html = crawl_results[prog]
        try:
            meetings = parse_programme_page(html)
            all_classes.extend(meetings)
        except ValueError as exc:
            structural_errors.append(f"programme {prog}: {exc}")

    unique_class_rows = unique_classes(all_classes)
    blocks, sources, unmatched_codes = build_occupancy(unique_class_rows, venue_index)
    resolved_aliases = venue_index.resolved_aliases(row.venue_code for row in unique_class_rows)
    matched_codes = sorted({a.timetable_code for a in resolved_aliases})

    h = hashlib.sha256()
    for prog in sorted(crawl_results.keys()):
        h.update(prog.encode("utf-8"))
        h.update(crawl_results[prog].encode("utf-8"))
    timetables_sha256 = h.hexdigest()

    dataset = {
        "acadsem": acadsem,
        "source_timestamp": datetime.now(UTC).isoformat(),
        "source_hashes": {
            "landing": landing_sha256,
            "calendar": pdf_sha256,
            "timetables": timetables_sha256,
        },
        "programme_options": sorted(programme_values),
        "calendar_days": calendar_days,
        "venues": list(venues_map.values()),
        "venue_aliases": resolved_aliases,
        "class_meetings": unique_class_rows,
        "occupancy_blocks": blocks,
        "occupancy_sources": sources,
        "ingestion_stats": {
            "programme_options": len(programme_values),
            "raw_rows": len(all_classes),
            "unique_classes": len(unique_class_rows),
            "occupancy_blocks": len(blocks),
        },
        "warnings": warnings,
        "structural_errors": structural_errors,
        "matched_timetable_codes": matched_codes,
        "unmatched_timetable_codes": list(unmatched_codes),
    }

    result = write_bundle(dataset, out_dir)
    sys.stdout.write(
        json.dumps(
            {
                "status": "ok",
                "dataset_id": result.dataset_id,
                "output_dir": str(result.output_dir),
                "content_sha256": result.content_sha256,
            },
            indent=2,
        )
        + "\n"
    )
    return 0


def run_validate(args: argparse.Namespace) -> int:
    summary = validate_bundle(Path(args.bundle_dir))
    sys.stdout.write(json.dumps(summary, indent=2) + "\n")
    return 0 if summary.get("publishable") else 1


def run_suggest_aliases(args: argparse.Namespace) -> int:
    bundle_path = Path(args.bundle_dir)
    report_path = bundle_path / "report.json"
    unmatched_codes: list[str] = []

    if report_path.is_file():
        try:
            report_data = json.loads(report_path.read_text(encoding="utf-8"))
            unmatched_codes = list(report_data.get("unmatched_codes", []))
        except (json.JSONDecodeError, OSError):
            pass

    if not unmatched_codes:
        class_meetings = _read_jsonl(bundle_path / "class_meetings.jsonl")
        aliases = _read_jsonl(bundle_path / "venue_aliases.jsonl")
        class_codes = {c["timetable_code"] for c in class_meetings if "timetable_code" in c}
        alias_codes = {a["timetable_code"] for a in aliases if "timetable_code" in a}
        unmatched_codes = sorted(class_codes - alias_codes)

    venues_arg = Path(args.venues)
    venues: dict[str, Venue] = {}
    if venues_arg.is_file():
        venues = load_venues(venues_arg)
    elif (bundle_path / "venues.jsonl").is_file():
        raw_venues = _read_jsonl(bundle_path / "venues.jsonl")
        for rv in raw_venues:
            v = Venue(
                venue_id=rv["venue_id"],
                title=rv.get("title", ""),
                identifier=rv.get("identifier", ""),
                building_name=rv.get("building_name", ""),
                floor_name=rv.get("floor_name", ""),
                lat=float(rv.get("lat", 0.0)),
                lng=float(rv.get("lng", 0.0)),
                venue_type=rv.get("venue_type", ""),
                source_type_names=rv.get("source_type_names", ""),
                description=rv.get("description", ""),
                review_status=rv.get("review_status", ""),
                review_notes=rv.get("review_notes", ""),
            )
            venues[v.venue_id] = v

    out_path = Path(args.output) if args.output else bundle_path / "venue_alias_review.csv"
    suggestions = suggest_aliases(unmatched_codes, venues, output_path=out_path)

    sys.stdout.write(
        json.dumps(
            {
                "status": "ok",
                "output": str(out_path),
                "suggestions_count": len(suggestions),
            },
            indent=2,
        )
        + "\n"
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="ntu-room-ingest", description="NTU Room Finder ingestion CLI"
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    # discover
    discover_p = subparsers.add_parser(
        "discover", help="Discover term, calendar PDF, and smoke check timetable"
    )
    discover_p.add_argument(
        "--output", "-o", default="artifacts/discovery.json", help="Output path for discovery JSON"
    )
    discover_p.add_argument(
        "--landing-url", default=DEFAULT_LANDING_URL, help="URL of timetable landing page"
    )
    discover_p.add_argument(
        "--calendar-page-url",
        default=DEFAULT_CALENDAR_PAGE_URL,
        help="URL of academic calendars page",
    )

    # build
    build_p = subparsers.add_parser("build", help="Crawl timetables, map venues, build bundle")
    build_p.add_argument("--venues", default="data/venues.csv", help="Path to venues CSV")
    build_p.add_argument(
        "--aliases", default="data/venue_aliases.csv", help="Path to venue aliases CSV"
    )
    build_p.add_argument(
        "--output", "-o", default="artifacts/current", help="Output directory for dataset bundle"
    )
    build_p.add_argument("--checkpoint", default=None, help="Path to checkpoint.json")
    build_p.add_argument("--raw-dir", default=None, help="Path to raw html dir")
    build_p.add_argument("--delay-seconds", type=float, default=0.75, help="Delay between requests")
    build_p.add_argument(
        "--landing-url", default=DEFAULT_LANDING_URL, help="URL of timetable landing page"
    )
    build_p.add_argument(
        "--calendar-page-url",
        default=DEFAULT_CALENDAR_PAGE_URL,
        help="URL of academic calendars page",
    )

    # validate
    validate_p = subparsers.add_parser("validate", help="Validate a dataset bundle")
    validate_p.add_argument("bundle_dir", help="Path to dataset bundle directory")

    # suggest-aliases
    suggest_p = subparsers.add_parser(
        "suggest-aliases", help="Suggest aliases for unmatched timetable codes"
    )
    suggest_p.add_argument("bundle_dir", help="Path to dataset bundle directory")
    suggest_p.add_argument("--output", "-o", default=None, help="Output CSV path for alias review")
    suggest_p.add_argument("--venues", default="data/venues.csv", help="Path to venues CSV")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        if args.command == "discover":
            return run_discover(args)
        elif args.command == "build":
            return run_build(args)
        elif args.command == "validate":
            return run_validate(args)
        elif args.command == "suggest-aliases":
            return run_suggest_aliases(args)
        else:
            sys.stderr.write(f"Unknown command: {args.command}\n")
            return 1
    except (ValueError, RuntimeError, OSError, httpx.HTTPError) as exc:
        sys.stderr.write(f"Error: {exc}\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
