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
