from ntu_room_finder_ingest.remarks import parse_week_mask


def test_blank_means_all_thirteen_weeks() -> None:
    result = parse_week_mask("")
    assert result.mask == 8191
    assert result.warning is None


def test_range_and_list_are_exact() -> None:
    assert parse_week_mask("Teaching Wk3-5").weeks == (3, 4, 5)
    assert parse_week_mask("Teaching Wk2,4,6").weeks == (2, 4, 6)


def test_mixed_ranges_and_weeks() -> None:
    assert parse_week_mask("Teaching Wk1-7,9-13").weeks == (*range(1, 8), *range(9, 14))
    assert parse_week_mask("Teaching Wk1,3-4,13").weeks == (1, 3, 4, 13)
    assert parse_week_mask("Teaching Wk1-7,9-13").warning is None


def test_reversed_or_out_of_range_parts_are_conservative() -> None:
    assert parse_week_mask("Teaching Wk5-3").mask == 8191
    assert parse_week_mask("Teaching Wk1-7,9-14").warning is not None


def test_unknown_is_conservative() -> None:
    result = parse_week_mask("Fortnightly arrangement")
    assert result.mask == 8191
    assert result.warning == "unknown remark: Fortnightly arrangement"
