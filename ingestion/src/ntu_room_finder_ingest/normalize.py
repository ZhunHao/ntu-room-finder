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
