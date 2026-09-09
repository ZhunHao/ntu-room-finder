import csv
import json
from pathlib import Path
from unittest.mock import patch

import pytest
import respx

from ntu_room_finder_ingest.cli import main

FIXTURES = Path(__file__).parent / "fixtures"


@respx.mock
def test_cli_discover(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    landing_html = (FIXTURES / "landing.html").read_text()
    cal_page_html = (FIXTURES / "academic-calendar-page.html").read_text()
    class_html = (FIXTURES / "class-schedule.html").read_text()
    calendar_text = (FIXTURES / "academic-calendar.txt").read_text()

    respx.get("https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main").respond(
        200, text=landing_html
    )
    respx.get("https://www.ntu.edu.sg/admissions/matriculation/academic-calendars").respond(
        200, text=cal_page_html
    )
    respx.get(
        "https://www.ntu.edu.sg/docs/default-source/academic-calendar/ay2026-27-semester-1.pdf"
    ).respond(200, content=b"%PDF-dummy")
    respx.post("https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main_display1").respond(
        200, text=class_html
    )

    out_file = tmp_path / "artifacts" / "discovery.json"

    with patch("ntu_room_finder_ingest.cli.extract_pdf_text", return_value=calendar_text):
        exit_code = main(["discover", "--output", str(out_file)])

    assert exit_code == 0
    captured = capsys.readouterr()
    stdout_json = json.loads(captured.out)
    assert stdout_json["status"] == "ok"
    assert stdout_json["output"] == str(out_file)

    disc_data = json.loads(out_file.read_text())
    assert disc_data["status"] == "ok"
    assert disc_data["acadsem"] == "2026;1"
    assert disc_data["programme_values"] == ["ACC;;1;F", "CSC;;1;F"]
    assert disc_data["representative_programme"] == "ACC;;1;F"
    assert disc_data["smoke_status"] == "ok"
    assert disc_data["first_teaching_day"] == "2026-08-10"
    assert "landing" in disc_data["source_hashes"]


@respx.mock
def test_cli_build_and_validate(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    landing_html = (FIXTURES / "landing.html").read_text()
    cal_page_html = (FIXTURES / "academic-calendar-page.html").read_text()
    class_html = (FIXTURES / "class-schedule.html").read_text()
    calendar_text = (FIXTURES / "academic-calendar.txt").read_text()

    respx.get("https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main").respond(
        200, text=landing_html
    )
    respx.get("https://www.ntu.edu.sg/admissions/matriculation/academic-calendars").respond(
        200, text=cal_page_html
    )
    respx.get(
        "https://www.ntu.edu.sg/docs/default-source/academic-calendar/ay2026-27-semester-1.pdf"
    ).respond(200, content=b"%PDF-dummy")
    respx.post("https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main_display1").respond(
        200, text=class_html
    )

    venues_csv = tmp_path / "venues.csv"
    with venues_csv.open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "venue_id",
                "timetable_venue",
                "title",
                "identifier",
                "building_name",
                "floor_name",
                "lat",
                "lng",
                "venue_type",
                "source_type_names",
                "description",
                "review_status",
                "review_notes",
            ]
        )
        writer.writerow(
            [
                "poi_1",
                "SPMS-TR+5",
                "Tutorial Room + 5",
                "SPMS-02-05",
                "SPMS",
                "2",
                1.34,
                103.68,
                "tutorial_room",
                "TR",
                "A tutorial room",
                "confirmed",
                "catalog",
            ]
        )

    aliases_csv = tmp_path / "aliases.csv"
    with aliases_csv.open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["timetable_venue", "venue_id", "status", "notes"])
        writer.writerow(["SPMS-TR+5", "poi_1", "confirmed", "manual mapping"])

    bundle_dir = tmp_path / "bundle"

    with patch("ntu_room_finder_ingest.cli.extract_pdf_text", return_value=calendar_text):
        exit_code = main(
            [
                "build",
                "--venues",
                str(venues_csv),
                "--aliases",
                str(aliases_csv),
                "--output",
                str(bundle_dir),
                "--delay-seconds",
                "0.0",
            ]
        )

    assert exit_code == 0
    captured = capsys.readouterr()
    build_json = json.loads(captured.out)
    assert build_json["status"] == "ok"
    assert build_json["output_dir"] == str(bundle_dir)
    assert "content_sha256" in build_json
    assert "dataset_id" in build_json

    assert (bundle_dir / "manifest.json").is_file()
    assert (bundle_dir / "report.json").is_file()
    assert (bundle_dir / "occupancy_blocks.jsonl").is_file()

    # Validate valid bundle
    val_code = main(["validate", str(bundle_dir)])
    assert val_code == 0
    val_out = json.loads(capsys.readouterr().out)
    assert val_out["publishable"] is True
    assert val_out["counts"]["occupancy_blocks"] > 0

    # Tamper with file and validate -> exits 1
    (bundle_dir / "venues.jsonl").write_text("corrupted\n")
    tampered_code = main(["validate", str(bundle_dir)])
    assert tampered_code == 1
    tampered_out = json.loads(capsys.readouterr().out)
    assert tampered_out["publishable"] is False


@respx.mock
def test_cli_suggest_aliases(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    bundle_dir = tmp_path / "bundle"
    bundle_dir.mkdir(parents=True)

    report_data = {
        "dataset_id": "2026_1_test",
        "acadsem": "2026;1",
        "unmatched_codes": ["SPMS-TR+99"],
    }
    (bundle_dir / "report.json").write_text(json.dumps(report_data))

    venues_csv = tmp_path / "venues.csv"
    with venues_csv.open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "venue_id",
                "timetable_venue",
                "title",
                "identifier",
                "building_name",
                "floor_name",
                "lat",
                "lng",
                "venue_type",
                "source_type_names",
                "description",
                "review_status",
                "review_notes",
            ]
        )
        writer.writerow(
            [
                "poi_99",
                "SPMS-TR+99",
                "Tutorial Room + 99",
                "SPMS-02-99",
                "SPMS",
                "2",
                1.34,
                103.68,
                "tutorial_room",
                "TR",
                "",
                "confirmed",
                "",
            ]
        )

    review_csv = tmp_path / "alias_review.csv"
    exit_code = main(
        [
            "suggest-aliases",
            str(bundle_dir),
            "--venues",
            str(venues_csv),
            "--output",
            str(review_csv),
        ]
    )

    assert exit_code == 0
    captured = capsys.readouterr()
    res_json = json.loads(captured.out)
    assert res_json["status"] == "ok"
    assert res_json["suggestions_count"] >= 1
    assert review_csv.is_file()
