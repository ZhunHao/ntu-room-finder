from pathlib import Path

import pytest

from ntu_room_finder_ingest.timetable import parse_landing, parse_programme_page

FIXTURES = Path(__file__).parent / "fixtures"


def test_landing_discovers_term_and_programmes() -> None:
    result = parse_landing((FIXTURES / "landing.html").read_text())
    assert result.acadsem == "2026;1"
    assert result.programme_values == ("ACC;;1;F", "CSC;;1;F")


def test_subrow_inherits_course_and_index() -> None:
    rows = parse_programme_page((FIXTURES / "class-schedule.html").read_text())
    assert rows[1].course_code == "SC1003"
    assert rows[1].index == "70211"
    assert rows[1].week_mask == sum(1 << (week - 1) for week in range(3, 14))


def test_recognized_empty_course_is_valid() -> None:
    assert parse_programme_page((FIXTURES / "class-schedule-empty.html").read_text()) == []


def test_unrecognized_table_fails_closed() -> None:
    with pytest.raises(ValueError, match="schedule columns"):
        parse_programme_page("<html><table><tr><td>changed</td></tr></table></html>")
