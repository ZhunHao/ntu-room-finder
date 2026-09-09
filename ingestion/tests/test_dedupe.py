from ntu_room_finder_ingest.dedupe import build_occupancy, unique_classes
from ntu_room_finder_ingest.models import ClassMeeting
from ntu_room_finder_ingest.venues import Alias, VenueIndex


def test_duplicate_programme_rows_collapse() -> None:
    row = ClassMeeting("SC1003", "70211", "TUT", "T1", "MON", 570, 620, "SPMS-TR+5", 8191, "")
    assert unique_classes([row, row]) == [row]


def test_two_courses_one_interval_yield_one_block_and_two_sources() -> None:
    venue_index = VenueIndex([Alias("LHN-TR+22", "poi_1", "confirmed")])
    course1 = ClassMeeting("SC1003", "70211", "TUT", "T1", "MON", 570, 620, "LHN-TR+22", 8191, "")
    course2 = ClassMeeting("CZ1003", "10211", "TUT", "T2", "MON", 570, 620, "LHN-TR+22", 8191, "")
    unmatched = ClassMeeting(
        "SC2002", "70212", "LEC", "LE", "MON", 630, 720, "UNKNOWN-CODE", 8191, ""
    )

    blocks, sources, unmatched_codes = build_occupancy([course1, course2, unmatched], venue_index)

    assert len(blocks) == 1
    assert blocks[0].venue_id == "poi_1"
    assert blocks[0].day == "MON"
    assert blocks[0].start_minute == 570
    assert blocks[0].end_minute == 620
    assert blocks[0].week_mask == 8191

    assert len(sources) == 2
    assert {s.class_fingerprint for s in sources} == {course1.fingerprint, course2.fingerprint}
    assert all(s.occupancy_fingerprint == blocks[0].fingerprint for s in sources)

    assert unmatched_codes == ("UNKNOWN-CODE",)
