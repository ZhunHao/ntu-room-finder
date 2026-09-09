from pathlib import Path

import pytest

from ntu_room_finder_ingest.venues import (
    Alias,
    ResolvedAlias,
    Venue,
    VenueIndex,
    load_aliases,
    load_venues,
    suggest_aliases,
)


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


def test_unique_normalized_identifier_matches_automatically() -> None:
    venue1 = Venue(venue_id="poi_1", identifier="LHN-TR+22")
    index = VenueIndex(venues=[venue1])
    assert index.resolve(" lhn–tr + 22 ") == "poi_1"

    venue2 = Venue(venue_id="poi_2", identifier="LHN-TR+22")
    try:
        VenueIndex(venues=[venue1, venue2])
    except ValueError as error:
        assert str(error) == "automatic alias collision: LHN-TR+22"
    else:
        raise AssertionError("collision was accepted")


def test_automatic_and_confirmed_disagreement_is_rejected() -> None:
    venue = Venue(venue_id="poi_1", identifier="LHN-TR+22")
    alias = Alias("LHN-TR+22", "poi_2", "confirmed")
    with pytest.raises(ValueError, match="alias disagreement: LHN-TR\\+22"):
        VenueIndex(aliases=[alias], venues=[venue])


def test_non_confirmed_status_is_not_resolved() -> None:
    index = VenueIndex([Alias("LHN-TR+22", "poi_1", "suggested")])
    assert index.resolve("LHN-TR+22") is None


def test_resolution_details_tracks_match_method_and_evidence() -> None:
    venue = Venue(venue_id="poi_1", identifier="LHN-TR+22")
    alias = Alias("LT27", "poi_2", "confirmed", "manual match")
    index = VenueIndex(aliases=[alias], venues=[venue])

    res_auto = index.resolution_details(" lhn–tr + 22 ")
    assert res_auto == ResolvedAlias(
        timetable_code="LHN-TR+22",
        venue_id="poi_1",
        match_method="automatic_exact",
        confirmation_note="matched identifier",
    )

    res_conf = index.resolution_details("LT27")
    assert res_conf == ResolvedAlias(
        timetable_code="LT27",
        venue_id="poi_2",
        match_method="confirmed",
        confirmation_note="manual match",
    )


def test_load_venues_and_aliases(tmp_path: Path) -> None:
    venues_csv = tmp_path / "venues.csv"
    venues_csv.write_text(
        "venue_id,timetable_venue,title,identifier,building_name,floor_name,lat,lng,venue_type,source_type_names,description,review_status,review_notes\n"
        "poi_1,,Tutorial Room + 22,LHN-TR+22,The Hive,2,1.35,103.68,tutorial_room,Tutorial Room Plus,General room,confirmed,catalog\n"
    )
    venues = load_venues(venues_csv)
    assert "poi_1" in venues
    assert venues["poi_1"].identifier == "LHN-TR+22"
    assert venues["poi_1"].lat == 1.35

    aliases_csv = tmp_path / "venue_aliases.csv"
    aliases_csv.write_text(
        "timetable_venue,venue_id,status,notes\nLHN-TR+22,poi_1,confirmed,verified\n"
    )
    aliases = load_aliases(aliases_csv)
    assert len(aliases) == 1
    assert aliases[0].timetable_venue == "LHN-TR+22"
    assert aliases[0].status == "confirmed"


def test_suggest_aliases_writes_review_csv(tmp_path: Path) -> None:
    venues = [
        Venue(venue_id="poi_1", title="Lecture Theatre 27", identifier="LT27"),
        Venue(venue_id="poi_2", title="Tutorial Room 1", identifier="TR1"),
    ]
    out_csv = tmp_path / "venue_alias_review.csv"
    suggestions = suggest_aliases(["LT27", "UNKNOWN-ROOM"], venues, output_path=out_csv)
    assert out_csv.exists()
    assert any(s["timetable_venue"] == "LT27" and s["venue_id"] == "poi_1" for s in suggestions)
    content = out_csv.read_text()
    assert "timetable_venue,venue_id,status,notes" in content
    assert "suggested" in content
