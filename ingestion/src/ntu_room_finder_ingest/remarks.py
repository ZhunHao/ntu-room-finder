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
    match = re.fullmatch(r"Teaching Wk(\d{1,2}(?:-\d{1,2})?(?:,\d{1,2}(?:-\d{1,2})?)*)", text)
    if not match:
        return WeekMaskResult(_mask(ALL_WEEKS), ALL_WEEKS, f"unknown remark: {text}")
    selected: set[int] = set()
    for part in match.group(1).split(","):
        first, _, last = part.partition("-")
        start, end = int(first), int(last or first)
        if end < start:
            return WeekMaskResult(_mask(ALL_WEEKS), ALL_WEEKS, f"unknown remark: {text}")
        selected.update(range(start, end + 1))
    weeks = tuple(sorted(selected))
    if not weeks or min(weeks) < 1 or max(weeks) > 13:
        return WeekMaskResult(_mask(ALL_WEEKS), ALL_WEEKS, f"unknown remark: {text}")
    return WeekMaskResult(_mask(weeks), weeks, None)
