from ntu_room_finder_ingest.dedupe import unique_classes
from ntu_room_finder_ingest.models import ClassMeeting


def test_duplicate_programme_rows_collapse() -> None:
    row = ClassMeeting("SC1003", "70211", "TUT", "T1", "MON", 570, 620, "SPMS-TR+5", 8191, "")
    assert unique_classes([row, row]) == [row]
