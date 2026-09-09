#!/usr/bin/env python3
"""Normalize the supplied NTU POI export and derive teaching-venue candidates."""

from __future__ import annotations

import csv
import hashlib
import json
import re
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = PROJECT_ROOT / "data"
CSV_SOURCE = DATA_DIR / "ntu_pois_titled.csv"
JSONL_SOURCE = DATA_DIR / "ntu_pois_titled.jsonl"
MASTER_OUTPUT = DATA_DIR / "pois_clean.csv"
VENUES_OUTPUT = DATA_DIR / "venues.csv"
REPORT_OUTPUT = DATA_DIR / "cleaning_report.json"

SOURCE_FIELDS = (
    "title",
    "identifier",
    "buildingName",
    "floorName",
    "lat",
    "lng",
    "typeNames",
    "description",
)
GENERAL_TYPES = {
    "Tutorial Room Plus": "tutorial_room",
    "Tutorial Room": "tutorial_room",
    "Lecture Theatre": "lecture_theatre",
    "Seminar Room": "seminar_room",
}
SPECIALIST_TITLE_PATTERN = re.compile(
    r"\b(?:lab|laboratory|studio|workshop|office)\b", re.IGNORECASE
)


def normalize_text(value: object) -> str:
    text = "" if value is None else str(value)
    text = unicodedata.normalize("NFKC", text)
    return re.sub(r"\s+", " ", text).strip()


def normalize_coordinate(value: object) -> str:
    text = normalize_text(value)
    if not text:
        return ""
    return f"{float(text):.8f}".rstrip("0").rstrip(".")


def normalize_row(row: dict[str, object]) -> dict[str, str]:
    normalized = {field: normalize_text(row.get(field)) for field in SOURCE_FIELDS}
    normalized["lat"] = normalize_coordinate(normalized["lat"])
    normalized["lng"] = normalize_coordinate(normalized["lng"])
    normalized["typeNames"] = "|".join(
        dict.fromkeys(
            normalize_text(name)
            for name in normalized["typeNames"].split("|")
            if normalize_text(name)
        )
    )
    return normalized


def row_key(row: dict[str, str]) -> tuple[str, ...]:
    return tuple(row[field] for field in SOURCE_FIELDS)


def record_id(row: dict[str, str]) -> str:
    digest = hashlib.sha256("\x1f".join(row_key(row)).encode()).hexdigest()[:16]
    return f"poi_{digest}"


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def read_sources() -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    with CSV_SOURCE.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if tuple(reader.fieldnames or ()) != SOURCE_FIELDS:
            raise ValueError(f"Unexpected CSV columns: {reader.fieldnames}")
        csv_rows = [normalize_row(row) for row in reader]

    jsonl_rows = []
    with JSONL_SOURCE.open(encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, 1):
            if not line.strip():
                continue
            try:
                jsonl_rows.append(normalize_row(json.loads(line)))
            except json.JSONDecodeError as error:
                raise ValueError(f"Invalid JSONL on line {line_number}: {error}") from error

    if [row_key(row) for row in csv_rows] != [row_key(row) for row in jsonl_rows]:
        raise ValueError("CSV and JSONL sources do not contain the same ordered records")

    return csv_rows, jsonl_rows


def exact_deduplicate(rows: list[dict[str, str]]) -> list[dict[str, str]]:
    output = []
    seen = set()
    for row in rows:
        key = row_key(row)
        if key in seen:
            continue
        seen.add(key)
        output.append(row)
    return output


def write_csv(path: Path, fieldnames: list[str], rows: list[dict[str, object]]) -> None:
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    csv_rows, jsonl_rows = read_sources()
    clean_rows = exact_deduplicate(csv_rows)

    identifiers: defaultdict[str, list[dict[str, str]]] = defaultdict(list)
    for row in clean_rows:
        if row["identifier"]:
            identifiers[row["identifier"]].append(row)
    duplicate_identifiers = {
        identifier: rows for identifier, rows in identifiers.items() if len(rows) > 1
    }

    master_rows = []
    for row in clean_rows:
        master_rows.append(
            {
                "record_id": record_id(row),
                "title": row["title"],
                "identifier": row["identifier"],
                "building_name": row["buildingName"],
                "floor_name": row["floorName"],
                "lat": row["lat"],
                "lng": row["lng"],
                "type_names": row["typeNames"],
                "description": row["description"],
                "duplicate_identifier": str(
                    bool(row["identifier"] and row["identifier"] in duplicate_identifiers)
                ).lower(),
            }
        )
    master_rows.sort(
        key=lambda row: (
            str(row["building_name"]).casefold(),
            str(row["title"]).casefold(),
            str(row["identifier"]).casefold(),
            str(row["record_id"]),
        )
    )

    initially_typed = []
    excluded_specialist_title = []
    excluded_repurposed_title = []
    for row in clean_rows:
        types = [name for name in row["typeNames"].split("|") if name]
        matched_types = [name for name in types if name in GENERAL_TYPES]
        if not matched_types:
            continue
        initially_typed.append(row)
        if SPECIALIST_TITLE_PATTERN.search(row["title"]):
            excluded_specialist_title.append(row)
            continue
        if "i&e" in row["title"].casefold():
            excluded_repurposed_title.append(row)
            continue
        if (
            "(nec)" in row["title"].casefold()
            or row["identifier"].upper().startswith("NEC-")
            or "nanyang executive centre" in row["title"].casefold()
        ):
            excluded_specialist_title.append(row)
            continue

    candidate_rows = [
        row
        for row in initially_typed
        if row not in excluded_specialist_title and row not in excluded_repurposed_title
    ]
    candidate_titles = Counter(row["title"].casefold() for row in candidate_rows)

    venue_rows = []
    for row in candidate_rows:
        types = [name for name in row["typeNames"].split("|") if name]
        matched_types = [name for name in types if name in GENERAL_TYPES]
        venue_type = GENERAL_TYPES[matched_types[0]]
        review_notes = []
        for field, label in (
            ("identifier", "missing identifier"),
            ("buildingName", "missing building"),
            ("floorName", "missing floor"),
        ):
            if not row[field]:
                review_notes.append(label)
        if row["identifier"] in duplicate_identifiers:
            review_notes.append("duplicate identifier")
        if candidate_titles[row["title"].casefold()] > 1:
            review_notes.append("duplicate title")
        if len(types) > 1:
            review_notes.append("multiple source types")
        if "UOB Innovation Hub" in row["buildingName"]:
            review_notes.append("verify current room use")

        venue_rows.append(
            {
                "venue_id": record_id(row),
                "timetable_venue": "",
                "title": row["title"],
                "identifier": row["identifier"],
                "building_name": row["buildingName"],
                "floor_name": row["floorName"],
                "lat": row["lat"],
                "lng": row["lng"],
                "venue_type": venue_type,
                "source_type_names": row["typeNames"],
                "description": row["description"],
                "review_status": "needs_review" if review_notes else "ready_for_mapping",
                "review_notes": "; ".join(review_notes),
            }
        )
    venue_rows.sort(
        key=lambda row: (
            str(row["building_name"]).casefold(),
            str(row["title"]).casefold(),
            str(row["identifier"]).casefold(),
            str(row["venue_id"]),
        )
    )

    write_csv(MASTER_OUTPUT, list(master_rows[0]), master_rows)
    write_csv(VENUES_OUTPUT, list(venue_rows[0]), venue_rows)

    missing_fields = {
        field: sum(not row[field] for row in clean_rows) for field in SOURCE_FIELDS
    }
    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "sources": {
            CSV_SOURCE.name: {
                "sha256": file_sha256(CSV_SOURCE),
                "logical_records": len(csv_rows),
            },
            JSONL_SOURCE.name: {
                "sha256": file_sha256(JSONL_SOURCE),
                "logical_records": len(jsonl_rows),
            },
            "sources_match_in_order": True,
        },
        "normalization": [
            "Unicode NFKC normalization",
            "trimmed and collapsed whitespace",
            "coordinates rounded to at most 8 decimal places",
            "duplicate type labels removed while preserving order",
            "column names converted to snake_case in outputs",
        ],
        "master": {
            "source_records": len(csv_rows),
            "clean_records": len(clean_rows),
            "exact_duplicates_removed": len(csv_rows) - len(clean_rows),
            "missing_fields": missing_fields,
            "duplicate_identifier_groups": len(duplicate_identifiers),
            "duplicate_identifiers": {
                identifier: [record_id(row) for row in rows]
                for identifier, rows in sorted(duplicate_identifiers.items())
            },
        },
        "venues": {
            "included_records": len(venue_rows),
            "selection_types": sorted(GENERAL_TYPES),
            "typed_records_before_title_exclusions": len(initially_typed),
            "specialist_title_exclusions": len(excluded_specialist_title),
            "repurposed_i_and_e_exclusions": len(excluded_repurposed_title),
            "review_status": dict(Counter(row["review_status"] for row in venue_rows)),
            "venue_types": dict(Counter(row["venue_type"] for row in venue_rows)),
            "timetable_venue_is_intentionally_blank": True,
        },
        "outputs": [MASTER_OUTPUT.name, VENUES_OUTPUT.name, REPORT_OUTPUT.name],
    }
    REPORT_OUTPUT.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
