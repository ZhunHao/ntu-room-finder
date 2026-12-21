import shutil
from datetime import date
from pathlib import Path

import pytest

from ntu_room_finder_ingest.calendar import extract_pdf_text, parse_calendar_text
from ntu_room_finder_ingest.calendar_grid import read_calendar_grid

PDF = Path(__file__).parent / "fixtures" / "academic-calendar-ay2026-27.pdf"

pytestmark = pytest.mark.skipif(
    not (shutil.which("pdftotext") and shutil.which("pdftoppm")), reason="poppler not installed"
)


@pytest.fixture(scope="module")
def grids():
    return read_calendar_grid(PDF, 2026)


def test_reads_every_section(grids) -> None:
    assert set(grids) == {"1", "2", "S"}
    assert sorted(grids["1"].teaching) == list(range(1, 14))
    assert sorted(grids["2"].teaching) == list(range(1, 14))


def test_semester_one_recess_follows_week_seven(grids) -> None:
    sem = grids["1"]
    assert sem.teaching[1] == date(2026, 8, 10)
    assert sem.teaching[7] == date(2026, 9, 21)
    assert sem.teaching[8] == date(2026, 10, 5)
    assert sem.periods[date(2026, 9, 28)] == "recess"
    assert sem.periods[date(2026, 12, 4)] == "examination"


def test_semester_two_weeks_recess_and_exams(grids) -> None:
    sem = grids["2"]
    assert sem.teaching[1] == date(2027, 1, 11)
    assert sem.teaching[7] == date(2027, 2, 22)
    assert sem.teaching[8] == date(2027, 3, 8)
    assert sem.teaching[13] == date(2027, 4, 12)
    assert {d for d, k in sem.periods.items() if k == "recess"} == {
        date(2027, 3, d) for d in range(1, 6)
    }
    exams = sorted(d for d, k in sem.periods.items() if k == "examination")
    assert exams[0] == date(2027, 4, 19) and exams[-1] == date(2027, 5, 7)


def test_red_digits_are_holidays_including_replacement_mondays(grids) -> None:
    assert {date(2026, 11, 8), date(2026, 11, 9)} <= grids["1"].holidays
    assert date(2026, 10, 12) not in grids["1"].holidays  # boxed event, not a holiday
    assert {date(2027, 2, 6), date(2027, 2, 7), date(2027, 2, 8)} <= grids["2"].holidays
    assert {date(2027, 3, 10), date(2027, 3, 26)} <= grids["2"].holidays


def test_extracted_semester_two_calendar_is_publishable() -> None:
    days = parse_calendar_text(extract_pdf_text(PDF, "2026;2"), "2026;2")
    supported = [d for d in days.values() if d.coverage_status == "supported"]
    assert len(supported) == 13 * 6 - 4  # four Mon-Sat public holidays
    assert days[date(2027, 2, 8)].period_type == "holiday"
    assert days[date(2027, 3, 2)].period_type == "recess"
    assert days[date(2027, 1, 11)].teaching_week == 1
