"""Read NTU's visual academic-calendar PDF by layout and colour.

The PDF is a grid of month blocks (``S M T W T F S`` columns). A teaching-week row carries its
week number one column left of Sunday, and each date cell's background colour matches a legend
swatch (teaching, recess, revision and examination). Public holidays are drawn as red digits.

Poppler's ``pdftotext -bbox`` supplies word positions and ``pdftoppm`` renders the page so cell
colours can be sampled. Every parsed date is checked against its weekday column, so a misread
year, month or column fails closed instead of producing a wrong calendar.
"""

import html
import re
import shutil
import subprocess
import tempfile
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, timedelta
from itertools import pairwise
from pathlib import Path

MONTHS = (
    "JANUARY",
    "FEBRUARY",
    "MARCH",
    "APRIL",
    "MAY",
    "JUNE",
    "JULY",
    "AUGUST",
    "SEPTEMBER",
    "OCTOBER",
    "NOVEMBER",
    "DECEMBER",
)
HEADER = "SMTWTFS"
LEGEND_LABELS = {
    "teaching": ("Teaching", "Week"),
    "recess": ("Recess", "Week"),
    "examination": ("Revision", "and"),
}
WHITE = (255, 255, 255)
DPI = 144
SCALE = DPI / 72.0

_WORD_RE = re.compile(
    r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>'
)


class CalendarGridError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class Word:
    x0: float
    y0: float
    x1: float
    y1: float
    text: str

    @property
    def cx(self) -> float:
        return (self.x0 + self.x1) / 2

    @property
    def cy(self) -> float:
        return (self.y0 + self.y1) / 2


@dataclass(slots=True)
class Raster:
    width: int
    height: int
    pixels: bytes

    def at(self, x_pt: float, y_pt: float) -> tuple[int, int, int]:
        x = min(max(int(x_pt * SCALE), 0), self.width - 1)
        y = min(max(int(y_pt * SCALE), 0), self.height - 1)
        i = (y * self.width + x) * 3
        return self.pixels[i], self.pixels[i + 1], self.pixels[i + 2]


@dataclass(slots=True)
class SemesterGrid:
    teaching: dict[int, date] = field(default_factory=dict)  # week -> Monday
    periods: dict[date, str] = field(default_factory=dict)  # date -> recess/examination
    holidays: set[date] = field(default_factory=set)


def _tools() -> tuple[str, str]:
    pdftotext = shutil.which("pdftotext")
    pdftoppm = shutil.which("pdftoppm")
    if not pdftotext or not pdftoppm:
        raise CalendarGridError("poppler (pdftotext, pdftoppm) is required to read the calendar")
    return pdftotext, pdftoppm


def _read_words(pdftotext: str, pdf: Path) -> list[list[Word]]:
    proc = subprocess.run(
        [pdftotext, "-bbox", str(pdf), "-"], capture_output=True, text=True, check=False
    )
    if proc.returncode != 0:
        raise CalendarGridError(f"pdftotext failed: {proc.stderr.strip()}")
    pages: list[list[Word]] = []
    for chunk in proc.stdout.split("<page ")[1:]:
        pages.append(
            [
                Word(float(a), float(b), float(c), float(d), html.unescape(t))
                for a, b, c, d, t in _WORD_RE.findall(chunk)
            ]
        )
    return pages


def _parse_ppm(data: bytes) -> Raster:
    tokens: list[bytes] = []
    pos = 0
    while len(tokens) < 4:
        while data[pos : pos + 1].isspace():
            pos += 1
        if data[pos : pos + 1] == b"#":
            pos = data.index(b"\n", pos) + 1
            continue
        start = pos
        while not data[pos : pos + 1].isspace():
            pos += 1
        tokens.append(data[start:pos])
    if tokens[0] != b"P6" or tokens[3] != b"255":
        raise CalendarGridError("unexpected raster format from pdftoppm")
    width, height = int(tokens[1]), int(tokens[2])
    pixels = data[pos + 1 : pos + 1 + width * height * 3]
    if len(pixels) != width * height * 3:
        raise CalendarGridError("truncated raster from pdftoppm")
    return Raster(width, height, pixels)


def _render(pdftoppm: str, pdf: Path, page: int) -> Raster:
    with tempfile.TemporaryDirectory() as tmp:
        prefix = Path(tmp) / "page"
        proc = subprocess.run(
            [pdftoppm, "-r", str(DPI), "-f", str(page), "-l", str(page), "-singlefile"]
            + [str(pdf), str(prefix)],
            capture_output=True,
            check=False,
        )
        if proc.returncode != 0:
            raise CalendarGridError("pdftoppm failed to render the calendar")
        return _parse_ppm(prefix.with_suffix(".ppm").read_bytes())


def _distance(a: tuple[int, int, int], b: tuple[int, int, int]) -> int:
    return sum((x - y) ** 2 for x, y in zip(a, b, strict=True))


def _same_line(a: Word, b: Word) -> bool:
    return abs(a.cy - b.cy) < 3


def _legend_palette(words: list[Word], raster: Raster) -> dict[str, tuple[int, int, int]]:
    legend = next((w for w in words if w.text == "LEGEND"), None)
    if legend is None:
        raise CalendarGridError("calendar legend not found")
    palette: dict[str, tuple[int, int, int]] = {}
    for kind, (first, second) in LEGEND_LABELS.items():
        label = next(
            (
                w
                for w in words
                if w.text == first
                and 0 < w.y0 - legend.y0 < 120
                and abs(w.x0 - legend.x0) < 40
                and any(o.text == second and _same_line(o, w) and o.x0 > w.x0 for o in words)
            ),
            None,
        )
        if label is None:
            raise CalendarGridError(f"legend entry for {kind} not found")
        # The swatch sits immediately left of the label.
        samples = [raster.at(label.x0 - dx, label.cy) for dx in (6, 8, 10, 12)]
        colour = Counter(samples).most_common(1)[0][0]
        if _distance(colour, WHITE) < 2000:
            raise CalendarGridError(f"legend swatch for {kind} is blank")
        palette[kind] = colour
    return palette


def _cell_kind(
    raster: Raster, cx: float, row: Word, pitch: float, palette: dict[str, tuple[int, int, int]]
) -> str | None:
    votes: Counter[str] = Counter()
    half = pitch * 0.40
    for i in range(9):
        for j in range(5):
            x = cx - half + (2 * half) * i / 8
            y = row.y0 + (row.y1 - row.y0) * j / 4
            px = raster.at(x, y)
            best = min([("none", WHITE), *palette.items()], key=lambda item: _distance(px, item[1]))
            if _distance(px, best[1]) < 1500:
                votes[best[0]] += 1
    if not votes:
        return None
    kind = votes.most_common(1)[0][0]
    return None if kind == "none" else kind


def _is_red(raster: Raster, word: Word) -> bool:
    """Holiday digits are pure red; sample only the glyph interior so outlines don't count."""
    red = 0
    for i in range(1, 12):
        for j in range(1, 8):
            r, g, b = raster.at(
                word.x0 + (word.x1 - word.x0) * i / 12, word.y0 + (word.y1 - word.y0) * j / 8
            )
            if r > 200 and g < 80 and b < 80:
                red += 1
    return red >= 3


_LISTED_HOLIDAY_RE = re.compile(
    r"(?:(\d{1,2})\s*-\s*)?(\d{1,2})\s+([A-Z][a-z]{2})\s+(\d{4})\s*"
    r"\((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b"
)


def _listed_holidays(words: list[Word]) -> set[date]:
    """Dates in the public-holiday table, e.g. ``6 - 7 Feb 2027 (Sat - Sun)``."""
    lines: dict[int, list[Word]] = {}
    for w in words:
        lines.setdefault(round(w.cy), []).append(w)
    text = "\n".join(
        " ".join(w.text for w in sorted(line, key=lambda w: w.x0))
        for _, line in sorted(lines.items())
    )
    found: set[date] = set()
    for first, last, month, year in (m.groups() for m in _LISTED_HOLIDAY_RE.finditer(text)):
        index = next((i for i, m in enumerate(MONTHS, 1) if m.startswith(month.upper())), None)
        if index is None:
            continue
        end = date(int(year), index, int(last))
        start = date(int(year), index, int(first)) if first else end
        while start <= end:
            found.add(start)
            start += timedelta(days=1)
    return found


def _sections(words: list[Word]) -> list[tuple[float, str]]:
    found: list[tuple[float, str]] = []
    for w in words:
        if w.text == "SEMESTER":
            nxt = [o for o in words if _same_line(o, w) and 0 < o.x0 - w.x1 < 20]
            if nxt and nxt[0].text in {"1", "2"}:
                found.append((w.y0, nxt[0].text))
        elif w.text == "SPECIAL" and any(
            o.text == "TERM" and _same_line(o, w) and 0 < o.x0 - w.x1 < 20 for o in words
        ):
            found.append((w.y0, "S"))
    return sorted(found)


def _header_columns(words: list[Word], label: Word) -> tuple[float, list[float]]:
    letters = sorted(
        (
            w
            for w in words
            if w.text in set(HEADER)
            and 0 < w.y0 - label.y1 < 25
            and label.x1 - 175 < w.x0 < label.x1 + 5
        ),
        key=lambda w: w.x0,
    )
    rows: dict[int, list[Word]] = {}
    for w in letters:
        rows.setdefault(round(w.cy), []).append(w)
    for row in rows.values():
        if "".join(w.text for w in row) == HEADER:
            centres = [w.cx for w in row]
            gaps = [b - a for a, b in pairwise(centres)]
            pitch = sum(gaps) / len(gaps)
            if all(abs(g - pitch) < pitch * 0.25 for g in gaps):
                return row[0].y1, centres
    raise CalendarGridError(f"weekday header not found under {label.text}")


def _parse_page(words: list[Word], raster: Raster, start_year: int) -> dict[str, SemesterGrid]:
    palette = _legend_palette(words, raster)
    sections = _sections(words)
    if not sections:
        raise CalendarGridError("no semester sections found in calendar")
    labels = sorted((w for w in words if w.text in MONTHS), key=lambda w: (round(w.y0), w.x0))
    if not labels:
        raise CalendarGridError("no month blocks found in calendar")

    grids: dict[str, SemesterGrid] = {}
    drawn: set[date] = set()
    red: set[date] = set()
    year = start_year
    previous_month = None
    for label in labels:
        month = MONTHS.index(label.text) + 1
        if previous_month is not None and month < previous_month:
            year += 1
        previous_month = month
        section = next((s for y, s in reversed(sections) if y < label.y0), None)
        if section is None:
            raise CalendarGridError(f"{label.text} is outside every semester section")
        grid = grids.setdefault(section, SemesterGrid())

        header_y, cols = _header_columns(words, label)
        pitch = (cols[-1] - cols[0]) / 6
        left, right = cols[0] - 1.6 * pitch, cols[-1] + 0.5 * pitch
        numbers = sorted(
            (w for w in words if w.text.isdigit() and left < w.cx < right and w.y0 > header_y),
            key=lambda w: w.y0,
        )
        rows: list[list[Word]] = []
        last_y = header_y
        for w in numbers:
            if rows and abs(w.cy - rows[-1][0].cy) < 3:
                rows[-1].append(w)
                continue
            if w.y0 - last_y > pitch:
                break
            rows.append([w])
            last_y = w.y1

        for row in rows:
            week: int | None = None
            cells: list[tuple[int, Word]] = []
            for w in row:
                col = round((w.cx - cols[0]) / pitch)
                if col == -1:
                    week = int(w.text)
                elif 0 <= col <= 6:
                    cells.append((col, w))
                else:
                    raise CalendarGridError(f"{label.text}: number {w.text} is off the grid")
            for col, w in cells:
                try:
                    day = date(year, month, int(w.text))
                except ValueError as exc:
                    raise CalendarGridError(f"{label.text} {year}: invalid day {w.text}") from exc
                if (day.weekday() + 1) % 7 != col:
                    raise CalendarGridError(f"{day} is drawn under the wrong weekday")
                drawn.add(day)
                kind = _cell_kind(raster, cols[col], w, pitch, palette)
                if week is not None and 1 <= col <= 5 and kind != "teaching":
                    raise CalendarGridError(f"{day} is in teaching week {week} but not shaded")
                if week is None and kind == "teaching":
                    raise CalendarGridError(f"{day} is shaded as teaching but has no week number")
                if week is not None:
                    monday = day - timedelta(days=col - 1)
                    if grid.teaching.setdefault(week, monday) != monday:
                        raise CalendarGridError(f"teaching week {week} spans two weeks")
                elif kind in {"recess", "examination"}:
                    grid.periods[day] = kind
                if _is_red(raster, w):
                    grid.holidays.add(day)
                    red.add(day)
    missing = sorted(d for d in _listed_holidays(words) & drawn if d not in red)
    if missing:
        raise CalendarGridError(f"listed public holidays not marked on the grid: {missing}")
    return grids


def read_calendar_grid(pdf: Path, start_year: int) -> dict[str, SemesterGrid]:
    """Return each section ('1', '2', 'S') of the AY calendar starting in ``start_year``."""
    pdftotext, pdftoppm = _tools()
    grids: dict[str, SemesterGrid] = {}
    for index, words in enumerate(_read_words(pdftotext, pdf), start=1):
        if not any(w.text in MONTHS for w in words):
            continue
        raster = _render(pdftoppm, pdf, index)
        for section, grid in _parse_page(words, raster, start_year).items():
            if section in grids:
                raise CalendarGridError(f"semester {section} appears on more than one page")
            grids[section] = grid
    if not grids:
        raise CalendarGridError("no calendar grid found in PDF")
    return grids


def _fmt(d: date) -> str:
    return f"{d.day} {d.strftime('%b')} {d.year}"


def _runs(days: list[date]) -> list[tuple[date, date]]:
    runs: list[tuple[date, date]] = []
    for d in sorted(days):
        if runs and (d - runs[-1][1]).days <= 2:
            runs[-1] = (runs[-1][0], d)
        else:
            runs.append((d, d))
    return runs


def grid_calendar_text(pdf: Path, acadsem: str) -> str:
    """Render one semester of the grid as the line format ``parse_calendar_text`` reads."""
    year_str, sem = acadsem.split(";", maxsplit=1)
    year = int(year_str)
    grid = read_calendar_grid(pdf, year).get(sem)
    if grid is None:
        raise CalendarGridError(f"semester {sem} not found in calendar")
    if sorted(grid.teaching) != list(range(1, 14)):
        raise CalendarGridError(f"semester {sem} does not have teaching weeks 1-13")

    lines = [f"Academic Year {year}-{str(year + 1)[-2:]} Semester {sem}"]
    for week in range(1, 14):
        monday = grid.teaching[week]
        lines.append(f"Teaching Week {week}: {_fmt(monday)} to {_fmt(monday + timedelta(6))}")
    first = grid.teaching[1]
    for kind, label in (("recess", "Recess"), ("examination", "Examination")):
        days = [d for d, k in grid.periods.items() if k == kind and d >= first]
        for start, end in _runs(days):
            lines.append(f"{label}: {_fmt(start)} to {_fmt(end)}")
    last = max(grid.periods, default=grid.teaching[13] + timedelta(6))
    for day in sorted(h for h in grid.holidays if first <= h <= last):
        lines.append(f"Holiday: {_fmt(day)}")
    return "\n".join(lines) + "\n"
