from dataclasses import dataclass

from bs4 import BeautifulSoup

from .models import ClassMeeting
from .normalize import normalize_code, normalize_text, parse_clock
from .remarks import parse_week_mask

HEADERS = ("INDEX", "TYPE", "GROUP", "DAY", "TIME", "VENUE", "REMARK")


@dataclass(frozen=True, slots=True)
class Landing:
    acadsem: str
    programme_values: tuple[str, ...]


def parse_landing(html: str) -> Landing:
    soup = BeautifulSoup(html, "lxml")
    acadsem = soup.select_one('select[name="acadsem"] option[selected]')
    programmes = soup.select('select[name="r_course_yr"] option[value]')
    values = tuple(option["value"] for option in programmes if option["value"].strip())
    if acadsem is None or not values:
        raise ValueError("landing options not recognized")
    return Landing(acadsem["value"], values)


def parse_programme_page(html: str) -> list[ClassMeeting]:
    soup = BeautifulSoup(html, "lxml")
    schedule_tables = [
        table
        for table in soup.find_all("table")
        if tuple(cell.get_text(" ", strip=True).upper() for cell in table.find_all("th")) == HEADERS
    ]
    if not schedule_tables:
        raise ValueError("schedule columns not recognized")
    output: list[ClassMeeting] = []
    for table in schedule_tables:
        heading = table.find_previous_sibling("table")
        heading_cells = heading.find_all("td") if heading else []
        if not heading_cells:
            raise ValueError("course heading not recognized")
        course_code = normalize_code(heading_cells[0].get_text(" ", strip=True))
        inherited_index = ""
        for row in table.find_all("tr")[1:]:
            cells = [normalize_text(cell.get_text(" ", strip=True)) for cell in row.find_all("td")]
            if len(cells) != len(HEADERS):
                raise ValueError("schedule row width changed")
            index, class_type, group, day, clock_range, venue, remark = cells
            inherited_index = index or inherited_index
            if not inherited_index or day not in {"MON", "TUE", "WED", "THU", "FRI", "SAT"}:
                raise ValueError("invalid inherited index or weekday")
            start_text, end_text = clock_range.split("-", maxsplit=1)
            start, end = parse_clock(start_text), parse_clock(end_text)
            if start >= end or not venue:
                raise ValueError("invalid schedule interval or venue")
            weeks = parse_week_mask(remark)
            output.append(
                ClassMeeting(
                    course_code,
                    inherited_index,
                    normalize_code(class_type),
                    normalize_code(group),
                    day,
                    start,
                    end,
                    normalize_code(venue),
                    weeks.mask,
                    remark,
                    weeks.warning,
                )
            )
    return output
