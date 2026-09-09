import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any

from .models import ClassMeeting, OccupancyBlock, OccupancySource
from .venues import ResolvedAlias, Venue

CONTENT_FILES = (
    "calendar_days.jsonl",
    "class_meetings.jsonl",
    "occupancy_blocks.jsonl",
    "occupancy_sources.jsonl",
    "venue_aliases.jsonl",
    "venues.jsonl",
)


@dataclass(frozen=True, slots=True)
class BundleResult:
    output_dir: Path
    dataset_id: str
    content_sha256: str


def _normalize_acadsem(acadsem: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9]+", "_", acadsem).strip("_")
    return cleaned or "unknown"


def _dump_line(obj: dict[str, Any]) -> str:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, sort_keys=True) + "\n"


def _normalize_calendar_day(item: Any) -> dict[str, Any]:
    if isinstance(item, Mapping):
        d = item["date"]
        date_str = d.isoformat() if isinstance(d, date) else str(d)
        return {
            "date": date_str,
            "weekday": str(item["weekday"]),
            "teaching_week": item.get("teaching_week"),
            "period_type": str(item["period_type"]),
            "coverage_status": str(item["coverage_status"]),
        }
    d = item.date
    date_str = d.isoformat() if isinstance(d, date) else str(d)
    return {
        "date": date_str,
        "weekday": str(item.weekday),
        "teaching_week": item.teaching_week,
        "period_type": str(item.period_type),
        "coverage_status": str(item.coverage_status),
    }


def _normalize_venue(item: Any) -> dict[str, Any]:
    if isinstance(item, Venue):
        return {
            "venue_id": item.venue_id,
            "title": item.title,
            "identifier": item.identifier,
            "building_name": item.building_name,
            "floor_name": item.floor_name,
            "lat": item.lat,
            "lng": item.lng,
            "venue_type": item.venue_type,
            "source_type_names": item.source_type_names,
            "description": item.description,
            "review_status": item.review_status,
            "review_notes": item.review_notes,
        }
    if isinstance(item, Mapping):
        return {
            "venue_id": str(item["venue_id"]),
            "title": str(item.get("title", "")),
            "identifier": str(item.get("identifier", "")),
            "building_name": str(item.get("building_name", "")),
            "floor_name": str(item.get("floor_name", "")),
            "lat": float(item.get("lat", 0.0)),
            "lng": float(item.get("lng", 0.0)),
            "venue_type": str(item.get("venue_type", "")),
            "source_type_names": str(item.get("source_type_names", "")),
            "description": str(item.get("description", "")),
            "review_status": str(item.get("review_status", "")),
            "review_notes": str(item.get("review_notes", "")),
        }
    raise TypeError(f"unsupported venue type: {type(item)}")


def _normalize_alias(item: Any) -> dict[str, Any]:
    if isinstance(item, ResolvedAlias):
        return {
            "timetable_code": item.timetable_code,
            "venue_id": item.venue_id,
            "match_method": item.match_method,
            "confirmation_note": item.confirmation_note,
        }
    if isinstance(item, Mapping):
        return {
            "timetable_code": str(item["timetable_code"]),
            "venue_id": str(item["venue_id"]),
            "match_method": str(item["match_method"]),
            "confirmation_note": str(item.get("confirmation_note", "")),
        }
    raise TypeError(f"unsupported alias type: {type(item)}")


def _normalize_class_meeting(item: Any) -> dict[str, Any]:
    if isinstance(item, ClassMeeting):
        return {
            "fingerprint": item.fingerprint,
            "course_code": item.course_code,
            "class_index": item.index,
            "class_type": item.class_type,
            "class_group": item.group,
            "day": item.day,
            "start_minute": item.start_minute,
            "end_minute": item.end_minute,
            "timetable_code": item.venue_code,
            "original_remark": item.remark,
            "week_mask": item.week_mask,
            "warning": item.warning,
        }
    if isinstance(item, Mapping):
        c_index = item.get("class_index") if "class_index" in item else item.get("index", "")
        c_group = item.get("class_group") if "class_group" in item else item.get("group", "")
        t_code = (
            item.get("timetable_code") if "timetable_code" in item else item.get("venue_code", "")
        )
        o_remark = (
            item.get("original_remark") if "original_remark" in item else item.get("remark", "")
        )
        fp = item.get("fingerprint")
        if not fp:
            fp = "|".join(
                (
                    str(item["course_code"]),
                    str(c_index),
                    str(item["class_type"]),
                    str(c_group),
                    str(item["day"]),
                    str(item["start_minute"]),
                    str(item["end_minute"]),
                    str(t_code),
                    str(item["week_mask"]),
                )
            )
        return {
            "fingerprint": str(fp),
            "course_code": str(item["course_code"]),
            "class_index": str(c_index),
            "class_type": str(item["class_type"]),
            "class_group": str(c_group),
            "day": str(item["day"]),
            "start_minute": int(item["start_minute"]),
            "end_minute": int(item["end_minute"]),
            "timetable_code": str(t_code),
            "original_remark": str(o_remark),
            "week_mask": int(item["week_mask"]),
            "warning": item.get("warning"),
        }
    raise TypeError(f"unsupported class meeting type: {type(item)}")


def _normalize_occupancy_block(item: Any) -> dict[str, Any]:
    if isinstance(item, OccupancyBlock):
        return {
            "fingerprint": item.fingerprint,
            "venue_id": item.venue_id,
            "day": item.day,
            "start_minute": item.start_minute,
            "end_minute": item.end_minute,
            "week_mask": item.week_mask,
        }
    if isinstance(item, Mapping):
        fp = item.get("fingerprint")
        if not fp:
            fp = "|".join(
                (
                    str(item["venue_id"]),
                    str(item["day"]),
                    str(item["start_minute"]),
                    str(item["end_minute"]),
                    str(item["week_mask"]),
                )
            )
        return {
            "fingerprint": str(fp),
            "venue_id": str(item["venue_id"]),
            "day": str(item["day"]),
            "start_minute": int(item["start_minute"]),
            "end_minute": int(item["end_minute"]),
            "week_mask": int(item["week_mask"]),
        }
    raise TypeError(f"unsupported occupancy block type: {type(item)}")


def _normalize_occupancy_source(item: Any) -> dict[str, Any]:
    if isinstance(item, OccupancySource):
        return {
            "occupancy_fingerprint": item.occupancy_fingerprint,
            "class_fingerprint": item.class_fingerprint,
        }
    if isinstance(item, Mapping):
        return {
            "occupancy_fingerprint": str(item["occupancy_fingerprint"]),
            "class_fingerprint": str(item["class_fingerprint"]),
        }
    raise TypeError(f"unsupported occupancy source type: {type(item)}")


def _check_bundle_rules(
    calendar_days: list[dict[str, Any]],
    venues: list[dict[str, Any]],
    venue_aliases: list[dict[str, Any]],
    class_meetings: list[dict[str, Any]],
    occupancy_blocks: list[dict[str, Any]],
    occupancy_sources: list[dict[str, Any]],
    structural_errors: list[str] | None = None,
    extra_warnings: list[str] | None = None,
) -> tuple[bool, list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = list(extra_warnings or [])

    if structural_errors:
        for err in structural_errors:
            errors.append(f"structural error: {err}")

    # 1. Calendar days checks
    if not calendar_days:
        errors.append("calendar_days is empty")
    else:
        seen_dates = set()
        supported_days = 0
        prev_date = ""
        for day in calendar_days:
            d_str = day["date"]
            if d_str in seen_dates:
                errors.append(f"duplicate calendar date: {d_str}")
            seen_dates.add(d_str)
            if prev_date and d_str < prev_date:
                errors.append(f"calendar dates not sorted: {d_str} after {prev_date}")
            prev_date = d_str
            if day["coverage_status"] not in {"supported", "unsupported"}:
                errors.append(f"invalid coverage_status: {day['coverage_status']}")
            if day["coverage_status"] == "supported":
                supported_days += 1
            tw = day.get("teaching_week")
            if tw is not None and (not isinstance(tw, int) or tw < 1 or tw > 13):
                errors.append(f"invalid teaching_week: {tw}")
        if supported_days == 0:
            errors.append("no supported calendar days found")

    # 2. Venues checks
    seen_venues: set[str] = set()
    for v in venues:
        vid = v["venue_id"]
        if vid in seen_venues:
            errors.append(f"duplicate venue_id: {vid}")
        seen_venues.add(vid)
    if not venues:
        errors.append("zero mapped venues in bundle")

    # 3. Aliases checks
    seen_aliases: set[str] = set()
    for a in venue_aliases:
        code = a["timetable_code"]
        if code in seen_aliases:
            errors.append(f"alias collision: {code}")
        seen_aliases.add(code)
        if a["venue_id"] not in seen_venues:
            errors.append(f"broken venue link in alias {code} -> {a['venue_id']}")

    # 4. Class meetings checks
    seen_classes: set[str] = set()
    for c in class_meetings:
        fp = c["fingerprint"]
        if fp in seen_classes:
            errors.append(f"duplicate class meeting fingerprint: {fp}")
        seen_classes.add(fp)
        if c.get("warning"):
            warnings.append(f"{c['course_code']} ({c['class_index']}): {c['warning']}")

    # 5. Occupancy blocks checks
    seen_blocks: set[str] = set()
    for b in occupancy_blocks:
        fp = b["fingerprint"]
        if fp in seen_blocks:
            errors.append(f"duplicate occupancy block fingerprint: {fp}")
        seen_blocks.add(fp)
        if b["venue_id"] not in seen_venues:
            errors.append(f"broken venue link in block {fp} -> {b['venue_id']}")
    if not occupancy_blocks:
        errors.append("zero occupancy blocks in bundle")

    # 6. Occupancy sources checks
    seen_sources: set[tuple[str, str]] = set()
    for s in occupancy_sources:
        pair = (s["occupancy_fingerprint"], s["class_fingerprint"])
        if pair in seen_sources:
            errors.append(f"duplicate occupancy source: {pair}")
        seen_sources.add(pair)
        if s["occupancy_fingerprint"] not in seen_blocks:
            errors.append(f"broken source link to block: {s['occupancy_fingerprint']}")
        if s["class_fingerprint"] not in seen_classes:
            errors.append(f"broken source link to class: {s['class_fingerprint']}")

    # 7. Publishable criteria:
    # Nonzero mapped venues and blocks, zero errors.
    publishable = (
        len(errors) == 0
        and len(venues) > 0
        and len(occupancy_blocks) > 0
        and len(calendar_days) > 0
    )

    return publishable, errors, warnings


def write_bundle(dataset: dict[str, Any], output_dir: Path | str) -> BundleResult:
    target_dir = Path(output_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    # Normalize collections
    raw_calendar = dataset.get("calendar_days", [])
    if isinstance(raw_calendar, Mapping):
        calendar_list = [_normalize_calendar_day(v) for v in raw_calendar.values()]
    elif isinstance(raw_calendar, Iterable):
        calendar_list = [_normalize_calendar_day(v) for v in raw_calendar]
    else:
        calendar_list = []
    calendar_list.sort(key=lambda d: (d["date"], d.get("period_type", "")))

    raw_venues = dataset.get("venues", [])
    if isinstance(raw_venues, Mapping):
        venues_list = [_normalize_venue(v) for v in raw_venues.values()]
    elif isinstance(raw_venues, Iterable):
        venues_list = [_normalize_venue(v) for v in raw_venues]
    else:
        venues_list = []
    venues_list.sort(key=lambda v: v["venue_id"])

    raw_aliases = dataset.get("venue_aliases", [])
    aliases_list = [_normalize_alias(a) for a in raw_aliases]
    aliases_list.sort(key=lambda a: (a["timetable_code"], a["venue_id"]))

    raw_classes = dataset.get("class_meetings", [])
    classes_list = [_normalize_class_meeting(c) for c in raw_classes]
    classes_list.sort(key=lambda c: c["fingerprint"])

    raw_blocks = dataset.get("occupancy_blocks", [])
    blocks_list = [_normalize_occupancy_block(b) for b in raw_blocks]
    blocks_list.sort(key=lambda b: b["fingerprint"])

    raw_sources = dataset.get("occupancy_sources", [])
    sources_list = [_normalize_occupancy_source(s) for s in raw_sources]
    sources_list.sort(key=lambda s: (s["occupancy_fingerprint"], s["class_fingerprint"]))

    # Write the 6 JSONL content files
    file_data_map: dict[str, list[dict[str, Any]]] = {
        "calendar_days.jsonl": calendar_list,
        "class_meetings.jsonl": classes_list,
        "occupancy_blocks.jsonl": blocks_list,
        "occupancy_sources.jsonl": sources_list,
        "venue_aliases.jsonl": aliases_list,
        "venues.jsonl": venues_list,
    }

    for filename, items in file_data_map.items():
        filepath = target_dir / filename
        content = "".join(_dump_line(item) for item in items)
        filepath.write_text(content, encoding="utf-8")

    # Hash of ordered filenames + bytes (excluding manifest.json and report.json)
    hasher = hashlib.sha256()
    for filename in sorted(CONTENT_FILES):
        hasher.update(filename.encode("utf-8"))
        hasher.update((target_dir / filename).read_bytes())
    content_sha256 = hasher.hexdigest()

    acadsem = str(dataset.get("acadsem", "unknown"))
    norm_acadsem = _normalize_acadsem(acadsem)
    dataset_id = f"{norm_acadsem}_{content_sha256[:16]}"

    structural_errors = list(dataset.get("structural_errors", []))
    extra_warnings = list(dataset.get("warnings", []))

    publishable, validation_errors, validation_warnings = _check_bundle_rules(
        calendar_days=calendar_list,
        venues=venues_list,
        venue_aliases=aliases_list,
        class_meetings=classes_list,
        occupancy_blocks=blocks_list,
        occupancy_sources=sources_list,
        structural_errors=structural_errors,
        extra_warnings=extra_warnings,
    )

    counts = {
        "calendar_days": len(calendar_list),
        "class_meetings": len(classes_list),
        "occupancy_blocks": len(blocks_list),
        "occupancy_sources": len(sources_list),
        "venue_aliases": len(aliases_list),
        "venues": len(venues_list),
    }

    manifest = {
        "dataset_id": dataset_id,
        "acadsem": acadsem,
        "content_sha256": content_sha256,
        "source_timestamp": str(dataset.get("source_timestamp", "")),
        "source_hashes": dict(dataset.get("source_hashes", {})),
        "counts": counts,
        "validation": {
            "publishable": publishable,
            "errors": validation_errors,
            "warnings": validation_warnings,
        },
    }

    manifest_path = target_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )

    stats = dataset.get("ingestion_stats", {})
    raw_rows_count = stats.get("raw_rows", len(classes_list))
    unique_classes_count = stats.get("unique_classes", len(classes_list))
    duplicate_rows_count = stats.get(
        "duplicate_rows", max(0, raw_rows_count - unique_classes_count)
    )

    matched_codes = dataset.get(
        "matched_timetable_codes", sorted({a["timetable_code"] for a in aliases_list})
    )
    unmatched_codes = dataset.get("unmatched_timetable_codes", [])

    report = {
        "dataset_id": dataset_id,
        "acadsem": acadsem,
        "programme_count": len(dataset.get("programme_options", [])),
        "programme_values": list(dataset.get("programme_options", [])),
        "crawler_stats": dataset.get("crawler_stats", {}),
        "raw_rows": raw_rows_count,
        "duplicate_rows": duplicate_rows_count,
        "unique_classes": unique_classes_count,
        "occupancy_blocks": len(blocks_list),
        "warnings": validation_warnings,
        "structural_errors": structural_errors,
        "matched_codes": list(matched_codes),
        "unmatched_codes": list(unmatched_codes),
    }

    report_path = target_dir / "report.json"
    report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    return BundleResult(output_dir=target_dir, dataset_id=dataset_id, content_sha256=content_sha256)


def validate_bundle(bundle_dir: Path | str) -> dict[str, Any]:
    target_dir = Path(bundle_dir)
    if not target_dir.is_dir():
        return {
            "publishable": False,
            "errors": [f"bundle directory does not exist: {target_dir}"],
            "warnings": [],
            "counts": {},
            "dataset_id": "",
            "content_sha256": "",
        }

    manifest_path = target_dir / "manifest.json"
    if not manifest_path.is_file():
        return {
            "publishable": False,
            "errors": ["manifest.json is missing"],
            "warnings": [],
            "counts": {},
            "dataset_id": "",
            "content_sha256": "",
        }

    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as exc:
        return {
            "publishable": False,
            "errors": [f"manifest.json could not be read: {exc}"],
            "warnings": [],
            "counts": {},
            "dataset_id": "",
            "content_sha256": "",
        }

    errors: list[str] = []
    warnings: list[str] = []

    # Check for presence of all content files
    for fname in CONTENT_FILES:
        if not (target_dir / fname).is_file():
            errors.append(f"missing content file: {fname}")

    if errors:
        return {
            "publishable": False,
            "errors": errors,
            "warnings": warnings,
            "counts": manifest.get("counts", {}),
            "dataset_id": manifest.get("dataset_id", ""),
            "content_sha256": manifest.get("content_sha256", ""),
        }

    # Verify content hash
    hasher = hashlib.sha256()
    for filename in sorted(CONTENT_FILES):
        hasher.update(filename.encode("utf-8"))
        hasher.update((target_dir / filename).read_bytes())
    computed_sha256 = hasher.hexdigest()

    expected_sha256 = manifest.get("content_sha256", "")
    if computed_sha256 != expected_sha256:
        errors.append(f"content hash mismatch: expected {expected_sha256}, got {computed_sha256}")

    # Verify dataset_id
    acadsem = manifest.get("acadsem", "")
    norm_acadsem = _normalize_acadsem(acadsem)
    expected_dataset_id = f"{norm_acadsem}_{computed_sha256[:16]}"
    actual_dataset_id = manifest.get("dataset_id", "")
    if actual_dataset_id != expected_dataset_id:
        errors.append(
            f"dataset_id mismatch: expected {expected_dataset_id}, got {actual_dataset_id}"
        )
    if not re.match(r"^[A-Za-z0-9._-]+$", actual_dataset_id):
        errors.append(f"invalid characters in dataset_id: {actual_dataset_id}")

    # Read and parse content files
    def _read_jsonl(name: str) -> list[dict[str, Any]]:
        lines = (target_dir / name).read_text(encoding="utf-8").splitlines()
        records = []
        for line_num, line in enumerate(lines, 1):
            if line.strip():
                try:
                    records.append(json.loads(line))
                except json.JSONDecodeError as exc:
                    errors.append(f"{name}:{line_num}: invalid json: {exc}")
        return records

    calendar_days = _read_jsonl("calendar_days.jsonl")
    venues = _read_jsonl("venues.jsonl")
    venue_aliases = _read_jsonl("venue_aliases.jsonl")
    class_meetings = _read_jsonl("class_meetings.jsonl")
    occupancy_blocks = _read_jsonl("occupancy_blocks.jsonl")
    occupancy_sources = _read_jsonl("occupancy_sources.jsonl")

    # Check line counts vs manifest
    expected_counts = manifest.get("counts", {})
    actual_counts = {
        "calendar_days": len(calendar_days),
        "class_meetings": len(class_meetings),
        "occupancy_blocks": len(occupancy_blocks),
        "occupancy_sources": len(occupancy_sources),
        "venue_aliases": len(venue_aliases),
        "venues": len(venues),
    }
    for k, actual_cnt in actual_counts.items():
        exp_cnt = expected_counts.get(k)
        if exp_cnt != actual_cnt:
            errors.append(f"count mismatch for {k}: expected {exp_cnt}, got {actual_cnt}")

    # Check report.json structural errors if present
    report_path = target_dir / "report.json"
    if report_path.is_file():
        try:
            report_data = json.loads(report_path.read_text(encoding="utf-8"))
            for s_err in report_data.get("structural_errors", []):
                errors.append(f"structural error: {s_err}")
            warnings.extend(report_data.get("warnings", []))
        except (json.JSONDecodeError, OSError):
            warnings.append("report.json could not be parsed")

    # Check bundle rules
    pub, rule_errors, rule_warnings = _check_bundle_rules(
        calendar_days=calendar_days,
        venues=venues,
        venue_aliases=venue_aliases,
        class_meetings=class_meetings,
        occupancy_blocks=occupancy_blocks,
        occupancy_sources=occupancy_sources,
    )

    errors.extend(rule_errors)
    warnings.extend(rule_warnings)
    # Deduplicate while preserving order
    warnings = list(dict.fromkeys(warnings))
    errors = list(dict.fromkeys(errors))

    publishable = (len(errors) == 0) and pub

    return {
        "publishable": publishable,
        "errors": errors,
        "warnings": warnings,
        "counts": actual_counts,
        "dataset_id": actual_dataset_id,
        "content_sha256": computed_sha256,
    }
