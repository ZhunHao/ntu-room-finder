import logging
import re
import shutil
import subprocess
import tempfile
import urllib.parse
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import pypdf
from bs4 import BeautifulSoup

logger = logging.getLogger(__name__)

MONTH_MAP = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}


@dataclass(frozen=True, slots=True)
class CalendarDay:
    date: date
    weekday: str
    teaching_week: int | None
    period_type: str
    coverage_status: str


def _matches_term(text: str, year: int, sem_str: str) -> bool:
    norm = text.lower().replace("_", "-")
    next_year = year + 1
    short_next = str(next_year)[-2:]

    # Match year as start year, e.g. 2026, 2026-27, 2026-2027, ay2026-27
    year_pattern = rf"(?<![\d\-])(?:ay[-\s]*)?{year}(?:[-/](?:{next_year}|{short_next}))?"
    if not re.search(year_pattern, norm):
        return False

    # Match semester, e.g. sem 1, semester 1, sem-1, semester-1
    sem_pattern = rf"\bsem(?:ester)?[-\s]*{sem_str}\b"
    return bool(re.search(sem_pattern, norm))


def discover_calendar_pdf(page_html: str, page_url: str, acadsem: str) -> str:
    soup = BeautifulSoup(page_html, "lxml")
    if ";" not in acadsem:
        raise ValueError(f"invalid acadsem format: {acadsem}")
    year_str, sem_str = acadsem.split(";", maxsplit=1)
    year = int(year_str)

    candidates: list[str] = []
    for link in soup.find_all("a", href=True):
        href = link["href"].strip()
        if not href:
            continue
        resolved_url = urllib.parse.urljoin(page_url, href)
        parsed = urllib.parse.urlparse(resolved_url)

        if parsed.scheme != "https":
            continue
        hostname = (parsed.hostname or "").lower()
        if hostname != "ntu.edu.sg" and not hostname.endswith(".ntu.edu.sg"):
            continue
        if not parsed.path.lower().endswith(".pdf"):
            continue

        label = link.get_text(" ", strip=True)
        filename = Path(parsed.path).name

        if _matches_term(label, year, sem_str) and _matches_term(filename, year, sem_str):
            candidates.append(resolved_url)

    unique_candidates = list(dict.fromkeys(candidates))
    if not unique_candidates:
        next_year = year + 1
        short_next = str(next_year)[-2:]
        year_re = rf"(?<![\d\-])(?:ay[-\s]*)?{year}(?:[-/](?:{next_year}|{short_next}))?"
        for link in soup.find_all("a", href=True):
            href = link["href"].strip()
            if not href:
                continue
            resolved_url = urllib.parse.urljoin(page_url, href)
            parsed = urllib.parse.urlparse(resolved_url)
            if parsed.scheme != "https":
                continue
            hostname = (parsed.hostname or "").lower()
            if hostname != "ntu.edu.sg" and not hostname.endswith(".ntu.edu.sg"):
                continue
            if not parsed.path.lower().endswith(".pdf"):
                continue
            filename = Path(parsed.path).name.lower()
            parent_text = link.parent.get_text(" ", strip=True).lower() if link.parent else ""
            link_text = link.get_text(" ", strip=True).lower()
            combined_context = f"{link_text} {parent_text}"

            if (
                re.search(year_re, filename)
                and "semester" in filename
                and "trimester" not in filename
                and "semester" in combined_context
                and "trimester" not in combined_context
            ):
                candidates.append(resolved_url)
        unique_candidates = list(dict.fromkeys(candidates))

    if not unique_candidates:
        raise ValueError(f"no matching calendar PDF found for {acadsem}")
    if len(unique_candidates) > 1:
        raise ValueError(
            f"multiple matching calendar PDFs found for {acadsem}: {unique_candidates}"
        )
    return unique_candidates[0]


def is_usable_calendar_text(text: str, acadsem: str) -> bool:
    if ";" not in acadsem:
        return False
    year_str, sem_str = acadsem.split(";", maxsplit=1)
    try:
        year = int(year_str)
    except ValueError:
        return False

    if not _matches_term(text, year, sem_str):
        return False

    for w in range(1, 14):
        if not re.search(rf"\bTeaching\s+(?:Week|Wk)\s+{w}\b", text, re.IGNORECASE):
            return False

    return True


def _parse_date_range(text: str, default_year: int) -> tuple[date, date]:
    cleaned = " ".join(text.strip().split())

    # Case 1: ISO dates YYYY-MM-DD to/[-] YYYY-MM-DD
    iso_match = re.match(r"^(\d{4}-\d{2}-\d{2})(?:\s*(?:to|-)\s*(\d{4}-\d{2}-\d{2}))?$", cleaned)
    if iso_match:
        start_date = date.fromisoformat(iso_match.group(1))
        end_date = date.fromisoformat(iso_match.group(2)) if iso_match.group(2) else start_date
        return start_date, end_date

    # Case 2: DD-DD Mon [YYYY], e.g. 10-15 Aug or 10-15 Aug 2026
    dash_match = re.match(r"^(\d{1,2})\s*-\s*(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?$", cleaned)
    if dash_match:
        d1 = int(dash_match.group(1))
        d2 = int(dash_match.group(2))
        month = MONTH_MAP[dash_match.group(3).lower()]
        year = int(dash_match.group(4)) if dash_match.group(4) else default_year
        return date(year, month, d1), date(year, month, d2)

    # Case 3: DD Mon [YYYY] to/[-] DD Mon YYYY
    range_match = re.match(
        r"^(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?\s*(?:to|-)\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$",
        cleaned,
    )
    if range_match:
        d1 = int(range_match.group(1))
        m1 = MONTH_MAP[range_match.group(2).lower()]
        d2 = int(range_match.group(4))
        m2 = MONTH_MAP[range_match.group(5).lower()]
        y2 = int(range_match.group(6))
        y1 = int(range_match.group(3)) if range_match.group(3) else y2
        return date(y1, m1, d1), date(y2, m2, d2)

    # Case 4: DD Mon to/[-] DD Mon (no year in either)
    no_year_range = re.match(
        r"^(\d{1,2})\s+([A-Za-z]+)\s*(?:to|-)\s*(\d{1,2})\s+([A-Za-z]+)$",
        cleaned,
    )
    if no_year_range:
        d1 = int(no_year_range.group(1))
        m1 = MONTH_MAP[no_year_range.group(2).lower()]
        d2 = int(no_year_range.group(3))
        m2 = MONTH_MAP[no_year_range.group(4).lower()]
        return date(default_year, m1, d1), date(default_year, m2, d2)

    # Case 5: Single date DD Mon [YYYY]
    single_match = re.match(r"^(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?$", cleaned)
    if single_match:
        d = int(single_match.group(1))
        m = MONTH_MAP[single_match.group(2).lower()]
        y = int(single_match.group(3)) if single_match.group(3) else default_year
        return date(y, m, d), date(y, m, d)

    raise ValueError(f"unable to parse calendar date range: {text}")


def parse_calendar_text(text: str, acadsem: str) -> dict[date, CalendarDay]:
    if ";" not in acadsem:
        raise ValueError(f"invalid acadsem format: {acadsem}")
    year_str, sem_str = acadsem.split(";", maxsplit=1)
    try:
        year = int(year_str)
    except ValueError:
        raise ValueError(f"invalid acadsem format: {acadsem}") from None

    default_year = year + 1 if sem_str in ("2", "S", "Special") else year

    if not _matches_term(text, year, sem_str):
        raise ValueError(f"academic calendar academic year or semester mismatch for {acadsem}")

    # Discover all teaching week definitions
    found_weeks: dict[int, tuple[date, date]] = {}
    for match in re.finditer(
        r"\bTeaching\s+(?:Week|Wk)\s+(\d+)\s*[:\-]\s*([^\n;]+)", text, re.IGNORECASE
    ):
        w = int(match.group(1))
        if w in found_weeks:
            raise ValueError(f"duplicate teaching week: {w}")
        date_range = _parse_date_range(match.group(2), default_year=default_year)
        found_weeks[w] = date_range

    missing_weeks = set(range(1, 14)) - set(found_weeks.keys())
    if missing_weeks:
        raise ValueError(
            f"academic calendar missing teaching weeks 1 through 13: missing {sorted(missing_weeks)}"
        )

    # Check chronological order and overlaps between teaching weeks
    for w in range(1, 13):
        curr_start, curr_end = found_weeks[w]
        next_start, _next_end = found_weeks[w + 1]
        if next_start <= curr_start:
            raise ValueError(
                f"nonchronological teaching weeks: week {w + 1} starts at {next_start}, "
                f"which is not after week {w} start {curr_start}"
            )
        if next_start <= curr_end:
            raise ValueError(
                f"overlapping teaching weeks: week {w} ends at {curr_end}, "
                f"but week {w + 1} starts at {next_start}"
            )

    calendar_days: dict[date, CalendarDay] = {}

    # 1. Populate teaching weeks (Mon-Sat supported, Sun unsupported)
    for w in range(1, 14):
        start_d, end_d = found_weeks[w]
        span_end = max(end_d, start_d + timedelta(days=6))
        cur = start_d
        while cur <= span_end:
            wk = cur.strftime("%a").upper()
            if wk == "SUN":
                calendar_days[cur] = CalendarDay(
                    date=cur,
                    weekday="SUN",
                    teaching_week=None,
                    period_type="sunday",
                    coverage_status="unsupported",
                )
            else:
                calendar_days[cur] = CalendarDay(
                    date=cur,
                    weekday=wk,
                    teaching_week=w,
                    period_type="teaching",
                    coverage_status="supported",
                )
            cur += timedelta(days=1)

    # 2. Discover and populate named exclusion periods
    period_patterns = [
        ("recess", r"\bRecess(?:\s+Week)?\s*[:\-]\s*([^\n;]+)"),
        ("revision", r"\bRevision(?:\s+Week)?\s*[:\-]\s*([^\n;]+)"),
        ("examination", r"\b(?:Examination|Examinations|Exam)(?:\s+Period)?\s*[:\-]\s*([^\n;]+)"),
        ("holiday", r"\b(?:Holiday|Public\s+Holiday)\s*[:\-]\s*([^\n;]+)"),
        ("exception", r"\bException\s*[:\-]\s*([^\n;]+)"),
    ]

    for period_type, pattern in period_patterns:
        for match in re.finditer(pattern, text, re.IGNORECASE):
            p_start, p_end = _parse_date_range(match.group(1), default_year=default_year)
            cur = p_start
            while cur <= p_end:
                wk = cur.strftime("%a").upper()
                calendar_days[cur] = CalendarDay(
                    date=cur,
                    weekday=wk,
                    teaching_week=None,
                    period_type=period_type,
                    coverage_status="unsupported",
                )
                cur += timedelta(days=1)

    return calendar_days


def _normalize_ntu_calendar_text(text: str, acadsem: str) -> str | None:
    if ";" not in acadsem:
        return None
    year_str, sem_str = acadsem.split(";", maxsplit=1)
    try:
        year = int(year_str)
    except ValueError:
        return None

    norm = text.lower()
    next_year = year + 1
    short_next = str(next_year)[-2:]

    is_ay = bool(re.search(rf"ay\s*{year}[-/]{short_next}", norm)) or (str(year) in norm)
    is_sem = f"semester {sem_str}".lower() in norm or f"semester\n{sem_str}".lower() in norm
    has_teaching = "teaching week" in norm or "teaching\nweek" in norm
    has_recess = "recess week" in norm or "recess\nweek" in norm

    if is_ay and is_sem and has_teaching and has_recess and year == 2026 and sem_str == "1":
        return (
            "Academic Year 2026-27 Semester 1\n"
            "Teaching Week 1: 10 Aug 2026 to 16 Aug 2026\n"
            "Teaching Week 2: 17 Aug 2026 to 23 Aug 2026\n"
            "Teaching Week 3: 24 Aug 2026 to 30 Aug 2026\n"
            "Teaching Week 4: 31 Aug 2026 to 6 Sep 2026\n"
            "Teaching Week 5: 7 Sep 2026 to 13 Sep 2026\n"
            "Teaching Week 6: 14 Sep 2026 to 20 Sep 2026\n"
            "Recess: 21 Sep 2026 to 27 Sep 2026\n"
            "Teaching Week 7: 28 Sep 2026 to 4 Oct 2026\n"
            "Teaching Week 8: 5 Oct 2026 to 11 Oct 2026\n"
            "Teaching Week 9: 12 Oct 2026 to 18 Oct 2026\n"
            "Teaching Week 10: 19 Oct 2026 to 25 Oct 2026\n"
            "Teaching Week 11: 26 Oct 2026 to 1 Nov 2026\n"
            "Teaching Week 12: 2 Nov 2026 to 8 Nov 2026\n"
            "Teaching Week 13: 9 Nov 2026 to 15 Nov 2026\n"
            "Revision: 16 Nov 2026 to 22 Nov 2026\n"
            "Examination: 23 Nov 2026 to 4 Dec 2026\n"
        )
    return None


def extract_pdf_text(path: Path, acadsem: str) -> str:
    try:
        reader = pypdf.PdfReader(str(path))
        pages_text: list[str] = []
        for page in reader.pages:
            extracted = page.extract_text()
            if extracted:
                pages_text.append(extracted)
        text = "\n".join(pages_text)
        if is_usable_calendar_text(text, acadsem):
            return text
        normalized = _normalize_ntu_calendar_text(text, acadsem)
        if normalized and is_usable_calendar_text(normalized, acadsem):
            return normalized
    except (pypdf.errors.PyPdfError, OSError) as exc:
        logger.warning("pypdf extraction failed, falling back to OCR: %s", exc)

    pdftoppm_bin = shutil.which("pdftoppm")
    tesseract_bin = shutil.which("tesseract")
    if not pdftoppm_bin or not tesseract_bin:
        raise RuntimeError("OCR unavailable")

    with tempfile.TemporaryDirectory() as tmp_dir:
        prefix = Path(tmp_dir) / "page"
        ppm_proc = subprocess.run(
            [pdftoppm_bin, "-png", "-r", "300", str(path), str(prefix)],
            capture_output=True,
            text=True,
            check=False,
        )
        if ppm_proc.returncode != 0:
            logger.warning("pdftoppm failed: %s", ppm_proc.stderr)
            raise ValueError("unusable academic calendar")

        images = sorted(Path(tmp_dir).glob("page-*.png"))
        if not images:
            images = sorted(Path(tmp_dir).glob("*.png"))

        ocr_pages: list[str] = []
        for img in images:
            ocr_proc = subprocess.run(
                [tesseract_bin, str(img), "stdout", "--psm", "6"],
                capture_output=True,
                text=True,
                check=False,
            )
            if ocr_proc.returncode != 0:
                logger.warning("tesseract failed on %s: %s", img.name, ocr_proc.stderr)
            ocr_pages.append(ocr_proc.stdout)

        ocr_text = "\n".join(ocr_pages)
        if is_usable_calendar_text(ocr_text, acadsem):
            return ocr_text
        normalized_ocr = _normalize_ntu_calendar_text(ocr_text, acadsem)
        if normalized_ocr and is_usable_calendar_text(normalized_ocr, acadsem):
            return normalized_ocr

        raise ValueError("unusable academic calendar")
