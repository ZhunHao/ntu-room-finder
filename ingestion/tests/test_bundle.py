import json

from ntu_room_finder_ingest.bundle import validate_bundle, write_bundle
from ntu_room_finder_ingest.calendar import CalendarDay
from ntu_room_finder_ingest.models import ClassMeeting, OccupancyBlock, OccupancySource
from ntu_room_finder_ingest.venues import ResolvedAlias, Venue


def test_bundle_is_repeatable(tmp_path) -> None:
    sample_dataset = {
        "acadsem": "2026;1",
        "source_timestamp": "2026-09-08T00:00:00Z",
        "source_hashes": {"landing": "a" * 64, "calendar": "b" * 64, "timetables": "c" * 64},
        "calendar_days": [
            {
                "date": "2026-09-08",
                "weekday": "TUE",
                "teaching_week": 5,
                "period_type": "teaching",
                "coverage_status": "supported",
            }
        ],
        "venues": [
            {
                "venue_id": "poi_1",
                "title": "Tutorial Room + 22",
                "identifier": "LHN-02-22",
                "building_name": "The Hive",
                "floor_name": "2",
                "lat": 1.0,
                "lng": 103.0,
                "venue_type": "tutorial_room",
                "source_type_names": "Tutorial Room Plus",
                "description": "General teaching room",
                "review_status": "confirmed",
                "review_notes": "handcrafted catalog",
            }
        ],
        "venue_aliases": [
            {
                "timetable_code": "LHN-TR+22",
                "venue_id": "poi_1",
                "match_method": "confirmed",
                "confirmation_note": "matched identifier and title",
            }
        ],
        "class_meetings": [
            {
                "fingerprint": "class-1",
                "course_code": "SC1003",
                "class_index": "70211",
                "class_type": "TUT",
                "class_group": "T1",
                "day": "TUE",
                "start_minute": 570,
                "end_minute": 620,
                "timetable_code": "LHN-TR+22",
                "original_remark": "",
                "week_mask": 8191,
                "warning": None,
            }
        ],
        "occupancy_blocks": [
            {
                "fingerprint": "block-1",
                "venue_id": "poi_1",
                "day": "TUE",
                "start_minute": 570,
                "end_minute": 620,
                "week_mask": 8191,
            }
        ],
        "occupancy_sources": [{"occupancy_fingerprint": "block-1", "class_fingerprint": "class-1"}],
        "ingestion_stats": {
            "programme_options": 1,
            "raw_rows": 1,
            "unique_classes": 1,
            "occupancy_blocks": 1,
        },
        "warnings": [],
        "structural_errors": [],
    }
    first = write_bundle(sample_dataset, tmp_path / "a")
    second = write_bundle(sample_dataset, tmp_path / "b")
    assert first.content_sha256 == second.content_sha256
    assert first.dataset_id == second.dataset_id
    manifest = json.loads((tmp_path / "a" / "manifest.json").read_text())
    assert manifest["dataset_id"] == first.dataset_id
    assert manifest["content_sha256"] == first.content_sha256
    assert manifest["validation"]["publishable"] is True
    assert manifest["counts"]["occupancy_blocks"] == 1

    # Test validate_bundle directly
    val_res = validate_bundle(tmp_path / "a")
    assert val_res["publishable"] is True
    assert val_res["errors"] == []
    assert val_res["counts"]["occupancy_blocks"] == 1


def test_write_bundle_with_dataclass_models(tmp_path) -> None:
    from datetime import date

    venue = Venue(
        venue_id="poi_1",
        title="Tutorial Room + 22",
        identifier="LHN-02-22",
        building_name="The Hive",
        floor_name="2",
        lat=1.0,
        lng=103.0,
        venue_type="tutorial_room",
        source_type_names="Tutorial Room Plus",
        description="Room",
        review_status="confirmed",
        review_notes="catalog",
    )
    alias = ResolvedAlias(
        timetable_code="LHN-TR+22",
        venue_id="poi_1",
        match_method="confirmed",
        confirmation_note="note",
    )
    meeting = ClassMeeting(
        course_code="SC1003",
        index="70211",
        class_type="TUT",
        group="T1",
        day="TUE",
        start_minute=570,
        end_minute=620,
        venue_code="LHN-TR+22",
        week_mask=8191,
        remark="",
    )
    block = OccupancyBlock(
        venue_id="poi_1",
        day="TUE",
        start_minute=570,
        end_minute=620,
        week_mask=8191,
    )
    source = OccupancySource(
        occupancy_fingerprint=block.fingerprint,
        class_fingerprint=meeting.fingerprint,
    )
    cal_day = CalendarDay(
        date=date(2026, 9, 8),
        weekday="TUE",
        teaching_week=5,
        period_type="teaching",
        coverage_status="supported",
    )

    dataset = {
        "acadsem": "2026;1",
        "calendar_days": [cal_day],
        "venues": [venue],
        "venue_aliases": [alias],
        "class_meetings": [meeting],
        "occupancy_blocks": [block],
        "occupancy_sources": [source],
    }
    result = write_bundle(dataset, tmp_path / "bundle")
    val_res = validate_bundle(result.output_dir)
    assert val_res["publishable"] is True
    assert val_res["counts"]["occupancy_blocks"] == 1


def test_validate_bundle_rejects_broken_links(tmp_path) -> None:
    sample_dataset = {
        "acadsem": "2026;1",
        "calendar_days": [
            {
                "date": "2026-09-08",
                "weekday": "TUE",
                "teaching_week": 5,
                "period_type": "teaching",
                "coverage_status": "supported",
            }
        ],
        "venues": [
            {
                "venue_id": "poi_1",
                "title": "TR22",
                "identifier": "LHN-02-22",
                "building_name": "The Hive",
                "floor_name": "2",
                "lat": 1.0,
                "lng": 103.0,
                "venue_type": "tutorial_room",
                "source_type_names": "TR",
                "description": "",
                "review_status": "confirmed",
                "review_notes": "",
            }
        ],
        "venue_aliases": [],
        "class_meetings": [],
        "occupancy_blocks": [
            {
                "fingerprint": "block-1",
                "venue_id": "poi_nonexistent",
                "day": "TUE",
                "start_minute": 570,
                "end_minute": 620,
                "week_mask": 8191,
            }
        ],
        "occupancy_sources": [
            {"occupancy_fingerprint": "block-1", "class_fingerprint": "class-missing"}
        ],
        "structural_errors": ["corrupted programme format"],
    }
    result = write_bundle(sample_dataset, tmp_path / "broken")
    val_res = validate_bundle(result.output_dir)
    assert val_res["publishable"] is False
    assert any("broken venue link" in err for err in val_res["errors"])
    assert any("broken source link" in err for err in val_res["errors"])
    assert any("structural error" in err for err in val_res["errors"])


def test_validate_bundle_rejects_tampered_hash(tmp_path) -> None:
    sample_dataset = {
        "acadsem": "2026;1",
        "calendar_days": [
            {
                "date": "2026-09-08",
                "weekday": "TUE",
                "teaching_week": 5,
                "period_type": "teaching",
                "coverage_status": "supported",
            }
        ],
        "venues": [
            {
                "venue_id": "poi_1",
                "title": "TR22",
                "identifier": "LHN-02-22",
                "building_name": "The Hive",
                "floor_name": "2",
                "lat": 1.0,
                "lng": 103.0,
                "venue_type": "tutorial_room",
                "source_type_names": "TR",
                "description": "",
                "review_status": "confirmed",
                "review_notes": "",
            }
        ],
        "venue_aliases": [
            {
                "timetable_code": "TR22",
                "venue_id": "poi_1",
                "match_method": "confirmed",
                "confirmation_note": "",
            }
        ],
        "class_meetings": [
            {
                "fingerprint": "class-1",
                "course_code": "SC1003",
                "class_index": "70211",
                "class_type": "TUT",
                "class_group": "T1",
                "day": "TUE",
                "start_minute": 570,
                "end_minute": 620,
                "timetable_code": "TR22",
                "original_remark": "",
                "week_mask": 8191,
                "warning": None,
            }
        ],
        "occupancy_blocks": [
            {
                "fingerprint": "block-1",
                "venue_id": "poi_1",
                "day": "TUE",
                "start_minute": 570,
                "end_minute": 620,
                "week_mask": 8191,
            }
        ],
        "occupancy_sources": [{"occupancy_fingerprint": "block-1", "class_fingerprint": "class-1"}],
    }
    result = write_bundle(sample_dataset, tmp_path / "tampered")
    # Tamper with venues.jsonl
    venues_path = result.output_dir / "venues.jsonl"
    venues_path.write_text(venues_path.read_text() + "\n")
    val_res = validate_bundle(result.output_dir)
    assert val_res["publishable"] is False
    assert any("content hash mismatch" in err for err in val_res["errors"])
