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
