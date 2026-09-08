# NTU Room Finder Ingestion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a deterministic Python pipeline that discovers and crawls the current NTU main semester, parses its calendar and timetable, deduplicates occupancy, matches approved venues, and emits a validated versioned bundle.

**Architecture:** An installable Python package separates source fetching, pure parsing, normalization, venue matching, validation, and bundle output. Network code is thin; all source interpretation is tested with local fixtures before the initial live Mac crawl.

**Tech Stack:** Python 3.12, HTTPX, Beautiful Soup 4 with lxml, pypdf, optional Tesseract CLI fallback, pytest, pytest-asyncio, respx, Ruff

---

## File structure

```text
ingestion/
├── pyproject.toml
├── src/ntu_room_finder_ingest/
│   ├── __init__.py
│   ├── bundle.py
│   ├── calendar.py
│   ├── cli.py
│   ├── crawler.py
│   ├── dedupe.py
│   ├── models.py
│   ├── normalize.py
│   ├── remarks.py
│   ├── timetable.py
│   └── venues.py
└── tests/
    ├── fixtures/
    │   ├── academic-calendar.txt
    │   ├── class-schedule.html
    │   ├── class-schedule-empty.html
    │   └── landing.html
    ├── test_bundle.py
    ├── test_calendar.py
    ├── test_crawler.py
    ├── test_dedupe.py
    ├── test_normalize.py
    ├── test_remarks.py
    ├── test_timetable.py
    └── test_venues.py
data/venue_aliases.csv
artifacts/
```

### Task 1: Scaffold the Python package

**Files:**
- Create: `ingestion/pyproject.toml`
- Create: `ingestion/src/ntu_room_finder_ingest/__init__.py`
- Create: `ingestion/tests/test_package.py`
- Modify: `.gitignore`

- [ ] **Step 1: Write the failing import test**

```python
from ntu_room_finder_ingest import __version__


def test_package_version() -> None:
    assert __version__ == "0.1.0"
```

- [ ] **Step 2: Run the test and verify the red state**

Run: `python3.12 -m pytest ingestion/tests/test_package.py -q`

Expected: FAIL with `ModuleNotFoundError: ntu_room_finder_ingest`.

- [ ] **Step 3: Add package metadata and the minimal module**

```toml
[build-system]
requires = ["hatchling>=1.27,<2"]
build-backend = "hatchling.build"

[project]
name = "ntu-room-finder-ingest"
version = "0.1.0"
requires-python = ">=3.12"
dependencies = [
  "beautifulsoup4>=4.13,<5",
  "httpx>=0.28,<1",
  "lxml>=5.4,<7",
  "pypdf>=6,<7",
]

[project.optional-dependencies]
dev = [
  "pytest>=8.4,<10",
  "pytest-asyncio>=1.1,<2",
  "respx>=0.22,<1",
  "ruff>=0.12,<1",
]

[project.scripts]
ntu-room-ingest = "ntu_room_finder_ingest.cli:main"

[tool.hatch.build.targets.wheel]
packages = ["src/ntu_room_finder_ingest"]

[tool.pytest.ini_options]
testpaths = ["tests"]
asyncio_mode = "auto"

[tool.ruff]
line-length = 100
target-version = "py312"
```

```python
__version__ = "0.1.0"
```

Append these exact lines to `.gitignore`:

```gitignore
.venv/
artifacts/
.pytest_cache/
.ruff_cache/
```

- [ ] **Step 4: Install the package and verify the green state**

Run: `python3.12 -m venv .venv && .venv/bin/pip install -e 'ingestion[dev]' && .venv/bin/pytest ingestion/tests/test_package.py -q`

Expected: `1 passed`.

- [ ] **Step 5: Run quality checks and commit**

Run: `.venv/bin/ruff check ingestion && .venv/bin/ruff format --check ingestion`

Expected: both commands exit 0.

```bash
git add .gitignore ingestion
git commit -m "build: scaffold ingestion package"
```

### Task 2: Add domain models and parsing primitives

**Files:**
- Create: `ingestion/src/ntu_room_finder_ingest/models.py`
- Create: `ingestion/src/ntu_room_finder_ingest/normalize.py`
- Create: `ingestion/src/ntu_room_finder_ingest/remarks.py`
- Create: `ingestion/tests/test_normalize.py`
- Create: `ingestion/tests/test_remarks.py`

- [ ] **Step 1: Write failing primitive tests**

```python
# ingestion/tests/test_normalize.py
import pytest

from ntu_room_finder_ingest.models import ClassMeeting
from ntu_room_finder_ingest.normalize import normalize_code, parse_clock


def test_code_and_clock_normalization() -> None:
    assert normalize_code(" lhn–tr + 22 ") == "LHN-TR+22"
    assert parse_clock("1220") == 740


def test_invalid_clock_is_rejected() -> None:
    with pytest.raises(ValueError, match="invalid clock"):
        parse_clock("1275")


def test_class_fingerprint_is_stable() -> None:
    row = ClassMeeting("SC1003", "70211", "TUT", "T1", "MON", 570, 620, "SPMS-TR+5", 8191, "")
    assert row.fingerprint == "SC1003|70211|TUT|T1|MON|570|620|SPMS-TR+5|8191"
```

```python
# ingestion/tests/test_remarks.py
from ntu_room_finder_ingest.remarks import parse_week_mask


def test_blank_means_all_thirteen_weeks() -> None:
    result = parse_week_mask("")
    assert result.mask == 8191
    assert result.warning is None


def test_range_and_list_are_exact() -> None:
    assert parse_week_mask("Teaching Wk3-5").weeks == (3, 4, 5)
    assert parse_week_mask("Teaching Wk2,4,6").weeks == (2, 4, 6)


def test_unknown_is_conservative() -> None:
    result = parse_week_mask("Fortnightly arrangement")
    assert result.mask == 8191
    assert result.warning == "unknown remark: Fortnightly arrangement"
```

- [ ] **Step 2: Run both files and confirm the red state**

Run: `.venv/bin/pytest ingestion/tests/test_normalize.py ingestion/tests/test_remarks.py -q`

Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement immutable records and normalizers**

```python
# ingestion/src/ntu_room_finder_ingest/models.py
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class ClassMeeting:
    course_code: str
    index: str
    class_type: str
    group: str
    day: str
    start_minute: int
    end_minute: int
    venue_code: str
    week_mask: int
    remark: str
    warning: str | None = None

    @property
    def fingerprint(self) -> str:
        values = (
            self.course_code, self.index, self.class_type, self.group, self.day,
            str(self.start_minute), str(self.end_minute), self.venue_code,
            str(self.week_mask),
        )
        return "|".join(values)


@dataclass(frozen=True, slots=True)
class OccupancyBlock:
    venue_id: str
    day: str
    start_minute: int
    end_minute: int
    week_mask: int

    @property
    def fingerprint(self) -> str:
        return "|".join((self.venue_id, self.day, str(self.start_minute), str(self.end_minute), str(self.week_mask)))


@dataclass(frozen=True, slots=True)
class OccupancySource:
    occupancy_fingerprint: str
    class_fingerprint: str
```

```python
# ingestion/src/ntu_room_finder_ingest/normalize.py
import re
import unicodedata


def normalize_text(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).split())


def normalize_code(value: str) -> str:
    text = normalize_text(value).upper().replace("–", "-").replace("—", "-")
    return re.sub(r"\s*([+-])\s*", r"\1", text)


def parse_clock(value: str) -> int:
    text = value.strip()
    if not re.fullmatch(r"\d{4}", text):
        raise ValueError(f"invalid clock: {value}")
    hour, minute = int(text[:2]), int(text[2:])
    if hour > 23 or minute > 59:
        raise ValueError(f"invalid clock: {value}")
    return hour * 60 + minute
```

```python
# ingestion/src/ntu_room_finder_ingest/remarks.py
import re
from dataclasses import dataclass

ALL_WEEKS = tuple(range(1, 14))


@dataclass(frozen=True, slots=True)
class WeekMaskResult:
    mask: int
    weeks: tuple[int, ...]
    warning: str | None


def _mask(weeks: tuple[int, ...]) -> int:
    return sum(1 << (week - 1) for week in weeks)


def parse_week_mask(value: str) -> WeekMaskResult:
    text = " ".join(value.split())
    if not text:
        return WeekMaskResult(_mask(ALL_WEEKS), ALL_WEEKS, None)
    match = re.fullmatch(r"Teaching Wk(\d{1,2})(?:-(\d{1,2}))?", text)
    if match:
        start = int(match.group(1))
        end = int(match.group(2) or start)
        weeks = tuple(range(start, end + 1))
    else:
        match = re.fullmatch(r"Teaching Wk(\d{1,2}(?:,\d{1,2})+)", text)
        if not match:
            return WeekMaskResult(_mask(ALL_WEEKS), ALL_WEEKS, f"unknown remark: {text}")
        weeks = tuple(int(part) for part in match.group(1).split(","))
    if not weeks or min(weeks) < 1 or max(weeks) > 13:
        return WeekMaskResult(_mask(ALL_WEEKS), ALL_WEEKS, f"unknown remark: {text}")
    return WeekMaskResult(_mask(weeks), weeks, None)
```

- [ ] **Step 4: Run focused and full checks**

Run: `.venv/bin/pytest ingestion/tests/test_normalize.py ingestion/tests/test_remarks.py -q && .venv/bin/ruff check ingestion`

Expected: all tests pass and Ruff exits 0.

- [ ] **Step 5: Commit**

```bash
git add ingestion/src/ntu_room_finder_ingest ingestion/tests
git commit -m "feat: add timetable parsing primitives"
```

### Task 3: Parse landing and timetable HTML

**Files:**
- Create: `ingestion/src/ntu_room_finder_ingest/timetable.py`
- Create: `ingestion/tests/fixtures/landing.html`
- Create: `ingestion/tests/fixtures/class-schedule.html`
- Create: `ingestion/tests/fixtures/class-schedule-empty.html`
- Create: `ingestion/tests/test_timetable.py`

- [ ] **Step 1: Save minimal source-shaped fixtures and write failing tests**

```html
<!-- ingestion/tests/fixtures/class-schedule.html -->
<table><tr><td>SC1003</td><td>INTRODUCTION TO COMPUTATIONAL THINKING</td></tr></table>
<table>
<tr><th>INDEX</th><th>TYPE</th><th>GROUP</th><th>DAY</th><th>TIME</th><th>VENUE</th><th>REMARK</th></tr>
<tr><td>70211</td><td>LEC/STUDIO</td><td>LE</td><td>MON</td><td>1030-1220</td><td>LT27</td><td></td></tr>
<tr><td></td><td>TUT</td><td>T1</td><td>WED</td><td>1430-1520</td><td>SPMS-TR+5</td><td>Teaching Wk3-13</td></tr>
</table>
```

```python
# ingestion/tests/test_timetable.py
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
```

Use this exact landing fixture:

```html
<select name="acadsem"><option selected value="2026;1">Acad Yr 2026 Semester 1</option></select>
<select name="r_course_yr"><option value="">Select</option><option value="ACC;;1;F">Accountancy Year 1</option><option value="CSC;;1;F">Computer Science Year 1</option></select>
```

Use this exact empty fixture:

```html
<table><tr><td>SC9999</td><td>EMPTY COURSE</td></tr></table>
<table><tr><th>INDEX</th><th>TYPE</th><th>GROUP</th><th>DAY</th><th>TIME</th><th>VENUE</th><th>REMARK</th></tr></table>
```

- [ ] **Step 2: Run the parser tests and verify failure**

Run: `.venv/bin/pytest ingestion/tests/test_timetable.py -q`

Expected: FAIL because `timetable.py` does not exist.

- [ ] **Step 3: Implement strict header-based parsing**

```python
# ingestion/src/ntu_room_finder_ingest/timetable.py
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
    schedule_tables = [table for table in soup.find_all("table") if tuple(cell.get_text(" ", strip=True).upper() for cell in table.find_all("th")) == HEADERS]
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
            output.append(ClassMeeting(course_code, inherited_index, normalize_code(class_type), normalize_code(group), day, start, end, normalize_code(venue), weeks.mask, remark, weeks.warning))
    return output
```

- [ ] **Step 4: Verify fixtures and commit**

Run: `.venv/bin/pytest ingestion/tests/test_timetable.py -q && .venv/bin/pytest ingestion/tests -q`

Expected: parser tests and full ingestion suite pass.

```bash
git add ingestion/src/ntu_room_finder_ingest/timetable.py ingestion/tests
git commit -m "feat: parse NTU timetable pages"
```

### Task 4: Add polite crawling, checkpoints, and two-level deduplication

**Files:**
- Create: `ingestion/src/ntu_room_finder_ingest/crawler.py`
- Create: `ingestion/src/ntu_room_finder_ingest/dedupe.py`
- Create: `ingestion/tests/test_crawler.py`
- Create: `ingestion/tests/test_dedupe.py`

- [ ] **Step 1: Write failing retry, resume, and deduplication tests**

```python
# ingestion/tests/test_dedupe.py
from ntu_room_finder_ingest.dedupe import unique_classes
from ntu_room_finder_ingest.models import ClassMeeting


def test_duplicate_programme_rows_collapse() -> None:
    row = ClassMeeting("SC1003", "70211", "TUT", "T1", "MON", 570, 620, "SPMS-TR+5", 8191, "")
    assert unique_classes([row, row]) == [row]
```

```python
# ingestion/tests/test_crawler.py
import json
from hashlib import sha256

import httpx
import pytest
import respx

from ntu_room_finder_ingest.crawler import CrawlClient


@pytest.mark.asyncio
@respx.mock
async def test_retries_transient_response_and_checkpoints(tmp_path) -> None:
    route = respx.post("https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main_display1")
    route.side_effect = [httpx.Response(503), httpx.Response(200, text="<html>ok</html>")]
    client = CrawlClient(tmp_path / "checkpoint.json", tmp_path / "raw", delay_seconds=0, jitter=lambda: 0)
    result = await client.fetch_programme("2026;1", "CSC;;1;F")
    assert result == "<html>ok</html>"
    assert route.call_count == 2
    raw_name = f"{sha256('CSC;;1;F'.encode()).hexdigest()}.html"
    state = json.loads((tmp_path / "checkpoint.json").read_text())
    assert state["completed"] == {"CSC;;1;F": raw_name}
    assert (tmp_path / "raw" / raw_name).read_text() == "<html>ok</html>"

    resumed = CrawlClient(tmp_path / "checkpoint.json", tmp_path / "raw", delay_seconds=0, jitter=lambda: 0)
    assert await resumed.fetch_programme("2026;1", "CSC;;1;F") == "<html>ok</html>"
    assert route.call_count == 2
```

- [ ] **Step 2: Run tests and verify the red state**

Run: `.venv/bin/pytest ingestion/tests/test_crawler.py ingestion/tests/test_dedupe.py -q`

Expected: FAIL because `crawler.py` and `dedupe.py` do not exist.

- [ ] **Step 3: Implement bounded requests and stable class deduplication**

```python
# ingestion/src/ntu_room_finder_ingest/dedupe.py
from .models import ClassMeeting


def unique_classes(rows: list[ClassMeeting]) -> list[ClassMeeting]:
    return list({row.fingerprint: row for row in rows}.values())
```

```python
# ingestion/src/ntu_room_finder_ingest/crawler.py
import asyncio
from collections.abc import Callable
from hashlib import sha256
import json
from pathlib import Path
import random

import httpx

SCHEDULE_URL = "https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main_display1"


class CrawlClient:
    def __init__(
        self,
        checkpoint: Path,
        raw_dir: Path,
        delay_seconds: float = 0.75,
        jitter: Callable[[], float] | None = None,
    ) -> None:
        self.checkpoint = checkpoint
        self.raw_dir = raw_dir
        self.delay_seconds = delay_seconds
        self.jitter = jitter or (lambda: random.uniform(0.10, 0.50))
        self.semaphore = asyncio.Semaphore(3)
        self.checkpoint_lock = asyncio.Lock()

    async def fetch_programme(self, acadsem: str, programme: str) -> str:
        cached = self._cached_body(programme)
        if cached is not None:
            return cached
        async with self.semaphore, httpx.AsyncClient(timeout=30, follow_redirects=True) as client:
            for attempt in range(3):
                response = await client.post(SCHEDULE_URL, data={"acadsem": acadsem, "r_course_yr": programme, "boption": "CLoad", "staff_access": "false"})
                if response.status_code not in {429, 500, 502, 503, 504}:
                    response.raise_for_status()
                    await self._save_success(programme, response.text)
                    await asyncio.sleep(self.delay_seconds + self.jitter())
                    return response.text
                await asyncio.sleep((2 ** attempt) + self.delay_seconds + self.jitter())
        raise RuntimeError(f"programme fetch failed: {programme}")

    def _state(self) -> dict[str, dict[str, str]]:
        if not self.checkpoint.exists():
            return {"completed": {}}
        return json.loads(self.checkpoint.read_text())

    def _cached_body(self, programme: str) -> str | None:
        raw_name = self._state()["completed"].get(programme)
        raw_path = self.raw_dir / raw_name if raw_name else None
        return raw_path.read_text() if raw_path and raw_path.exists() else None

    async def _save_success(self, programme: str, body: str) -> None:
        async with self.checkpoint_lock:
            raw_name = f"{sha256(programme.encode()).hexdigest()}.html"
            self.raw_dir.mkdir(parents=True, exist_ok=True)
            (self.raw_dir / raw_name).write_text(body)
            state = self._state()
            state["completed"][programme] = raw_name
            self.checkpoint.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.checkpoint.with_suffix(".tmp")
            temporary.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n")
            temporary.replace(self.checkpoint)
```

- [ ] **Step 4: Add orchestration that skips completed manifest entries**

Implement `crawl_all(acadsem, programme_values, checkpoint, raw_dir)` in `crawler.py`. It must load raw bodies for completed values, schedule only missing or corrupt cached values, return all results keyed by programme value, and raise if any discovered option lacks a recognized parsed or valid-empty result. Add an async test with three programme values and one pre-completed raw file; assert only two HTTP calls occur and all three bodies are returned. This makes a restored checkpoint useful after a GitHub Actions rerun rather than merely recording names.

- [ ] **Step 5: Run tests and commit**

Run: `.venv/bin/pytest ingestion/tests/test_crawler.py ingestion/tests/test_dedupe.py -q && .venv/bin/ruff check ingestion`

Expected: all focused tests pass and Ruff exits 0.

```bash
git add ingestion/src/ntu_room_finder_ingest ingestion/tests
git commit -m "feat: crawl schedules with resumable deduplication"
```

### Task 5: Parse and validate the academic calendar

**Files:**
- Create: `ingestion/src/ntu_room_finder_ingest/calendar.py`
- Create: `ingestion/tests/fixtures/academic-calendar-page.html`
- Create: `ingestion/tests/fixtures/academic-calendar.txt`
- Create: `ingestion/tests/test_calendar.py`

- [ ] **Step 1: Write failing calendar tests**

```python
from datetime import date
from pathlib import Path

import pytest

from ntu_room_finder_ingest.calendar import discover_calendar_pdf, parse_calendar_text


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
    assert discover_calendar_pdf(html, "https://www.ntu.edu.sg/admissions/matriculation/academic-calendars", "2026;1") == "https://www.ntu.edu.sg/docs/default-source/academic-calendar/ay2026-27-semester-1.pdf"
```

- [ ] **Step 2: Run tests and confirm the red state**

Run: `.venv/bin/pytest ingestion/tests/test_calendar.py -q`

Expected: FAIL because `calendar.py` does not exist.

- [ ] **Step 3: Implement extraction boundaries and validation**

Create `discover_calendar_pdf(page_html, page_url, acadsem)`, `CalendarDay`, and `parse_calendar_text` in `calendar.py`. Calendar discovery must resolve relative URLs, accept only an official `ntu.edu.sg` HTTPS PDF whose visible label and filename match the academic year and semester, and fail on zero or multiple matches. The parser must emit every date in teaching weeks 1–13, mark only Monday through Saturday supported, mark Sunday and named recess/revision/exam/holiday/exception dates unsupported, and reject missing, duplicate, nonchronological, or overlapping teaching weeks.

Add `extract_pdf_text(path)` with this boundary: join text from every `pypdf.PdfReader` page, then call `is_usable_calendar_text(text, acadsem)`. Text is usable only when it contains the expected academic year and semester plus distinct labels for teaching weeks 1 through 13. If unusable, render all PDF pages to PNG in a temporary directory with `pdftoppm -png -r 300`, OCR each page with `tesseract <image> stdout --psm 6`, join the output, and apply the same usability check. Raise `RuntimeError("OCR unavailable")` when either executable is absent and `ValueError("unusable academic calendar")` when OCR still lacks the required anchors. Capture subprocess stderr in the diagnostic report, never in the publication payload.

- [ ] **Step 4: Add invalid-calendar fixtures and verify**

Add tests for duplicate week 7, overlapping week ranges, mismatched `acadsem`, and a Sunday inside a teaching week. Run: `.venv/bin/pytest ingestion/tests/test_calendar.py -q`

Expected: all calendar tests pass.

- [ ] **Step 5: Commit**

```bash
git add ingestion/src/ntu_room_finder_ingest/calendar.py ingestion/tests
git commit -m "feat: validate academic calendar coverage"
```

### Task 6: Match approved venues and generate alias review

**Files:**
- Create: `ingestion/src/ntu_room_finder_ingest/venues.py`
- Create: `ingestion/tests/test_venues.py`
- Create: `data/venue_aliases.csv`

- [ ] **Step 1: Write failing fail-closed alias tests**

```python
from ntu_room_finder_ingest.venues import Alias, VenueIndex


def test_confirmed_alias_resolves_one_venue() -> None:
    index = VenueIndex([Alias("LHN-TR+22", "poi_1", "confirmed")])
    assert index.resolve(" lhn–tr + 22 ") == "poi_1"


def test_unmatched_code_is_hidden() -> None:
    assert VenueIndex([]).resolve("UNKNOWN-1") is None


def test_collision_is_rejected() -> None:
    try:
        VenueIndex([Alias("LT27", "poi_1", "confirmed"), Alias("LT27", "poi_2", "confirmed")])
    except ValueError as error:
        assert str(error) == "alias collision: LT27"
    else:
        raise AssertionError("collision was accepted")
```

Also add `test_unique_normalized_identifier_matches_automatically`: construct one venue whose identifier is `LHN-TR+22`, resolve `" lhn–tr + 22 "`, and assert its venue ID is returned. Add a second venue with the same normalized identifier and assert index construction raises `ValueError("automatic alias collision: LHN-TR+22")`. In the bundle test, assert the generated alias row uses `match_method=automatic_exact`.

- [ ] **Step 2: Run tests and verify the red state**

Run: `.venv/bin/pytest ingestion/tests/test_venues.py -q`

Expected: FAIL because `venues.py` does not exist.

- [ ] **Step 3: Implement confirmed-only resolution and deterministic suggestions**

Implement immutable `Alias`, `Venue`, and `VenueIndex` records. Load `data/venues.csv` by `venue_id`; load `data/venue_aliases.csv` with columns `timetable_venue,venue_id,status,notes`. Rows with `status=confirmed` resolve directly. A normalized timetable code may also resolve automatically when it equals exactly one normalized venue `timetable_venue` or `identifier`; record it in the bundle with `match_method=automatic_exact` and evidence naming the matched field. A collision among automatic candidates, or disagreement between an automatic candidate and a confirmed alias, blocks publication. Suggestions may rank normalized title/code tokens but must be written only to `artifacts/current/venue_alias_review.csv` with `status=suggested`; they must never enter the publication bundle.

Initialize the tracked alias file with this exact header and no data rows:

```csv
timetable_venue,venue_id,status,notes
```

- [ ] **Step 4: Build occupancy blocks only from resolved codes**

Add `build_occupancy(rows, venue_index)` to `dedupe.py` with this contract:

```python
def build_occupancy(
    rows: list[ClassMeeting], venue_index: VenueIndex
) -> tuple[list[OccupancyBlock], list[OccupancySource], tuple[str, ...]]:
    blocks: dict[str, OccupancyBlock] = {}
    sources: dict[tuple[str, str], OccupancySource] = {}
    unmatched: set[str] = set()
    for row in rows:
        venue_id = venue_index.resolve(row.venue_code)
        if venue_id is None:
            unmatched.add(row.venue_code)
            continue
        block = OccupancyBlock(venue_id, row.day, row.start_minute, row.end_minute, row.week_mask)
        blocks[block.fingerprint] = block
        source = OccupancySource(block.fingerprint, row.fingerprint)
        sources[(source.occupancy_fingerprint, source.class_fingerprint)] = source
    return list(blocks.values()), list(sources.values()), tuple(sorted(unmatched))
```

Add tests showing two courses in one mapped interval yield one occupancy block and two source links, while an unmatched code yields no public block.

- [ ] **Step 5: Verify and commit**

Run: `.venv/bin/pytest ingestion/tests/test_venues.py ingestion/tests/test_dedupe.py -q`

Expected: all tests pass.

```bash
git add data/venue_aliases.csv ingestion/src/ntu_room_finder_ingest ingestion/tests
git commit -m "feat: match timetable venues fail closed"
```

### Task 7: Emit and validate deterministic dataset bundles

**Files:**
- Create: `ingestion/src/ntu_room_finder_ingest/bundle.py`
- Create: `ingestion/src/ntu_room_finder_ingest/cli.py`
- Create: `ingestion/tests/test_bundle.py`

- [ ] **Step 1: Write a failing deterministic-bundle test**

```python
import json

from ntu_room_finder_ingest.bundle import write_bundle


def test_bundle_is_repeatable(tmp_path) -> None:
    sample_dataset = {
        "acadsem": "2026;1",
        "source_timestamp": "2026-09-08T00:00:00Z",
        "source_hashes": {"landing": "a" * 64, "calendar": "b" * 64, "timetables": "c" * 64},
        "calendar_days": [{"date": "2026-09-08", "weekday": "TUE", "teaching_week": 5, "period_type": "teaching", "coverage_status": "supported"}],
        "venues": [{"venue_id": "poi_1", "title": "Tutorial Room + 22", "identifier": "LHN-02-22", "building_name": "The Hive", "floor_name": "2", "lat": 1.0, "lng": 103.0, "venue_type": "tutorial_room", "source_type_names": "Tutorial Room Plus", "description": "General teaching room", "review_status": "confirmed", "review_notes": "handcrafted catalog"}],
        "venue_aliases": [{"timetable_code": "LHN-TR+22", "venue_id": "poi_1", "match_method": "confirmed", "confirmation_note": "matched identifier and title"}],
        "class_meetings": [{"fingerprint": "class-1", "course_code": "SC1003", "class_index": "70211", "class_type": "TUT", "class_group": "T1", "day": "TUE", "start_minute": 570, "end_minute": 620, "timetable_code": "LHN-TR+22", "original_remark": "", "week_mask": 8191, "warning": None}],
        "occupancy_blocks": [{"fingerprint": "block-1", "venue_id": "poi_1", "day": "TUE", "start_minute": 570, "end_minute": 620, "week_mask": 8191}],
        "occupancy_sources": [{"occupancy_fingerprint": "block-1", "class_fingerprint": "class-1"}],
        "ingestion_stats": {"programme_options": 1, "raw_rows": 1, "unique_classes": 1, "occupancy_blocks": 1},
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
```

- [ ] **Step 2: Run the test and confirm the red state**

Run: `.venv/bin/pytest ingestion/tests/test_bundle.py -q`

Expected: FAIL because `bundle.py` does not exist.

- [ ] **Step 3: Implement deterministic JSON/JSONL output**

`write_bundle` accepts the dictionary shape used by the test and returns an immutable `BundleResult(output_dir: Path, dataset_id: str, content_sha256: str)`. It must sort every record by its stable fingerprint or primary key and write `calendar_days.jsonl`, `venues.jsonl`, `venue_aliases.jsonl`, `class_meetings.jsonl`, `occupancy_blocks.jsonl`, and `occupancy_sources.jsonl`, terminating every file with one newline. Serialize `ClassMeeting.index`, `.group`, `.venue_code`, and `.remark` as `class_index`, `class_group`, `timetable_code`, and `original_remark`; all other bundle field names match the D1 columns in Plan 2. Hash the ordered content filenames plus exact bytes; do not include `manifest.json` or `report.json` in this hash. Derive `dataset_id` as normalized `acadsem` plus the first 16 hash characters, then write `manifest.json` containing that ID, the full hash, source metadata, counts, and validation result. This avoids a circular manifest/ID hash and makes repeat builds identical. Venue records preserve `source_type_names`, `review_status`, and `review_notes`; alias records preserve the confirmed CSV evidence note as `confirmation_note`.

Write `report.json` as a diagnostic sidecar with discovered programme count and values, requested/fetched/retried/failed page counts, raw parsed rows, exact duplicate class rows, unique class meetings, unique occupancy blocks, warning details, structural-error details, and matched/unmatched timetable codes. It may contain OCR/crawler stderr but never credentials or raw page bodies. Validation must reject incomplete manifests, calendar errors, structural parser errors, alias collisions, broken source links, zero mapped venues, and zero occupancy blocks.

- [ ] **Step 4: Add the command-line contract**

Implement these commands in `cli.py` using `argparse`:

```text
ntu-room-ingest discover --output artifacts/discovery.json
ntu-room-ingest build --venues data/venues.csv --aliases data/venue_aliases.csv --output artifacts/current
ntu-room-ingest validate artifacts/current
ntu-room-ingest suggest-aliases artifacts/current --output artifacts/current/venue_alias_review.csv
```

`discover` fetches the timetable landing page, the official academic-calendar page, the selected calendar PDF, and exactly one deterministic representative programme page (the first sorted value) as a non-destructive live-structure smoke check. It parses but does not publish that representative page. Its output contains `acadsem`, the complete `programme_values` array, `calendar_url`, `first_teaching_day`, `representative_programme`, `smoke_status`, `discovered_at`, and source hashes. Every command exits 0 only on success and prints one JSON object containing `status`, `dataset_id` when applicable, and output paths. Tests must invoke `main([...])` with mocked source responses and assert call count, exit codes, and JSON fields.

- [ ] **Step 5: Run the full ingestion gate and commit**

Run: `.venv/bin/pytest ingestion/tests -q && .venv/bin/ruff check ingestion && .venv/bin/ruff format --check ingestion`

Expected: all tests pass; both Ruff commands exit 0.

```bash
git add ingestion
git commit -m "feat: emit validated ingestion bundles"
```

### Task 8: Perform the initial Mac crawl and alias review

**Files:**
- Modify: `data/venue_aliases.csv`
- Generate, do not commit: `artifacts/current/*`

- [ ] **Step 1: Discover and build the current-semester candidate**

Run:

```bash
.venv/bin/ntu-room-ingest discover --output artifacts/discovery.json
.venv/bin/ntu-room-ingest build --venues data/venues.csv --aliases data/venue_aliases.csv --output artifacts/current
.venv/bin/ntu-room-ingest validate artifacts/current
.venv/bin/ntu-room-ingest suggest-aliases artifacts/current --output artifacts/current/venue_alias_review.csv
```

Expected: discovery and build identify the current 13-week main semester; validation exits nonzero only if the empty alias file leaves zero mapped occupancy, while the alias-review CSV is still produced.

- [ ] **Step 2: Review aliases once**

Open `artifacts/current/venue_alias_review.csv`. For each timetable code, compare the suggested POI title, identifier, building, floor, and coordinates against the handcrafted catalog. Copy only confirmed one-to-one mappings into `data/venue_aliases.csv` with `status=confirmed` and a short evidence note. Leave ambiguous and unmatched rows out of the tracked file.

- [ ] **Step 3: Rebuild with confirmed aliases**

Run: `.venv/bin/ntu-room-ingest build --venues data/venues.csv --aliases data/venue_aliases.csv --output artifacts/current-confirmed && .venv/bin/ntu-room-ingest validate artifacts/current-confirmed`

Expected: exit 0, `publishable=true`, nonzero mapped venues and occupancy blocks, no alias collisions, and unmatched codes listed as warnings.

- [ ] **Step 4: Verify determinism**

Run the same build into `artifacts/current-confirmed-repeat`, then compare the `content_sha256` field in both manifests.

Expected: the hashes are identical.

- [ ] **Step 5: Commit only confirmed aliases**

```bash
git add data/venue_aliases.csv
git commit -m "data: confirm timetable venue aliases"
```

Do not commit raw HTML, PDFs, checkpoints, generated bundles, or unconfirmed suggestions.
