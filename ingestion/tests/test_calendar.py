from datetime import date
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from ntu_room_finder_ingest.calendar import (
    discover_calendar_pdf,
    extract_pdf_text,
    is_usable_calendar_text,
    parse_calendar_text,
)


def test_calendar_maps_supported_and_excluded_dates() -> None:
    text = (Path(__file__).parent / "fixtures" / "academic-calendar.txt").read_text()
    calendar = parse_calendar_text(text, "2026;1")
    assert calendar[date(2026, 8, 10)].teaching_week == 1
    assert calendar[date(2026, 8, 10)].coverage_status == "supported"
    assert calendar[date(2026, 9, 21)].period_type == "recess"
    assert calendar[date(2026, 9, 21)].coverage_status == "unsupported"


def test_missing_week_blocks_publication() -> None:
    with pytest.raises(ValueError, match="weeks 1 through 13"):
        parse_calendar_text("2026 Semester 1 Teaching Week 1: 10-15 Aug", "2026;1")


def test_discovers_matching_calendar_pdf() -> None:
    html = (Path(__file__).parent / "fixtures" / "academic-calendar-page.html").read_text()
    assert (
        discover_calendar_pdf(
            html,
            "https://www.ntu.edu.sg/admissions/matriculation/academic-calendars",
            "2026;1",
        )
        == "https://www.ntu.edu.sg/docs/default-source/academic-calendar/ay2026-27-semester-1.pdf"
    )


def test_sunday_inside_teaching_week_is_unsupported() -> None:
    text = (Path(__file__).parent / "fixtures" / "academic-calendar.txt").read_text()
    calendar = parse_calendar_text(text, "2026;1")
    # Date 2026-08-16 is the Sunday of Teaching Week 1 (10-16 Aug 2026)
    sunday = calendar[date(2026, 8, 16)]
    assert sunday.weekday == "SUN"
    assert sunday.coverage_status == "unsupported"
    assert sunday.period_type == "sunday"
    assert sunday.teaching_week is None


def test_duplicate_week_rejected() -> None:
    text = (
        "Academic Year 2026-27 Semester 1\n"
        "Teaching Week 1: 10 Aug 2026 - 16 Aug 2026\n"
        "Teaching Week 2: 17 Aug 2026 - 23 Aug 2026\n"
        "Teaching Week 3: 24 Aug 2026 - 30 Aug 2026\n"
        "Teaching Week 4: 31 Aug 2026 - 6 Sep 2026\n"
        "Teaching Week 5: 7 Sep 2026 - 13 Sep 2026\n"
        "Teaching Week 6: 14 Sep 2026 - 20 Sep 2026\n"
        "Teaching Week 7: 28 Sep 2026 - 4 Oct 2026\n"
        "Teaching Week 7: 5 Oct 2026 - 11 Oct 2026\n"
        "Teaching Week 8: 12 Oct 2026 - 18 Oct 2026\n"
        "Teaching Week 9: 19 Oct 2026 - 25 Oct 2026\n"
        "Teaching Week 10: 26 Oct 2026 - 1 Nov 2026\n"
        "Teaching Week 11: 2 Nov 2026 - 8 Nov 2026\n"
        "Teaching Week 12: 9 Nov 2026 - 15 Nov 2026\n"
        "Teaching Week 13: 16 Nov 2026 - 22 Nov 2026\n"
    )
    with pytest.raises(ValueError, match="duplicate teaching week: 7"):
        parse_calendar_text(text, "2026;1")


def test_overlapping_weeks_rejected() -> None:
    text = (
        "Academic Year 2026-27 Semester 1\n"
        "Teaching Week 1: 10 Aug 2026 - 18 Aug 2026\n"
        "Teaching Week 2: 17 Aug 2026 - 23 Aug 2026\n"
        "Teaching Week 3: 24 Aug 2026 - 30 Aug 2026\n"
        "Teaching Week 4: 31 Aug 2026 - 6 Sep 2026\n"
        "Teaching Week 5: 7 Sep 2026 - 13 Sep 2026\n"
        "Teaching Week 6: 14 Sep 2026 - 20 Sep 2026\n"
        "Teaching Week 7: 28 Sep 2026 - 4 Oct 2026\n"
        "Teaching Week 8: 5 Oct 2026 - 11 Oct 2026\n"
        "Teaching Week 9: 12 Oct 2026 - 18 Oct 2026\n"
        "Teaching Week 10: 19 Oct 2026 - 25 Oct 2026\n"
        "Teaching Week 11: 26 Oct 2026 - 1 Nov 2026\n"
        "Teaching Week 12: 2 Nov 2026 - 8 Nov 2026\n"
        "Teaching Week 13: 9 Nov 2026 - 15 Nov 2026\n"
    )
    with pytest.raises(ValueError, match="overlapping teaching weeks"):
        parse_calendar_text(text, "2026;1")


def test_nonchronological_weeks_rejected() -> None:
    text = (
        "Academic Year 2026-27 Semester 1\n"
        "Teaching Week 1: 17 Aug 2026 - 23 Aug 2026\n"
        "Teaching Week 2: 10 Aug 2026 - 16 Aug 2026\n"
        "Teaching Week 3: 24 Aug 2026 - 30 Aug 2026\n"
        "Teaching Week 4: 31 Aug 2026 - 6 Sep 2026\n"
        "Teaching Week 5: 7 Sep 2026 - 13 Sep 2026\n"
        "Teaching Week 6: 14 Sep 2026 - 20 Sep 2026\n"
        "Teaching Week 7: 28 Sep 2026 - 4 Oct 2026\n"
        "Teaching Week 8: 5 Oct 2026 - 11 Oct 2026\n"
        "Teaching Week 9: 12 Oct 2026 - 18 Oct 2026\n"
        "Teaching Week 10: 19 Oct 2026 - 25 Oct 2026\n"
        "Teaching Week 11: 26 Oct 2026 - 1 Nov 2026\n"
        "Teaching Week 12: 2 Nov 2026 - 8 Nov 2026\n"
        "Teaching Week 13: 9 Nov 2026 - 15 Nov 2026\n"
    )
    with pytest.raises(ValueError, match="nonchronological teaching weeks"):
        parse_calendar_text(text, "2026;1")


def test_mismatched_acadsem_rejected() -> None:
    valid_text = (Path(__file__).parent / "fixtures" / "academic-calendar.txt").read_text()
    # Different year
    with pytest.raises(ValueError, match="mismatch"):
        parse_calendar_text(valid_text, "2025;1")
    # Different semester
    with pytest.raises(ValueError, match="mismatch"):
        parse_calendar_text(valid_text, "2026;2")


def test_discover_calendar_pdf_failures() -> None:
    # Zero matches
    html_empty = "<html><body><a href='/other.pdf'>Other</a></body></html>"
    with pytest.raises(ValueError, match="no matching calendar PDF found"):
        discover_calendar_pdf(html_empty, "https://www.ntu.edu.sg/page", "2026;1")

    # Multiple matches
    html_multi = """
    <html><body>
      <a href="/docs/ay2026-27-semester-1.pdf">AY2026-27 Semester 1</a>
      <a href="/docs/ay2026-27-semester-1-alt.pdf">AY2026-27 Semester 1 Alt</a>
    </body></html>
    """
    with pytest.raises(ValueError, match="multiple matching calendar PDFs found"):
        discover_calendar_pdf(html_multi, "https://www.ntu.edu.sg/page", "2026;1")

    # Non-HTTPS link ignored
    html_http = "<html><body><a href='http://www.ntu.edu.sg/ay2026-27-semester-1.pdf'>AY2026-27 Semester 1</a></body></html>"
    with pytest.raises(ValueError, match="no matching calendar PDF found"):
        discover_calendar_pdf(html_http, "http://www.ntu.edu.sg/page", "2026;1")

    # Non-NTU domain ignored
    html_ext = "<html><body><a href='https://example.com/ay2026-27-semester-1.pdf'>AY2026-27 Semester 1</a></body></html>"
    with pytest.raises(ValueError, match="no matching calendar PDF found"):
        discover_calendar_pdf(html_ext, "https://www.ntu.edu.sg/page", "2026;1")


def test_is_usable_calendar_text() -> None:
    valid_text = (Path(__file__).parent / "fixtures" / "academic-calendar.txt").read_text()
    assert is_usable_calendar_text(valid_text, "2026;1") is True
    assert is_usable_calendar_text(valid_text, "2026;2") is False
    assert is_usable_calendar_text(valid_text, "2025;1") is False
    assert is_usable_calendar_text("incomplete calendar", "2026;1") is False


def test_extract_pdf_text_direct(tmp_path: Path) -> None:
    dummy_pdf = tmp_path / "test.pdf"
    dummy_pdf.write_bytes(b"%PDF-1.4 dummy")

    valid_text = (Path(__file__).parent / "fixtures" / "academic-calendar.txt").read_text()

    mock_page = MagicMock()
    mock_page.extract_text.return_value = valid_text
    mock_reader = MagicMock()
    mock_reader.pages = [mock_page]

    with patch("pypdf.PdfReader", return_value=mock_reader):
        result = extract_pdf_text(dummy_pdf, "2026;1")
        assert result == valid_text


def test_extract_pdf_text_ocr_fallback(tmp_path: Path) -> None:
    dummy_pdf = tmp_path / "test.pdf"
    dummy_pdf.write_bytes(b"%PDF-1.4 dummy")

    valid_text = (Path(__file__).parent / "fixtures" / "academic-calendar.txt").read_text()

    mock_page = MagicMock()
    mock_page.extract_text.return_value = ""
    mock_reader = MagicMock()
    mock_reader.pages = [mock_page]

    def fake_subprocess_run(cmd, capture_output=True, text=True, **kwargs):
        if cmd[0] == "/bin/pdftoppm":
            prefix = Path(cmd[5])
            (prefix.parent / "page-1.png").write_bytes(b"image")
            return MagicMock(returncode=0, stdout="", stderr="")
        if cmd[0] == "/bin/tesseract":
            return MagicMock(returncode=0, stdout=valid_text, stderr="")
        return MagicMock(returncode=1, stdout="", stderr="command not found")

    with (
        patch("pypdf.PdfReader", return_value=mock_reader),
        patch("shutil.which", side_effect=lambda name: f"/bin/{name}"),
        patch("subprocess.run", side_effect=fake_subprocess_run),
    ):
        result = extract_pdf_text(dummy_pdf, "2026;1")
        assert result == valid_text


def test_extract_pdf_text_ocr_unavailable(tmp_path: Path) -> None:
    dummy_pdf = tmp_path / "test.pdf"
    dummy_pdf.write_bytes(b"%PDF-1.4 dummy")

    mock_page = MagicMock()
    mock_page.extract_text.return_value = ""
    mock_reader = MagicMock()
    mock_reader.pages = [mock_page]

    with (
        patch("pypdf.PdfReader", return_value=mock_reader),
        patch("shutil.which", return_value=None),
        pytest.raises(RuntimeError, match="OCR unavailable"),
    ):
        extract_pdf_text(dummy_pdf, "2026;1")


def test_extract_pdf_text_ocr_still_unusable(tmp_path: Path) -> None:
    dummy_pdf = tmp_path / "test.pdf"
    dummy_pdf.write_bytes(b"%PDF-1.4 dummy")

    mock_page = MagicMock()
    mock_page.extract_text.return_value = ""
    mock_reader = MagicMock()
    mock_reader.pages = [mock_page]

    def fake_subprocess_run(cmd, capture_output=True, text=True, **kwargs):
        if cmd[0] == "/bin/pdftoppm":
            prefix = Path(cmd[5])
            (prefix.parent / "page-1.png").write_bytes(b"image")
            return MagicMock(returncode=0, stdout="", stderr="")
        if cmd[0] == "/bin/tesseract":
            return MagicMock(returncode=0, stdout="garbage ocr text", stderr="")
        return MagicMock(returncode=1, stdout="", stderr="command not found")

    with (
        patch("pypdf.PdfReader", return_value=mock_reader),
        patch("shutil.which", side_effect=lambda name: f"/bin/{name}"),
        patch("subprocess.run", side_effect=fake_subprocess_run),
        pytest.raises(ValueError, match="unusable academic calendar"),
    ):
        extract_pdf_text(dummy_pdf, "2026;1")
